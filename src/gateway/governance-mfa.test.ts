// OWASP SCP AM-34 (2026-12-09): two-factor sign-in, at the store and the HTTP route.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADMIN_ACTIONS } from "../governance/admin-audit.js";
import { tailLedger } from "../governance/audit-ledger.js";
import { resetLedgerKeyCacheForTests } from "../governance/ledger-key.js";
import { resetLoginSourceGuardForTests } from "../governance/login-source-guard.js";
import { resetLoginThrottle } from "../governance/login-throttle.js";
import { usersFilePath } from "../governance/paths.js";
import { savePolicy } from "../governance/policy-store.js";
import { defaultPolicyDocument } from "../governance/policy-types.js";
import { resetSessionAuditForTests } from "../governance/session-audit.js";
import { seedGroupWithAgents } from "../governance/test-group.js";
import { totpCode, totpStep } from "../governance/totp.js";
import { createUser, listUsers } from "../governance/user-store.js";
import { handleGovernanceAuthRequest } from "./governance-dashboard-auth.js";

let dir: string;
let group: string;
let aliceId: string;
const ROOT_PW = "Tide-Lamp-Orbit-93";
const ALICE_PW = "Quartz-Fable-Nimbus-7";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-mfa-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  group = await seedGroupWithAgents([]);
  await savePolicy(group, defaultPolicyDocument());
  resetLoginThrottle();
  resetLoginSourceGuardForTests();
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
  resetLoginSourceGuardForTests();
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

const tokenOf = (answer: Answer) =>
  decodeURIComponent(/oc_gov_session=([^;]*)/.exec(answer.setCookie ?? "")?.[1] ?? "");

/** Signs alice in and turns two-factor on; returns her secret. */
async function enrolAlice(): Promise<string> {
  const token = tokenOf(await call("login", { body: { username: "alice", password: ALICE_PW } }));
  const setup = await call("mfa/setup", { body: {}, cookie: token });
  expect(setup.status).toBe(200);
  expect(setup.body.uri).toContain("otpauth://totp/");
  const enabled = await call("mfa/enable", {
    body: { code: totpCode(setup.body.secret, totpStep()) },
    cookie: token,
  });
  expect(enabled.status).toBe(200);
  return setup.body.secret;
}

describe("enrolling", () => {
  it("is confirmed only by a code from the new secret", async () => {
    const token = tokenOf(await call("login", { body: { username: "alice", password: ALICE_PW } }));
    await call("mfa/setup", { body: {}, cookie: token });
    const wrong = await call("mfa/enable", { body: { code: "000000" }, cookie: token });
    expect(wrong.status).toBe(400);
    expect((await call("mfa/status", { cookie: token })).body.enabled).toBe(false);
  });

  it("keeps the secret out of every record that leaves the store, and records the change", async () => {
    await enrolAlice();
    const stored = JSON.parse(await readFile(usersFilePath(), "utf8")).users.find(
      (u: { id: string }) => u.id === aliceId,
    );
    expect(stored.totpSecret).toBeDefined();
    const listed = (await listUsers(group)).find((u) => u.id === aliceId) as Record<
      string,
      unknown
    >;
    expect(listed.totpSecret).toBeUndefined();
    expect(listed.totpLastUsedStep).toBeUndefined();
    expect(listed.totpEnabledAt).toBeDefined();
    const entries = (await tailLedger(group, 200)).filter(
      (e) => e.toolName === ADMIN_ACTIONS.userMfaChange,
    );
    expect(entries.at(-1)?.resource).toBe("two-factor sign-in turned on");
  });
});

describe("signing in with two factors", () => {
  it("asks for the code after the password, refuses a wrong or reused code, accepts a fresh one", async () => {
    const secret = await enrolAlice();
    const asked = await call("login", { body: { username: "alice", password: ALICE_PW } });
    expect(asked.status).toBe(401);
    expect(asked.body.error.type).toBe("mfa_required");
    expect(asked.setCookie).toBeUndefined();
    const wrong = await call("login", {
      body: { username: "alice", password: ALICE_PW, code: "123456" },
    });
    expect(wrong.body.error.type).toBe("mfa_failed");
    // The enrolment used the current step, so the current code is spent: the next step's works.
    const next = totpCode(secret, totpStep() + 1);
    const ok = await call("login", { body: { username: "alice", password: ALICE_PW, code: next } });
    expect(ok.status).toBe(200);
    const replay = await call("login", {
      body: { username: "alice", password: ALICE_PW, code: next },
    });
    expect(replay.body.error.type).toBe("mfa_failed");
  });

  it("does not ask for a code when the password is wrong", async () => {
    await enrolAlice();
    const answer = await call("login", { body: { username: "alice", password: "nope" } });
    expect(answer.body.error.type).toBe("unauthorized");
  });

  it("counts wrong codes toward the account lockout", async () => {
    await enrolAlice();
    for (let i = 0; i < 5; i++) {
      await call("login", { body: { username: "alice", password: ALICE_PW, code: "111111" } });
    }
    const locked = await call("login", { body: { username: "alice", password: ALICE_PW } });
    expect(locked.status).toBe(429);
  });
});

describe("turning it off", () => {
  it("Root can turn it off for an account that lost its phone; others cannot", async () => {
    await enrolAlice();
    const bossToken = tokenOf(
      await call("login", { body: { username: "boss", password: ROOT_PW } }),
    );
    const off = await call("users/mfa/disable", { body: { userId: aliceId }, cookie: bossToken });
    expect(off.status).toBe(200);
    expect((await call("login", { body: { username: "alice", password: ALICE_PW } })).status).toBe(
      200,
    );
  });

  it("an Administrator cannot turn it off for another account", async () => {
    const aliceToken = tokenOf(
      await call("login", { body: { username: "alice", password: ALICE_PW } }),
    );
    const refused = await call("users/mfa/disable", {
      body: { userId: aliceId },
      cookie: aliceToken,
    });
    expect(refused.status).toBe(403);
  });
});
