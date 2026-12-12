// Routes for an account's own security (OWASP Secure Coding Practices; added 2026-12-09):
//
//   POST session/reauth     re-enter your password before a critical operation (AM-33)
//   POST password/change    change your own password, giving the current one (AM-20, AM-24)
//   POST users/disable      Root: disable or enable another account (AC-22; re-authentication required)
//   GET  mfa/status         whether two-factor sign-in is on for you (AM-34)
//   POST mfa/setup          start enrolling an authenticator app (re-authentication required)
//   POST mfa/enable         finish enrolling with a code from the app (re-authentication required)
//   POST mfa/disable        turn two-factor sign-in off for yourself (re-authentication required)
//   POST users/mfa/disable  Root: turn it off for another account, as for a lost phone
//
// Every route here needs a signed-in session and acts on the caller's own account, so none needs
// a tier above Viewer. The checks every governance request passes first, the forced password
// change and the re-authentication window, are `checkSessionDuties` below, called by the
// governance auth handler before any route.
import type { IncomingMessage, ServerResponse } from "node:http";
import { PasswordTooShortError } from "../governance/account-file.js";
import {
  beginTotpEnrollment,
  confirmTotpEnrollment,
  disableTotp,
  hasTotp,
  TotpCodeIncorrectError,
} from "../governance/account-mfa.js";
import { AccountDisableRefusedError, setAccountDisabled } from "../governance/account-status.js";
import { auditLoginFailure, auditLoginLockout } from "../governance/auth-audit.js";
import {
  checkLoginAllowed,
  loginThrottleKey,
  recordLoginFailure,
} from "../governance/login-throttle.js";
import {
  changeOwnPassword,
  CurrentPasswordIncorrectError,
  verifyAccountPassword,
} from "../governance/password-lifecycle.js";
import { PasswordRejectedError } from "../governance/password-policy.js";
import {
  markSessionReauthenticated,
  type GovernanceSession,
} from "../governance/session-tokens.js";
import { GOVERNANCE_LOGIN_REQUIRED_TYPE } from "./governance-login-required.js";
import {
  MAX_JSON_BODY_BYTES,
  readJsonBodyOrError,
  sendInvalidRequest,
  sendJson,
} from "./http-common.js";

/**
 * The routes a session holding a temporary password may still use (AM-24). `login` is here because
 * a sign-in acts under the credentials it is given, not the session the browser presents, and
 * ends that session (SM-9); refused, nobody could sign in on a browser left at the forced change
 * (found in the live QA of 2026-12-09).
 */
export const PASSWORD_CHANGE_ROUTES: ReadonlySet<string> = new Set([
  "whoami",
  "login",
  "logout",
  "password/change",
  "session/activity",
]);

/**
 * Operations that need the caller to have entered their password within `REAUTH_WINDOW_MS`
 * (AM-33): creating accounts, changing who may do what, removing people, and lowering the
 * security floor. A fresh sign-in counts as having entered it.
 */
export const REAUTH_ROUTES: ReadonlySet<string> = new Set([
  "users",
  "users/password",
  "users/role",
  "users/delete",
  "users/delete/finish",
  "users/policy-authoring",
  "organisation/delete",
  "policy/core-rules",
  "users/disable",
  // Enrolling an authenticator is a credential change too: a stolen session must not be able to
  // tie the account to the thief's phone.
  "mfa/setup",
  "mfa/enable",
  "mfa/disable",
  "users/mfa/disable",
]);

export const REAUTH_WINDOW_MS = 10 * 60 * 1000;

/** Whether this session entered its password recently enough for a critical operation. */
export function hasRecentReauth(session: GovernanceSession, nowMs = Date.now()): boolean {
  const at = session.reauthenticatedAt ?? session.createdAt;
  return nowMs - Date.parse(at) <= REAUTH_WINDOW_MS;
}

/**
 * What a session must do before this request can run: change a temporary password (AM-24), or
 * re-enter its password for a critical operation (AM-33). Writes the refusal and returns true
 * when the request must stop here.
 */
export function checkSessionDuties(
  res: ServerResponse,
  route: string,
  method: string,
  session: GovernanceSession | undefined,
): boolean {
  if (!session) {
    return false;
  }
  if (session.mustChangePassword && !PASSWORD_CHANGE_ROUTES.has(route)) {
    sendJson(res, 403, {
      error: {
        message:
          "This account is using a temporary password set by Root. Choose a new password before doing anything else.",
        type: "password_change_required",
      },
    });
    return true;
  }
  if (method === "POST" && REAUTH_ROUTES.has(route) && !hasRecentReauth(session)) {
    sendJson(res, 403, {
      error: {
        message: "Enter your password again to confirm this change.",
        type: "reauth_required",
      },
    });
    return true;
  }
  return false;
}

