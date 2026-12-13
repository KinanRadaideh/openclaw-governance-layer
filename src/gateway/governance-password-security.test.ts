// OWASP Secure Coding Practices, batch 2 (2026-12-09), at the HTTP route:
//   AM-33 critical changes need the password entered within 10 minutes
//   AM-24 a temporary password opens nothing but the password change
//   AM-23 a temporary password past 24 hours does not sign in
//   AM-20 the password-change route
//   AM-16 the policy applies at bootstrap
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetLedgerKeyCacheForTests } from "../governance/ledger-key.js";
import { resetLoginThrottle } from "../governance/login-throttle.js";
import { sessionsFilePath, usersFilePath } from "../governance/paths.js";
import { savePolicy } from "../governance/policy-store.js";
import { defaultPolicyDocument } from "../governance/policy-types.js";
import { resetSessionAuditForTests } from "../governance/session-audit.js";
import { seedGroupWithAgents } from "../governance/test-group.js";
import { createUser } from "../governance/user-store.js";
import { handleGovernanceAuthRequest } from "./governance-dashboard-auth.js";

let dir: string;
let group: string;
const ROOT_PW = "Tide-Lamp-Orbit-93";
const ALICE_PW = "Quartz-Fable-Nimbus-7";
let aliceId: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-password-security-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  group = await seedGroupWithAgents([]);
  await savePolicy(group, defaultPolicyDocument());
  resetLoginThrottle();
  resetLedgerKeyCacheForTests();
  resetSessionAuditForTests();
  await createUser(
    { username: "boss", password: ROOT_PW, role: "root", groupId: group },
    "bootstrap",
  );
  aliceId = (
    await createUser(
      { username: "alice", password: ALICE_PW, role: "administrator", groupId: group },
      "bootstrap",
    )
  ).id;
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  resetLoginThrottle();
  resetLedgerKeyCacheForTests();
  resetSessionAuditForTests();
  await rm(dir, { recursive: true, force: true });
});

type Answer = { status: number; body: any; setCookie?: string };

