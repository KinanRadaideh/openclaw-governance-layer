// HTTP surface for the governance dashboard's login/RBAC layer: this is the
// "Administrative Access -> Web Dashboard -> Role-Based Access Control"
// gate from the design doc's Figure 1.1, sitting in front of the governance
// pages served by the Control UI. It is intentionally a second, independent
// gate layered on top of the Gateway's existing shared-secret/device auth
// (src/gateway/auth.ts), reaching these routes at all already requires
// passing that gate (see the request-stage wiring in server-http.ts), not a
// replacement for it. Named human accounts and roles do not exist anywhere
// else in OpenClaw; this file and src/governance/* are what add them.
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  AccountDisabledError,
  TemporaryPasswordExpiredError,
} from "../governance/account-credentials.js";
import { hasTotp, verifySignInTotp } from "../governance/account-mfa.js";
import { recordSuccessfulSignIn } from "../governance/account-status.js";
import { BOOTSTRAP_ACTOR } from "../governance/admin-audit.js";
import {
  auditLoginFailure,
  auditLoginLockout,
  auditLoginSuccess,
  auditLogout,
  auditSpraySuspected,
} from "../governance/auth-audit.js";
import { noteSignInFailure, signInDelayMs } from "../governance/login-source-guard.js";
import {
  checkLoginAllowed,
  loginThrottleKey,
  recordLoginFailure,
  recordLoginSuccess,
} from "../governance/login-throttle.js";
import { auditRefusedRequest } from "../governance/request-refusal-audit.js";
import { isGovernanceRole } from "../governance/roles.js";
import { auditRejectedSession } from "../governance/session-audit.js";
import {
  endOtherSessionsForUser,
  issueSession,
  revokeSession,
  touchSessionActivity,
  verifySession,
  verifySessionDetailed,
} from "../governance/session-tokens.js";
import type { GovernanceSession } from "../governance/session-tokens.js";
import {
  authenticate,
  confirmSignInSession,
  createUser,
  installationHasOrganisation,
  listUsers,
  newGroupId,
} from "../governance/user-store.js";
import type { AuthRateLimiter } from "./auth-rate-limit.js";
import type { ResolvedGatewayAuth } from "./auth.js";
import { authorizeControlUiReadRequest } from "./control-ui.js";
import {
  checkSessionDuties,
  handleGovernanceSecurityRoutes,
} from "./governance-dashboard-security.js";
import { GOVERNANCE_LOGIN_REQUIRED_TYPE } from "./governance-login-required.js";
import { checkGovernanceMutation } from "./governance-request-guard.js";
import { readJsonBodyOrError, sendInvalidRequest, sendJson } from "./http-common.js";
import { isTrustedProxyAddress, resolveRequestClientIp } from "./net.js";

export const GOVERNANCE_AUTH_PATH_PREFIX = "/control-ui/governance/";
const SESSION_COOKIE_NAME = "oc_gov_session";
const MAX_LOGIN_BODY_BYTES = 4096;

function readCookie(req: IncomingMessage, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) {
    return undefined;
  }
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) {
      continue;
    }
    if (part.slice(0, index).trim() === name) {
      // **A malformed escape is not a session we issued (T78).** We set this cookie
      // with `encodeURIComponent`, so a value that does not decode never came from
      // us, and `decodeURIComponent` throws on it: this read runs for every
      // governance request, after the Gateway gate, so a stray `%` turned the
      // typed "sign in" answer into a 500 the page could not act on. Treated as
      // no cookie, which is the answer for every other token we did not issue;
      // signing in replaces it. `agent-conversation.ts` makes the same call for
      // its own percent-encoded segment. Skipped rather than ending the search, so
      // a well-formed cookie of the same name later in the header still counts.
      try {
        return decodeURIComponent(part.slice(index + 1).trim());
      } catch {
        continue;
      }
    }
  }
  return undefined;
}

/**
 * Whether the browser reached the Gateway over TLS (OWASP SCP SM-19, 2026-12-09): the Gateway's
 * own TLS listener, or a trusted proxy that says it terminated TLS.
 */