async function readBody(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<Record<string, unknown> | undefined> {
  const body = await readJsonBodyOrError(req, res, MAX_JSON_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    sendInvalidRequest(res, "request body must be a JSON object");
    return undefined;
  }
  return body as Record<string, unknown>;
}

function requireSession(
  res: ServerResponse,
  session: GovernanceSession | undefined,
): session is GovernanceSession {
  if (!session) {
    sendJson(res, 401, {
      error: { message: "Governance login required", type: GOVERNANCE_LOGIN_REQUIRED_TYPE },
    });
    return false;
  }
  return true;
}

/**
 * Refuses when this account is locked out of password attempts, so re-authentication and the
 * password-change form cannot be used to guess the password the sign-in throttle protects.
 */
function throttled(res: ServerResponse, session: GovernanceSession): boolean {
  if (checkLoginAllowed(loginThrottleKey(session.username)).allowed) {
    return false;
  }
  sendJson(res, 429, {
    error: { message: "Too many incorrect passwords. Try again later.", type: "rate_limited" },
  });
  return true;
}

/** Counts a wrong current password against the account's sign-in throttle, and records it. */
async function recordWrongPassword(session: GovernanceSession): Promise<void> {
  const failure = recordLoginFailure(loginThrottleKey(session.username));
  await auditLoginFailure(session.username, Date.now(), failure.failures);
  if (failure.lockedOut) {
    await auditLoginLockout(session.username, failure.failures);
  }
}

export async function handleGovernanceSecurityRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  route: string,
  session: GovernanceSession | undefined,
  token: string | undefined,
): Promise<boolean> {
  const method = req.method ?? "GET";

  if (route === "session/reauth" && method === "POST") {
    if (!requireSession(res, session) || !token || throttled(res, session)) {
      return true;
    }
    const body = await readBody(req, res);
    if (!body) {
      return true;
    }
    if (typeof body.password !== "string" || !body.password) {
      sendInvalidRequest(res, "password is required");
      return true;
    }
    if (!(await verifyAccountPassword(session.userId, body.password))) {
      await recordWrongPassword(session);
      sendJson(res, 403, {
        error: { message: "Your password is incorrect.", type: "reauth_failed" },
      });
      return true;
    }
    await markSessionReauthenticated(token);
    sendJson(res, 200, { ok: true, validForSeconds: REAUTH_WINDOW_MS / 1000 });
    return true;
  }

  if (route === "password/change" && method === "POST") {
    if (!requireSession(res, session) || !token || throttled(res, session)) {
      return true;
    }
    const body = await readBody(req, res);
    if (!body) {
      return true;
    }
    const { currentPassword, newPassword } = body;
    if (typeof currentPassword !== "string" || typeof newPassword !== "string") {
      sendInvalidRequest(res, "currentPassword and newPassword are required");
      return true;
    }
    try {
      const outcome = await changeOwnPassword({
        userId: session.userId,
        currentPassword,
        newPassword,
        keepToken: token,
      });
      sendJson(res, 200, { ok: true, ...outcome });
    } catch (err) {
      if (err instanceof CurrentPasswordIncorrectError) {
        await recordWrongPassword(session);
        sendJson(res, 403, { error: { message: err.message, type: "reauth_failed" } });
        return true;
      }
      if (err instanceof PasswordTooShortError || err instanceof PasswordRejectedError) {
        sendInvalidRequest(res, err.message);
        return true;
      }
      throw err;
    }
    return true;
  }

  if (route === "users/disable" && method === "POST") {
    if (!requireSession(res, session) || !session.groupId) {
      return true;
    }
    if (session.role !== "root") {
      sendJson(res, 403, {
        error: {
          message: `Requires the root role or higher; you are ${session.role}. Only Root can do this: ask Root.`,
          type: "forbidden",
        },
      });
      return true;
    }
    const body = await readBody(req, res);
    if (!body) {
      return true;
    }
    if (typeof body.userId !== "string" || !body.userId || typeof body.disabled !== "boolean") {
      sendInvalidRequest(res, "userId and disabled (boolean) are required");
      return true;
    }
    try {
      const result = await setAccountDisabled({
        userId: body.userId,
        disabled: body.disabled,
        actor: { name: session.username, role: session.role },
        actorUserId: session.userId,
        groupId: session.groupId,
        ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
      });
      if (!result) {
        sendJson(res, 404, { error: { message: "no such user", type: "not_found" } });
        return true;
      }
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      if (err instanceof AccountDisableRefusedError) {
        sendJson(res, 409, { error: { message: err.message, type: "conflict" } });
        return true;
      }
      throw err;
    }
    return true;
  }

  if (route === "mfa/status" && method === "GET") {
    if (!requireSession(res, session)) {
      return true;
    }
    sendJson(res, 200, { enabled: await hasTotp(session.userId) });
    return true;
  }

  if (route === "mfa/setup" && method === "POST") {
    if (!requireSession(res, session)) {
      return true;
    }
    const started = await beginTotpEnrollment(session.userId);
    if (!started) {
      sendJson(res, 404, { error: { message: "no such user", type: "not_found" } });
      return true;
    }
    sendJson(res, 200, started);
    return true;
  }

  if (route === "mfa/enable" && method === "POST") {
    if (!requireSession(res, session)) {
      return true;
    }
    const body = await readBody(req, res);
    if (!body) {
      return true;
    }
    if (typeof body.code !== "string") {
      sendInvalidRequest(res, "code is required");
      return true;
    }
    try {
      await confirmTotpEnrollment(session.userId, body.code);
      sendJson(res, 200, { ok: true });
    } catch (err) {
      if (err instanceof TotpCodeIncorrectError) {
        sendInvalidRequest(res, err.message);
        return true;
      }
      throw err;
    }
    return true;
  }

  if ((route === "mfa/disable" || route === "users/mfa/disable") && method === "POST") {
    if (!requireSession(res, session) || !session.groupId) {
      return true;
    }
    let userId = session.userId;
    if (route === "users/mfa/disable") {
      if (session.role !== "root") {
        sendJson(res, 403, {
          error: { message: "Only Root can do this: ask Root.", type: "forbidden" },
        });
        return true;
      }
      const body = await readBody(req, res);
      if (!body) {
        return true;
      }
      if (typeof body.userId !== "string" || !body.userId) {
        sendInvalidRequest(res, "userId is required");
        return true;
      }
      userId = body.userId;
    }
    const changed = await disableTotp({
      userId,
      groupId: session.groupId,
      actor: { name: session.username, role: session.role },
      byRootForAnother: userId !== session.userId,
    });
    sendJson(res, 200, { ok: true, changed });
    return true;
  }

  return false;
}