async function call(
  route: string,
  opts: { body?: unknown; cookie?: string } = {},
): Promise<Answer> {
  const pathname = `/control-ui/governance/${route}`;
  const payload = opts.body === undefined ? "" : JSON.stringify(opts.body);
  const req = Readable.from(payload ? [Buffer.from(payload)] : []) as unknown as IncomingMessage;
  Object.assign(req, {
    method: opts.body === undefined ? "GET" : "POST",
    url: pathname,
    headers: {
      ...(payload
        ? { "content-type": "application/json", "content-length": String(payload.length) }
        : {}),
      ...(opts.cookie ? { cookie: `oc_gov_session=${opts.cookie}` } : {}),
    },
    socket: { remoteAddress: "127.0.0.1" },
  });
  const headers = new Map<string, unknown>();
  const captured: Answer = { status: 0, body: undefined };
  const res = {
    statusCode: 200,
    setHeader(name: string, value: unknown) {
      headers.set(name.toLowerCase(), value);
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    writeHead(status: number) {
      captured.status = status;
      return this;
    },
    end(chunk?: unknown) {
      if (typeof chunk === "string" && chunk) {
        captured.body = JSON.parse(chunk);
      }
      return this;
    },
  } as unknown as ServerResponse;
  expect(await handleGovernanceAuthRequest(req, res, pathname, {})).toBe(true);
  if (captured.status === 0) {
    captured.status = (res as { statusCode: number }).statusCode;
  }
  captured.setCookie = headers.get("set-cookie") as string | undefined;
  return captured;
}

async function signIn(
  username: string,
  password: string,
): Promise<{ answer: Answer; token: string }> {
  const answer = await call("login", { body: { username, password } });
  const token = decodeURIComponent(
    /oc_gov_session=([^;]*)/.exec(answer.setCookie ?? "")?.[1] ?? "",
  );
  return { answer, token };
}

async function ageSessions(minutes: number): Promise<void> {
  const file = JSON.parse(await readFile(sessionsFilePath(), "utf8"));
  const past = new Date(Date.now() - minutes * 60_000).toISOString();
  for (const session of file.sessions) {
    session.createdAt = past;
    delete session.reauthenticatedAt;
  }
  await writeFile(sessionsFilePath(), JSON.stringify(file));
}

describe("AM-33: critical changes need the password again", () => {
  it("a fresh sign-in counts; after 10 minutes the password must be entered again", async () => {
    const { token } = await signIn("boss", ROOT_PW);
    const fresh = await call("users/password", {
      cookie: token,
      body: { userId: aliceId, password: "Root-Chose-This-5" },
    });
    expect(fresh.status).toBe(200);
    await ageSessions(11);
    const stale = await call("users/password", {
      cookie: token,
      body: { userId: aliceId, password: "Root-Chose-This-6" },
    });
    expect(stale.status).toBe(403);
    expect(stale.body.error.type).toBe("reauth_required");
  });

  it("re-authentication with the wrong password is refused and counted; the right one opens the window", async () => {
    const { token } = await signIn("boss", ROOT_PW);
    await ageSessions(11);
    const wrong = await call("session/reauth", { cookie: token, body: { password: "nope" } });
    expect(wrong.status).toBe(403);
    expect(wrong.body.error.type).toBe("reauth_failed");
    const right = await call("session/reauth", { cookie: token, body: { password: ROOT_PW } });
    expect(right.status).toBe(200);
    expect(right.body.validForSeconds).toBe(600);
    const after = await call("users/password", {
      cookie: token,
      body: { userId: aliceId, password: "Root-Chose-This-7" },
    });
    expect(after.status).toBe(200);
  });

  it("five wrong re-authentications lock the account like five wrong sign-ins", async () => {
    const { token } = await signIn("boss", ROOT_PW);
    for (let i = 0; i < 5; i++) {
      await call("session/reauth", { cookie: token, body: { password: `nope-${i}` } });
    }
    const locked = await call("session/reauth", { cookie: token, body: { password: ROOT_PW } });
    expect(locked.status).toBe(429);
  });

  it("reads and ordinary changes do not ask", async () => {
    const { token } = await signIn("boss", ROOT_PW);
    await ageSessions(11);
    expect((await call("policy", { cookie: token })).status).toBe(200);
    expect(
      (await call("policy/hitl-timeout", { cookie: token, body: { seconds: 120 } })).status,
    ).toBe(200);
  });
});

describe("AM-24 and AM-20: a temporary password opens only the password change", () => {
  it("signs in flagged, refuses everything else, and lifts after the change", async () => {
    const { token: rootToken } = await signIn("boss", ROOT_PW);
    await call("users/password", {
      cookie: rootToken,
      body: { userId: aliceId, password: "Root-Chose-This-5" },
    });
    const { answer, token } = await signIn("alice", "Root-Chose-This-5");
    expect(answer.body.mustChangePassword).toBe(true);
    const blocked = await call("policy", { cookie: token });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.type).toBe("password_change_required");
    expect((await call("whoami", { cookie: token })).body.mustChangePassword).toBe(true);
    const changed = await call("password/change", {
      cookie: token,
      body: { currentPassword: "Root-Chose-This-5", newPassword: "Mine-Again-River-4" },
    });
    expect(changed.status).toBe(200);
    expect((await call("policy", { cookie: token })).status).toBe(200);
    expect((await call("whoami", { cookie: token })).body.mustChangePassword).toBeUndefined();
  });

  // Found in the live QA of 2026-12-09: the forced change refused every route but its own, the
  // sign-in included, so nobody could sign in from a browser holding such a session (as SM-9
  // intends for any other presented cookie) without first changing the other person's password.
  it("still lets a sign-in through, which ends the temporary session it presented", async () => {
    const { token: rootToken } = await signIn("boss", ROOT_PW);
    await call("users/password", {
      cookie: rootToken,
      body: { userId: aliceId, password: "Root-Chose-This-5" },
    });
    const { token: temporary } = await signIn("alice", "Root-Chose-This-5");
    const other = await call("login", {
      cookie: temporary,
      body: { username: "boss", password: ROOT_PW },
    });
    expect(other.status).toBe(200);
    expect(other.body.username).toBe("boss");
    expect((await call("whoami", { cookie: temporary })).status).toBe(401);
    // Nothing else opened: the temporary session's other routes stay refused while it lives.
    const { token: again } = await signIn("alice", "Root-Chose-This-5");
    expect((await call("policy", { cookie: again })).body.error.type).toBe(
      "password_change_required",
    );
    expect((await call("session/reauth", { cookie: again, body: { password: "x" } })).status).toBe(
      403,
    );
  });

  it("answers a weak or reused new password 400 and a wrong current one 403", async () => {
    const { token } = await signIn("alice", ALICE_PW);
    const weak = await call("password/change", {
      cookie: token,
      body: { currentPassword: ALICE_PW, newPassword: "password1" },
    });
    expect(weak.status).toBe(400);
    const reused = await call("password/change", {
      cookie: token,
      body: { currentPassword: ALICE_PW, newPassword: ALICE_PW },
    });
    expect(reused.status).toBe(400);
    const wrong = await call("password/change", {
      cookie: token,
      body: { currentPassword: "nope", newPassword: "Mine-Again-River-4" },
    });
    expect(wrong.status).toBe(403);
  });
});

