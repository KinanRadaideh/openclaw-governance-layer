// OWASP Secure Coding Practices, batch 1 (2026-12-09), at the HTTP route:
//   SM-7  a session ends after inactivity; the person's actions keep it alive, background reads do not
//   SM-9  a session cookie presented at sign-in is ended
//   SM-11 a new sign-in ends the account's other sessions, and they are told why
//   SM-19 the cookie is `Secure` when the request arrived over TLS, and only then
//   EL-19 a request presenting an ended or forged session is recorded
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADMIN_ACTIONS } from "../governance/admin-audit.js";
import { tailLedger } from "../governance/audit-ledger.js";
import { resetLedgerKeyCacheForTests } from "../governance/ledger-key.js";
import { resetLoginThrottle } from "../governance/login-throttle.js";
import { INSTALLATION_LEDGER_GROUP, sessionsFilePath } from "../governance/paths.js";
import { savePolicy } from "../governance/policy-store.js";
import { defaultPolicyDocument } from "../governance/policy-types.js";
import { resetSessionAuditForTests } from "../governance/session-audit.js";
import { seedGroupWithAgents } from "../governance/test-group.js";
import { createUser } from "../governance/user-store.js";
import { handleGovernanceAuthRequest } from "./governance-dashboard-auth.js";

let dir: string;
let group: string;
const PASSWORD = "Tide-Lamp-Orbit-93";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-session-security-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  group = await seedGroupWithAgents([]);
  await savePolicy(group, defaultPolicyDocument());
  resetLoginThrottle();
  resetLedgerKeyCacheForTests();
  resetSessionAuditForTests();
  await createUser(
    { username: "alice", password: PASSWORD, role: "root", groupId: group },
    "bootstrap",
  );
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  delete process.env.OPENCLAW_GOVERNANCE_SESSION_IDLE_MINUTES;
  resetLoginThrottle();
  resetLedgerKeyCacheForTests();
  resetSessionAuditForTests();
  await rm(dir, { recursive: true, force: true });
});

type Answer = { status: number; body: any; setCookie?: string };

