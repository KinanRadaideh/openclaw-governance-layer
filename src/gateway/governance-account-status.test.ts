// OWASP Secure Coding Practices, batch 3 (2026-12-09), at the HTTP route: the sign-in notice
// (AM-25, AM-30), Root's account list showing sign-ins (AC-21), and disabling (AC-22).
import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetLedgerKeyCacheForTests } from "../governance/ledger-key.js";
import { resetLoginThrottle } from "../governance/login-throttle.js";
import { savePolicy } from "../governance/policy-store.js";
import { defaultPolicyDocument } from "../governance/policy-types.js";
import { resetSessionAuditForTests } from "../governance/session-audit.js";
import { seedGroupWithAgents } from "../governance/test-group.js";
import { createUser } from "../governance/user-store.js";
import { handleGovernanceAuthRequest } from "./governance-dashboard-auth.js";

let dir: string;
let group: string;
let aliceId: string;
const ROOT_PW = "Tide-Lamp-Orbit-93";
const ALICE_PW = "Quartz-Fable-Nimbus-7";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-account-status-route-"));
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

describe("AM-30 and AM-25: the sign-in notice", () => {
  it("tells the person the failed attempts since their last sign-in", async () => {
    await signIn("alice", ALICE_PW);
    await call("login", { body: { username: "alice", password: "wrong-1" } });
    await call("login", { body: { username: "alice", password: "wrong-2" } });
    const { answer } = await signIn("alice", ALICE_PW);
    expect(answer.body.signInNotice.failedSinceLast).toBe(2);
    expect(answer.body.signInNotice.previousSignInAt).toBeDefined();
  });

  it("tells the person Root reset their password", async () => {
    const { token } = await signIn("boss", ROOT_PW);
    await call("users/password", {
      cookie: token,
      body: { userId: aliceId, password: "Root-Chose-This-5" },
    });
    const { answer } = await signIn("alice", "Root-Chose-This-5");
    expect(answer.body.signInNotice.passwordReset.by).toBe("boss");
  });
});

describe("AC-21: Root's list shows sign-ins", () => {
  it("lists the last sign-in and never the password history", async () => {
    await signIn("alice", ALICE_PW);
    const { token } = await signIn("boss", ROOT_PW);
    const users = await call("users", { cookie: token });
    const alice = users.body.find((u: { id: string }) => u.id === aliceId);
    expect(alice.lastSignInAt).toBeDefined();
    expect(JSON.stringify(users.body)).not.toMatch(/passwordHash|passwordHistory/);
  });
});

describe("AC-22: disabling an account", () => {
  it("is Root's: an Administrator is refused", async () => {
    const { token } = await signIn("alice", ALICE_PW);
    const refused = await call("users/disable", {
      cookie: token,
      body: { userId: aliceId, disabled: true },
    });
    expect(refused.status).toBe(403);
  });

  it("ends the account's session at once and refuses its sign-in until enabled", async () => {
    const { token: aliceToken } = await signIn("alice", ALICE_PW);
    const { token } = await signIn("boss", ROOT_PW);
    const disabled = await call("users/disable", {
      cookie: token,
      body: { userId: aliceId, disabled: true },
    });
    expect(disabled.status).toBe(200);
    expect((await call("whoami", { cookie: aliceToken })).status).toBe(401);
    const refused = await call("login", { body: { username: "alice", password: ALICE_PW } });
    expect(refused.status).toBe(401);
    expect(refused.body.error.type).toBe("account_disabled");
    // A wrong password for a disabled account still says only "Invalid credentials".
    const wrong = await call("login", { body: { username: "alice", password: "nope" } });
    expect(wrong.body.error.type).toBe("unauthorized");
    await call("users/disable", { cookie: token, body: { userId: aliceId, disabled: false } });
    expect((await signIn("alice", ALICE_PW)).answer.status).toBe(200);
  });

  it("refuses Root disabling itself with 409", async () => {
    const { answer, token } = await signIn("boss", ROOT_PW);
    expect(answer.status).toBe(200);
    const users = await call("users", { cookie: token });
    const boss = users.body.find((u: { username: string }) => u.username === "boss");
    const refused = await call("users/disable", {
      cookie: token,
      body: { userId: boss.id, disabled: true },
    });
    expect(refused.status).toBe(409);
  });
});