function arrivedOverTls(req: IncomingMessage, routeOptions: GovernanceAuthRouteOptions): boolean {
  if ((req.socket as { encrypted?: boolean } | undefined)?.encrypted === true) {
    return true;
  }
  const proto = req.headers["x-forwarded-proto"];
  return (
    typeof proto === "string" &&
    proto.split(",")[0]?.trim().toLowerCase() === "https" &&
    isTrustedProxyAddress(req.socket?.remoteAddress, routeOptions.trustedProxies)
  );
}

function setSessionCookie(
  res: ServerResponse,
  token: string,
  maxAgeSeconds: number,
  secure: boolean,
): void {
  // `Secure` whenever the request arrived over TLS (SM-19). Over plain HTTP it is left off,
  // because a `Secure` cookie is not sent over HTTP at all: the Gateway's HTTP listener is
  // loopback-only by default, and access from another machine goes through an SSH tunnel per the
  // design doc's architecture, so requiring HTTPS there would break the common case.
  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${
      secure ? "; Secure" : ""
    }`,
  );
}

function clearSessionCookie(res: ServerResponse): void {
  res.setHeader("Set-Cookie", `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Max-Age=0`);
}

/**
 * The governance session token a request carries, unverified.
 *
 * For OpenClaw's own Chat page (2026-12-01): its WebSocket upgrade carries this cookie, since
 * the page and the dashboard share an origin, and the Gateway keeps the token with the
 * connection so each chat request can be checked against the account that is signed in now.
 */
export function readGovernanceSessionToken(req: IncomingMessage): string | undefined {
  return readCookie(req, SESSION_COOKIE_NAME);
}

/**
 * Resolves the caller's governance session from the request cookie, if any and still valid. A
 * cookie the server no longer honours is recorded (EL-19, bounded in `session-audit.ts`).
 */
export async function resolveGovernanceSession(
  req: IncomingMessage,
): Promise<GovernanceSession | undefined> {
  const token = readCookie(req, SESSION_COOKIE_NAME);
  if (!token) {
    return undefined;
  }
  const result = await verifySessionDetailed(token);
  if ("session" in result) {
    return result.session;
  }
  await auditRejectedSession(token, result.rejected);
  return undefined;
}

export type GovernanceAuthRouteOptions = {
  auth?: ResolvedGatewayAuth;
  trustedProxies?: string[];
  allowRealIpFallback?: boolean;
  rateLimiter?: AuthRateLimiter;
};

/**
 * Handles `/control-ui/governance/*` requests. Returns true when handled
 * (matching the GatewayHttpRequestStage contract used in server-http.ts).
 *
 * Every route here first passes through `authorizeControlUiReadRequest`,
 * the same shared-secret/device-token/SSH-tunnel gate that already protects
 * the rest of the Control UI. The dashboard login below is a *second*,
 * independent gate stacked on top of that one (named account -> role),
 * matching the design doc's layered "SSH Tunnel -> Web Dashboard -> RBAC"
 * architecture: it deliberately does not replace the existing gate.
 */
export async function handleGovernanceAuthRequest(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  routeOptions: GovernanceAuthRouteOptions,
): Promise<boolean> {
  // A governance answer belongs to one signed-in account at one moment; no
  // cache between here and the page may keep it to replay after sign-out or to
  // the next account. Set before authorization so refusals carry it too.
  res.setHeader("Cache-Control", "no-store");
  const route = pathname.slice(GOVERNANCE_AUTH_PATH_PREFIX.length).split("?")[0] ?? "";
  const request = `${req.method ?? "GET"} ${route}`;
  // A change from another site, or a body that does not say it is JSON, is refused before
  // anything else runs (OWASP SCP SM-17, IV-5; 2026-12-09).
  const guarded = checkGovernanceMutation(req, route);
  if (guarded) {
    sendJson(res, guarded.status, { error: { message: guarded.message, type: guarded.type } });
    await auditRefusedRequest({
      kind: guarded.status === 415 ? "validation" : "access",
      request,
      status: guarded.status,
      detail: guarded.message,
    });
    return true;
  }
  // Every refusal a route answers is recorded once it is sent (EL-15, EL-17).
  const watched = watchRefusal(res);
  const state: { session?: GovernanceSession } = {};
  const handled = await handleGovernanceRequestInner(req, res, pathname, routeOptions, state);
  const refused = watched();
  if (refused) {
    await auditRefusedRequest({
      kind: refused.status === 403 ? "access" : "validation",
      request,
      status: refused.status,
      detail: refused.message,
      ...(state.session
        ? {
            actor: {
              name: state.session.username,
              role: state.session.role,
              userId: state.session.userId,
              ...(state.session.groupId ? { groupId: state.session.groupId } : {}),
            },
          }
        : {}),
    });
  }
  return handled;
}

/**
 * The refusal a response carried, once sent: its status and message, for the statuses that mean
 * "not permitted" or "not valid". Procedural answers are left out: asking for the password again
 * or for a temporary password to be changed is the system working, not a probe.
 */
function watchRefusal(res: ServerResponse): () => { status: number; message: string } | undefined {
  let body: string | undefined;
  const end = res.end.bind(res) as (...args: unknown[]) => ServerResponse;
  (res as { end: (...args: unknown[]) => ServerResponse }).end = (...args: unknown[]) => {
    if (body === undefined && typeof args[0] === "string") {
      body = args[0];
    }
    return end(...args);
  };
  return () => {
    const status = res.statusCode;
    if (![400, 403, 413, 415].includes(status)) {
      return undefined;
    }
    let message = "";
    let type = "";
    try {
      const parsed = JSON.parse(body ?? "{}") as { error?: { message?: unknown; type?: unknown } };
      message = typeof parsed.error?.message === "string" ? parsed.error.message : "";
      type = typeof parsed.error?.type === "string" ? parsed.error.type : "";
    } catch {
      // Not JSON: the status says enough.
    }
    // A wrong password at the re-check or the own change is already recorded as a failed sign-in
    // (and counts toward the lockout); a second "not permitted" record misnamed it (OWASP 1.7).
    if (
      type === "reauth_required" ||
      type === "password_change_required" ||
      type === "reauth_failed"
    ) {
      return undefined;
    }
    return { status, message };
  };
}

async function handleGovernanceRequestInner(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  routeOptions: GovernanceAuthRouteOptions,
  state: { session?: GovernanceSession },
): Promise<boolean> {
  const authorized = await authorizeControlUiReadRequest(req, res, routeOptions);
  if (!authorized) {
    // authorizeControlUiReadRequest already wrote the 401/403 response.
    return true;
  }

  const route = pathname.slice(GOVERNANCE_AUTH_PATH_PREFIX.length).split("?")[0] ?? "";
  const session = await resolveGovernanceSession(req);
  state.session = session;
  // The person acting (SM-7): a change they make, or the page's ping on a click or key. The
  // page's own background reads are GETs and do not count, so an unattended tab still idles out.
  if (session && req.method === "POST" && route !== "logout") {
    const token = readCookie(req, SESSION_COOKIE_NAME);
    if (token) {
      await touchSessionActivity(token, { force: route === "session/activity" });
    }
  }
  if (route === "session/activity" && req.method === "POST") {
    sendJson(
      res,
      session ? 200 : 401,
      session
        ? { ok: true }
        : { error: { message: "Governance login required", type: GOVERNANCE_LOGIN_REQUIRED_TYPE } },
    );
    return true;
  }

  // A temporary password must be changed before anything else, and a critical change needs the
  // password entered again (OWASP SCP AM-24, AM-33).
  if (checkSessionDuties(res, route, req.method ?? "GET", session)) {
    return true;
  }
  const sessionToken = session ? readCookie(req, SESSION_COOKIE_NAME) : undefined;
  if (await handleGovernanceSecurityRoutes(req, res, route, session, sessionToken)) {
    return true;
  }

  // Data + mutation routes are role-gated against the caller's named
  // governance account; the auth routes below establish that account.
  const { handleGovernanceApiRequest } = await import("./governance-dashboard-api.js");
  if (await handleGovernanceApiRequest(req, res, pathname, session)) {
    return true;
  }

  if (pathname === `${GOVERNANCE_AUTH_PATH_PREFIX}login` && req.method === "POST") {
    const body = await readJsonBodyOrError(req, res, MAX_LOGIN_BODY_BYTES);
    if (body === undefined) {
      return true;
    }
    const { username, password } = body as { username?: unknown; password?: unknown };
    if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
      sendInvalidRequest(res, "username and password are required");
      return true;
    }
    // Throttle per username so guessing one account cannot be parallelised,
    // and a flood against many accounts cannot lock out a single victim.
    const throttleKey = loginThrottleKey(username);
    const throttle = checkLoginAllowed(throttleKey);
    if (!throttle.allowed) {
      // **The wait is said, not only sent as a header (finding 368).** `Retry-After` was
      // the only place it travelled and the page does not read headers, so a locked-out
      // operator was told "later". The header already discloses it, so saying it costs
      // nothing an attacker did not have.
      const waitMinutes =
        throttle.retryAfterSeconds === undefined
          ? undefined
          : Math.max(1, Math.ceil(throttle.retryAfterSeconds / 60));
      if (throttle.retryAfterSeconds !== undefined) {
        res.setHeader("Retry-After", String(throttle.retryAfterSeconds));
      }
      sendJson(res, 429, {
        error: {
          message:
            waitMinutes === undefined
              ? "Too many failed login attempts. Try again later."
              : `Too many failed login attempts. Try again in ${waitMinutes} minute${waitMinutes === 1 ? "" : "s"}.`,
          type: "rate_limited",
        },
      });
      return true;
    }
    // Watched by source as well as by account (AM-31, AC-18): a source with many recent failures
    // is answered slowly, never locked, since on loopback every operator shares one address.
    const source =
      resolveRequestClientIp(
        req,
        routeOptions.trustedProxies,
        routeOptions.allowRealIpFallback === true,
      ) ?? req.socket?.remoteAddress;
    const holdMs = signInDelayMs(source);
    if (holdMs > 0) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, holdMs);
      });
    }
    let user: Awaited<ReturnType<typeof authenticate>>;
    try {
      user = await authenticate(username, password);
    } catch (err) {
      // The right password, but a temporary one past its 24 hours (AM-23).
      if (err instanceof TemporaryPasswordExpiredError) {
        sendJson(res, 401, { error: { message: err.message, type: "temporary_password_expired" } });
        return true;
      }
      // The right password for an account Root has disabled (AC-22).
      if (err instanceof AccountDisabledError) {
        sendJson(res, 401, { error: { message: err.message, type: "account_disabled" } });
        return true;
      }
      throw err;
    }
    if (!user) {
      const failure = recordLoginFailure(throttleKey);
      // The attempt number comes from the throttle rather than from a second
      // counter kept beside it. A repeated attempt against one account is worth
      // an entry even when a flood of invented usernames has exhausted the
      // window's general budget (finding 107), and the throttle is already the
      // one place that knows how many times this account has been tried.
      await auditLoginFailure(username, Date.now(), failure.failures);
      // The lockout is a second entry rather than a field on the first,
      // because it is the one an investigation searches for and burying it
      // inside a routine failure would make it findable only by counting.
      if (failure.lockedOut) {
        await auditLoginLockout(username, failure.failures);
      }
      const { spray } = noteSignInFailure(source, throttleKey);
      if (spray && source) {
        await auditSpraySuspected(source, spray.distinctAccounts, spray.failures);
      }
      sendJson(res, 401, { error: { message: "Invalid credentials", type: "unauthorized" } });
      return true;
    }
    // The second factor, for an account that has it on (AM-34). Asked for only after the
    // password is right, and a wrong code counts against the account like a wrong password.
    if (await hasTotp(user.id)) {
      const code = (body as { code?: unknown }).code;
      if (typeof code !== "string" || !code) {
        sendJson(res, 401, {
          error: { message: "Enter the code from your authenticator app.", type: "mfa_required" },
        });
        return true;
      }
      if (!(await verifySignInTotp(user.id, code))) {
        const failure = recordLoginFailure(throttleKey);
        await auditLoginFailure(username, Date.now(), failure.failures);
        if (failure.lockedOut) {
          await auditLoginLockout(username, failure.failures);
        }
        sendJson(res, 401, {
          error: {
            message: "The authenticator code is incorrect or has already been used.",
            type: "mfa_failed",
          },
        });
        return true;
      }
    }
    recordLoginSuccess(throttleKey);
    // SM-9: a session cookie this browser already carried is not carried into the new sign-in.
    // Whatever it was (a colleague's session on a shared machine, a planted cookie), it ends
    // here rather than staying valid beside the new one.
    const presentedToken = readCookie(req, SESSION_COOKIE_NAME);
    if (presentedToken) {
      await revokeSession(presentedToken);
    }
    const issued = await issueSession(user);
    // **The account must still be the one that was verified, now that its session
    // exists** (T76 for a deletion, T77 for the rest). A change between
    // `authenticate` reading the account and this session being written could not
    // reach a session that did not exist yet: a deletion or a password reset leaves
    // it unwanted, a demotion leaves it with the old role. Confirmed under the
    // accounts lock: refused if the account is gone or its password changed, and
    // otherwise given the account's authority as it is now.
    const current = await confirmSignInSession(user, issued.token);
    if (!current) {
      sendJson(res, 401, { error: { message: "Invalid credentials", type: "unauthorized" } });
      return true;
    }
    // SM-11: one sign-in at a time. The account's other sessions end now, marked so that the
    // browser holding one is told it was signed in elsewhere rather than that it expired.
    const endedElsewhere = await endOtherSessionsForUser(current.id, issued.token);
    // Recorded once the sign-in is confirmed, and as the account now is (the QA of 2026-10-10):
    // recorded before, a sign-in the recheck refused left a "signed in" entry for nothing.
    await auditLoginSuccess(current, { endedOtherSessions: endedElsewhere });
    // What the person is told about the time since their last sign-in: when it was, failed
    // attempts since, and a reset by Root (AM-30, AM-25).
    const signInNotice = await recordSuccessfulSignIn(current.id);
    setSessionCookie(
      res,
      issued.token,
      Math.floor((Date.parse(issued.expiresAt) - Date.now()) / 1000),
      arrivedOverTls(req, routeOptions),
    );
    sendJson(res, 200, {
      ok: true,
      username: current.username,
      role: current.role,
      assignedAgents: [...current.assignedAgents],
      // **T27's withhold has to reach the browser** (2026-09-08). See `whoami`
      // below for what its absence cost.
      ...(current.canAuthorPolicy !== undefined
        ? { canAuthorPolicy: current.canAuthorPolicy }
        : {}),
      // A temporary password: the page shows only the password change (AM-24).
      ...(current.mustChangePassword === true ? { mustChangePassword: true } : {}),
      signInNotice,
    });
    return true;
  }

  if (pathname === `${GOVERNANCE_AUTH_PATH_PREFIX}logout` && req.method === "POST") {
    const token = readCookie(req, SESSION_COOKIE_NAME);
    if (token) {
      // Resolved *before* revoking, because after revocation there is nothing
      // left to say who was signed out. A token that no longer verifies,
      // expired, already revoked, forged, yields no session and therefore no
      // entry, which is correct: nobody was signed out by this request.
      const ending = await verifySession(token);
      await revokeSession(token);
      if (ending) {
        await auditLogout(ending);
      }
    }
    clearSessionCookie(res);
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (pathname === `${GOVERNANCE_AUTH_PATH_PREFIX}whoami` && req.method === "GET") {
    if (!session) {
      sendJson(res, 401, {
        error: { message: "Not logged in", type: GOVERNANCE_LOGIN_REQUIRED_TYPE },
      });
      return true;
    }
    sendJson(res, 200, {
      username: session.username,
      role: session.role,
      // The caller's *own* assignment. No disclosure concern, they can
      // already see which agents they are scoped to through every other read
      // route, and the dashboard needs it to list the agents this account
      // may talk to without first guessing an id.
      assignedAgents: session.assignedAgents,
      // ------------------------------------------------------------------
      // **Whether Root has withheld policy authoring from this account (T27).**
      //
      // Added 2026-09-08, and its absence was a real defect rather than a
      // missing nicety. `GovernanceIdentity` in the dashboard declares this
      // field with "absent means allowed" — the same presence-based reading the
      // store uses — and `canWritePolicy` on the browser side is
      // `actor.canAuthorPolicy !== false`. The field was never sent. So **every
      // withheld User read as allowed**, and the dashboard offered them the
      // authoring controls: measured with a withheld User signed in, the
      // **Remove button on every policy rule came up enabled**, and the
      // add-rule and folder-grant forms were live.
      //
      // The server refused all of it — `requireRole` and `canWritePolicy` on
      // the routes are the control and were never in doubt — so this is not an
      // access defect. It is finding 100's: a control that looks available and
      // is not, and it defeats the *point* of T27, which is that withholding
      // authoring should be legible to the person it was withheld from rather
      // than discovered from a refusal. `governance-page.ts` reads this to
      // choose which sentence the Identity panel shows, too.
      //
      // Presence-based on the way out, so an account that has never been
      // withheld sends nothing and reads as allowed, exactly as before.
      // `session.canAuthorPolicy` is already carried on the session record and
      // is updated in place when Root changes it, so no extra read.
      // ------------------------------------------------------------------
      ...(session.canAuthorPolicy !== undefined
        ? { canAuthorPolicy: session.canAuthorPolicy }
        : {}),
      ...(session.mustChangePassword === true ? { mustChangePassword: true } : {}),
      ...(await answersTo(session)),
    });
    return true;
  }

  // Bootstrap: create the first Root account, and with it the installation's
  // one organisation. Refused once that organisation exists. See the 409
  // below, which is also the signal the dashboard reads to decide which form to
  // show. Ordinary account creation after that point is a Root dashboard action
  // (`createUser`), not this endpoint.
  //
  // _(This comment read "One-time bootstrap … refuses once any account exists"
  // while the block immediately below it explained that M3 had made it **not**
  // one-time. Two comments in one route contradicting each other, and the one
  // that was wrong was the one a reader meets first, corrected 2026-09-01 with
  // finding 205.)_
  if (pathname === `${GOVERNANCE_AUTH_PATH_PREFIX}bootstrap-root` && req.method === "POST") {
    // ------------------------------------------------------------------
    // **Creating a Root now creates a group, and it is no longer one-time (M3).**
    //
    // This used to refuse once any account existed, and both the refusal and
    // the re-check inside the write lock existed to make
    // the very first account unraceable, the one moment on a fresh install
    // when an attacker beating the operator to it takes the whole layer.
    //
    // Groups change what that moment is. A Root now owns one organisation
    // rather than the installation, so a second Root is not an attacker
    // stealing the first one's layer; it is a different organisation with its
    // own isolated world. The race the old guard closed no longer exists,
    // because there is nothing left to race *for*.
    //
    // **What that costs, stated plainly rather than discovered later:** anyone
    // who can reach this endpoint can create a group and become a Root in it.
    // That is defensible only because of the architecture the design doc
    // already assumes, the Gateway binds loopback-only and is reached through
    // an SSH tunnel, so "anyone who can reach the dashboard" already means
    // "anyone who can reach the host". On a deployment that exposes this port
    // directly, this endpoint is self-service Root and must be fronted by
    // something that decides who may ask.
    //
    // **Narrowed again on 2026-08-30 by the one-organisation cap**, which the
    // paragraph above predates: an installation hosts one organisation, so this
    // endpoint is self-service Root **once**, on an unclaimed installation, and
    // is refused for ever afterwards. The exposure is real and is bounded by
    // whoever gets there first.
    // ------------------------------------------------------------------
    //
    // ------------------------------------------------------------------
    // **Answered before the body is read, and that ordering is the fix**
    // (finding 205).
    //
    // The dashboard decides between the sign-in form and the create-the-first-
    // account form by calling this route with **empty credentials** and reading
    // the status: a refusal that means "already claimed" tells it to show
    // sign-in, and a complaint about the body tells it the installation is
    // unclaimed. Its comment said the server answered the first question first.
    // It did not, M3 deleted that check, and the one-organisation cap restored
    // the *behaviour* inside `createUser`, which runs after body validation and
    // reports 400 like any malformed request. **Both states answered 400, so
    // every visitor to an established installation was offered the bootstrap
    // form**, and filling it in produced "this installation already hosts an
    // organisation".
    //
    // 409 rather than 400 because it is a conflict with the state of the
    // installation and not a fault in the request. The same distinction the
    // account routes already draw with `would_lock_out`. It discloses one bit,
    // *is this installation claimed*, which the form's own refusal disclosed
    // already and which the operator must be told in order to be shown the
    // right screen.
    // ------------------------------------------------------------------
    if (await installationHasOrganisation()) {
      sendJson(res, 409, {
        error: {
          message:
            "This installation already hosts an organisation. Sign in instead, " +
            "a second organisation needs a second installation.",
          type: "conflict",
        },
      });
      return true;
    }
    const body = await readJsonBodyOrError(req, res, MAX_LOGIN_BODY_BYTES);
    if (body === undefined) {
      return true;
    }
    const { username, password } = body as { username?: unknown; password?: unknown };
    if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
      sendInvalidRequest(res, "username and password are required");
      return true;
    }
    // createUser enforces the password policy and username uniqueness by
    // throwing; surface that as a 400 rather than letting it escape as a 500.
    let user;
    try {
      user = await createUser(
        { username, password, role: "root", groupId: newGroupId() },
        // No authenticated actor exists yet. This call is what establishes the
        // first one. Attributing it to the account being created would read as
        // if that account had authorised its own existence.
        BOOTSTRAP_ACTOR,
      );
    } catch (err) {
      sendInvalidRequest(res, err instanceof Error ? err.message : "could not create account");
      return true;
    }
    // Bootstrap signs the new Root in as well as creating it, and the two are
    // separate facts: `userCreate` records that the account came into
    // existence, attributed to `bootstrap` because no authenticated actor
    // existed yet, while this records the session that immediately followed.
    // Without it the very first session on an installation is the one session
    // the trail cannot show.
    await auditLoginSuccess(user);
    await recordSuccessfulSignIn(user.id);
    const rootSession = await issueSession(user);
    setSessionCookie(
      res,
      rootSession.token,
      Math.floor((Date.parse(rootSession.expiresAt) - Date.now()) / 1000),
      arrivedOverTls(req, routeOptions),
    );
    sendJson(res, 200, {
      ok: true,
      username: user.username,
      role: user.role,
      assignedAgents: rootSession.assignedAgents,
      groupId: user.groupId,
    });
    return true;
  }

  return false;
}

export { isGovernanceRole };

/**
 * The Administrator a User or Viewer answers to, by username (QA of 2026-10-07).
 *
 * The page told an account with no agents to "ask yours to add one" and named nobody.
 * The caller's own manager is no disclosure: it is the person they are told to ask.
 * Absent for Administrator and Root, and when the record cannot be found.
 */
async function answersTo(session: GovernanceSession): Promise<{ answersTo?: string }> {
  if (session.role !== "user" && session.role !== "viewer") {
    return {};
  }
  const accounts = await listUsers(session.groupId);
  const managerId = accounts.find((account) => account.id === session.userId)?.managedBy;
  const manager = managerId ? accounts.find((account) => account.id === managerId) : undefined;
  return manager ? { answersTo: manager.username } : {};
}