async function call(
  route: string,
  opts: {
    method?: string;
    body?: unknown;
    cookie?: string;
    tls?: boolean;
    headers?: Record<string, string>;
  } = {},
): Promise<Answer> {
  const pathname = `/control-ui/governance/${route}`;
  const payload = opts.body === undefined ? "" : JSON.stringify(opts.body);
  const req = Readable.from(payload ? [Buffer.from(payload)] : []) as unknown as IncomingMessage;
  Object.assign(req, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    url: pathname,
    headers: {
      ...(payload
        ? { "content-type": "application/json", "content-length": String(payload.length) }
        : {}),
      ...(opts.cookie ? { cookie: `oc_gov_session=${opts.cookie}` } : {}),
      ...opts.headers,
    },
    socket: { encrypted: opts.tls === true, remoteAddress: "127.0.0.1" },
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

function tokenOf(answer: Answer): string {
  const match = /oc_gov_session=([^;]*)/.exec(answer.setCookie ?? "");
  expect(match?.[1]).toBeTruthy();
  return decodeURIComponent(match![1]!);
}

const signIn = (cookie?: string, tls = false) =>
  call("login", { body: { username: "alice", password: PASSWORD }, cookie, tls });

async function backdateActivity(minutesAgo: number): Promise<void> {
  const file = JSON.parse(await readFile(sessionsFilePath(), "utf8"));
  const past = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  for (const session of file.sessions) {
    session.lastActiveAt = past;
    session.createdAt = past;
  }
  await writeFile(sessionsFilePath(), JSON.stringify(file));
}

async function lastActiveAt(): Promise<string> {
  const file = JSON.parse(await readFile(sessionsFilePath(), "utf8"));
  return file.sessions[0].lastActiveAt;
}

async function rejectedEntries(groupId: string) {
  return (await tailLedger(groupId, 500)).filter(
    (entry) => entry.toolName === ADMIN_ACTIONS.authSessionRejected,
  );
}

describe("SM-7: inactivity ends a session", () => {
  it("refuses a session idle past the limit, and records why", async () => {
    process.env.OPENCLAW_GOVERNANCE_SESSION_IDLE_MINUTES = "5";
    const token = tokenOf(await signIn());
    await backdateActivity(6);
    const answer = await call("whoami", { cookie: token });
    expect(answer.status).toBe(401);
    const [entry] = await rejectedEntries(group);
    expect(entry?.resource).toContain("ended after inactivity");
  });

  it("keeps a session inside the limit", async () => {
    process.env.OPENCLAW_GOVERNANCE_SESSION_IDLE_MINUTES = "5";
    const token = tokenOf(await signIn());
    await backdateActivity(4);
    expect((await call("whoami", { cookie: token })).status).toBe(200);
  });

  it("counts the activity ping and changes, not background reads", async () => {
    const token = tokenOf(await signIn());
    await backdateActivity(10);
    const before = await lastActiveAt();
    await call("policy", { cookie: token });
    await call("whoami", { cookie: token });
    expect(await lastActiveAt()).toBe(before);
    expect((await call("session/activity", { body: {}, cookie: token })).status).toBe(200);
    expect(Date.parse(await lastActiveAt())).toBeGreaterThan(Date.parse(before));
  });

  it("answers the ping 401 without a session", async () => {
    expect((await call("session/activity", { body: {} })).status).toBe(401);
  });
});

describe("SM-9 and SM-11: one sign-in at a time", () => {
  it("ends a session cookie presented at sign-in", async () => {
    const first = tokenOf(await signIn());
    tokenOf(await signIn(first));
    expect((await call("whoami", { cookie: first })).status).toBe(401);
  });

  // QA 2026-12-17: the test above signs in to the same account, so SM-11 ends the first session
  // whatever SM-9 does (the mutation sweep switched SM-9 off and it still passed). A sign-in to
  // another account, with this one's cookie presented, is ended by SM-9 alone.
  it("ends a presented cookie of another account, which SM-11 would leave alone", async () => {
    await createUser(
      { username: "bob", password: PASSWORD, role: "administrator", groupId: group },
      "bootstrap",
    );
    const alices = tokenOf(await signIn());
    const bobs = tokenOf(
      await call("login", { body: { username: "bob", password: PASSWORD }, cookie: alices }),
    );
    expect((await call("whoami", { cookie: alices })).status).toBe(401);
    expect((await call("whoami", { cookie: bobs })).status).toBe(200);
  });

  it("ends the account's other sessions, records how many, and tells the ended one why", async () => {
    const first = tokenOf(await signIn());
    const second = tokenOf(await signIn());
    expect((await call("whoami", { cookie: second })).status).toBe(200);
    expect((await call("whoami", { cookie: first })).status).toBe(401);
    const logins = (await tailLedger(group, 500)).filter(
      (entry) => entry.toolName === ADMIN_ACTIONS.authLogin,
    );
    expect(logins.at(-1)?.resource).toContain("ended 1 other session(s)");
    const [rejected] = await rejectedEntries(group);
    expect(rejected?.resource).toContain("ended by a later sign-in");
  });
});

describe("SM-19: Secure cookie over TLS only", () => {
  it("adds Secure when the request arrived over TLS", async () => {
    expect((await signIn(undefined, true)).setCookie).toMatch(/; Secure$/);
  });

  it("leaves it off over plain HTTP, where a Secure cookie would never be sent", async () => {
    expect((await signIn()).setCookie).not.toContain("Secure");
  });

  it("trusts X-Forwarded-Proto only from a trusted proxy", async () => {
    const answer = await call("login", {
      body: { username: "alice", password: PASSWORD },
      headers: { "x-forwarded-proto": "https" },
    });
    expect(answer.setCookie).not.toContain("Secure");
  });
});

describe("EL-19: refused sessions are recorded", () => {
  it("records a forged token once, in the installation trail, without the token", async () => {
    const forged = "f".repeat(64);
    await call("whoami", { cookie: forged });
    await call("policy", { cookie: forged });
    const entries = await rejectedEntries(INSTALLATION_LEDGER_GROUP);
    expect(entries).toHaveLength(1);
    expect(JSON.stringify(entries)).not.toContain(forged);
  });

  it("records nothing for a request with no cookie at all", async () => {
    await call("whoami");
    expect(await rejectedEntries(INSTALLATION_LEDGER_GROUP)).toHaveLength(0);
  });
});

describe("AM-31: password spraying is reported once per source", () => {
  it("records failures from one source against five different accounts", async () => {
    const { resetLoginSourceGuardForTests } = await import("../governance/login-source-guard.js");
    resetLoginSourceGuardForTests();
    for (const name of ["ann", "ben", "cat", "dan", "eve", "fay"]) {
      await call("login", { body: { username: name, password: "Spray-Guess-2026" } });
    }
    const entries = (await tailLedger(INSTALLATION_LEDGER_GROUP, 500)).filter(
      (entry) => entry.toolName === ADMIN_ACTIONS.authSpraySuspected,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]?.resource).toContain("against 5 different accounts");
    resetLoginSourceGuardForTests();
  });
});