describe("AM-23: an expired temporary password", () => {
  it("is refused at sign-in with its own reason", async () => {
    const { token: rootToken } = await signIn("boss", ROOT_PW);
    await call("users/password", {
      cookie: rootToken,
      body: { userId: aliceId, password: "Root-Chose-This-5" },
    });
    const file = JSON.parse(await readFile(usersFilePath(), "utf8"));
    file.users.find((u: { id: string }) => u.id === aliceId).temporaryPasswordExpiresAt = new Date(
      Date.now() - 1000,
    ).toISOString();
    await writeFile(usersFilePath(), JSON.stringify(file));
    const answer = await call("login", {
      body: { username: "alice", password: "Root-Chose-This-5" },
    });
    expect(answer.status).toBe(401);
    expect(answer.body.error.type).toBe("temporary_password_expired");
  });
});

// Mohammad's decision of 2026-12-13, after the VPS retest: a new account signed straight in with
// the password Root typed into the create form. That password is as much Root's choice as a
// reset's, so it is temporary too.
describe("AM-23 and AM-24: the password Root sets when creating an account", () => {
  it("is temporary: the new account signs in only to choose its own", async () => {
    const { token: rootToken } = await signIn("boss", ROOT_PW);
    const created = await call("users", {
      cookie: rootToken,
      body: { username: "carol", password: "Root-Chose-This-8", role: "administrator" },
    });
    expect(created.status).toBe(200);
    expect(created.body.mustChangePassword).toBe(true);
    const { answer, token } = await signIn("carol", "Root-Chose-This-8");
    expect(answer.status).toBe(200);
    expect(answer.body.mustChangePassword).toBe(true);
    const blocked = await call("policy", { cookie: token });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.type).toBe("password_change_required");
    const changed = await call("password/change", {
      cookie: token,
      body: { currentPassword: "Root-Chose-This-8", newPassword: "Lantern-Spruce-Wave-6" },
    });
    expect(changed.status).toBe(200);
    expect((await call("policy", { cookie: token })).status).toBe(200);
    const listed = await call("users", { cookie: (await signIn("boss", ROOT_PW)).token });
    const carol = listed.body.find((u: { username: string }) => u.username === "carol");
    expect(carol.mustChangePassword).toBeUndefined();
  });

  it("stops signing in after 24 hours, like a reset", async () => {
    const { token: rootToken } = await signIn("boss", ROOT_PW);
    const created = await call("users", {
      cookie: rootToken,
      body: { username: "carol", password: "Root-Chose-This-8", role: "administrator" },
    });
    const expiresAt = Date.parse(created.body.temporaryPasswordExpiresAt);
    expect(expiresAt - Date.now()).toBeGreaterThan(23.9 * 60 * 60 * 1000);
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
    const file = JSON.parse(await readFile(usersFilePath(), "utf8"));
    file.users.find(
      (u: { username: string }) => u.username === "carol",
    ).temporaryPasswordExpiresAt = new Date(Date.now() - 1000).toISOString();
    await writeFile(usersFilePath(), JSON.stringify(file));
    const answer = await call("login", {
      body: { username: "carol", password: "Root-Chose-This-8" },
    });
    expect(answer.status).toBe(401);
    expect(answer.body.error.type).toBe("temporary_password_expired");
  });

  it("tells the new account nothing about a reset, since there was none", async () => {
    const { token: rootToken } = await signIn("boss", ROOT_PW);
    await call("users", {
      cookie: rootToken,
      body: { username: "carol", password: "Root-Chose-This-8", role: "administrator" },
    });
    const { answer } = await signIn("carol", "Root-Chose-This-8");
    expect(JSON.stringify(answer.body)).not.toContain("passwordReset");
  });
});
