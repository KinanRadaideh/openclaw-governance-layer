// OWASP Secure Coding Practices, batch 4 (2026-12-09), at the HTTP route and the Chat gate:
//   SM-17 a change from another site is refused before anything runs
//   IV-5  a body must say it is JSON
//   EL-15 invalid requests are recorded
//   EL-17 refused requests are recorded, from the dashboard and from the Chat page
//   FM-3  an executable upload is refused with 415
import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { ADMIN_ACTIONS } from "../governance/admin-audit.js";
import { tailLedger } from "../governance/audit-ledger.js";
import { resetLedgerKeyCacheForTests } from "../governance/ledger-key.js";
import { resetLoginThrottle } from "../governance/login-throttle.js";
import { INSTALLATION_LEDGER_GROUP } from "../governance/paths.js";
import { savePolicy } from "../governance/policy-store.js";
import { defaultPolicyDocument } from "../governance/policy-types.js";
import { resetRefusalAuditForTests } from "../governance/request-refusal-audit.js";
import { resetSessionAuditForTests } from "../governance/session-audit.js";
import { issueSession } from "../governance/session-tokens.js";
import { seedGroupWithAgents } from "../governance/test-group.js";
import { createUser } from "../governance/user-store.js";
import { governChatRequest } from "./governance-chat-gate.js";
import { handleGovernanceAuthRequest } from "./governance-dashboard-auth.js";

let dir: string;
let group: string;
const ROOT_PW = "Tide-Lamp-Orbit-93";
const ADMIN_PW = "Quartz-Fable-Nimbus-7";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-request-security-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  group = await seedGroupWithAgents(["agent-a", "agent-b"]);
  await savePolicy(group, defaultPolicyDocument());
  resetLoginThrottle();
  resetLedgerKeyCacheForTests();
  resetSessionAuditForTests();
  resetRefusalAuditForTests();
  await createUser(
    { username: "boss", password: ROOT_PW, role: "root", groupId: group },
    "bootstrap",
  );
  await createUser(
    { username: "alice", password: ADMIN_PW, role: "administrator", groupId: group },
    "bootstrap",
  );
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  resetLoginThrottle();
  resetLedgerKeyCacheForTests();
  resetSessionAuditForTests();
  resetRefusalAuditForTests();
  await rm(dir, { recursive: true, force: true });
});

type Answer = { status: number; body: any; setCookie?: string };

async function call(
  route: string,
  opts: {
    method?: string;
    body?: string | Buffer;
    cookie?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<Answer> {
  const pathname = `/control-ui/governance/${route}`;
  const payload = opts.body === undefined ? undefined : Buffer.from(opts.body);
  const req = Readable.from(payload ? [payload] : []) as unknown as IncomingMessage;
  Object.assign(req, {
    method: opts.method ?? (payload ? "POST" : "GET"),
    url: pathname,
    headers: {
      host: "127.0.0.1:18789",
      ...(payload ? { "content-length": String(payload.length) } : {}),
      ...(opts.cookie ? { cookie: `oc_gov_session=${opts.cookie}` } : {}),
      ...opts.headers,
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

const json = (body: unknown, extra: Record<string, string> = {}) => ({
  body: JSON.stringify(body),
  headers: { "content-type": "application/json", ...extra },
});

async function signIn(username: string, password: string): Promise<string> {
  const answer = await call("login", json({ username, password }));
  return decodeURIComponent(/oc_gov_session=([^;]*)/.exec(answer.setCookie ?? "")?.[1] ?? "");
}

const ledgerOf = async (groupId: string, action: string) =>
  (await tailLedger(groupId, 5000)).filter((e) => e.toolName === action);

describe("SM-17 and IV-5 at the route", () => {
  it("refuses a cross-site change with valid credentials, and the setting does not change", async () => {
    const token = await signIn("boss", ROOT_PW);
    const refused = await call("policy/hitl-timeout", {
      ...json({ seconds: 301 }, { origin: "http://evil.example" }),
      cookie: token,
    });
    expect(refused.status).toBe(403);
    expect((await call("policy", { cookie: token })).body.hitlTimeoutSeconds).not.toBe(301);
    expect((await ledgerOf(INSTALLATION_LEDGER_GROUP, ADMIN_ACTIONS.requestForbidden)).length).toBe(
      1,
    );
  });

  it("refuses a text/plain body with 415 and records it", async () => {
    const token = await signIn("boss", ROOT_PW);
    const refused = await call("policy/hitl-timeout", {
      body: JSON.stringify({ seconds: 302 }),
      headers: { "content-type": "text/plain" },
      cookie: token,
    });
    expect(refused.status).toBe(415);
    const [entry] = await ledgerOf(INSTALLATION_LEDGER_GROUP, ADMIN_ACTIONS.requestInvalid);
    expect(entry?.resource).toContain("POST policy/hitl-timeout refused, invalid request (415)");
  });
});

describe("EL-15 and EL-17 at the route", () => {
  it("records a 403 once, under the account and tier, however often it is repeated", async () => {
    const token = await signIn("alice", ADMIN_PW);
    for (let i = 0; i < 3; i++) {
      expect((await call("users", { cookie: token })).status).toBe(403);
    }
    const entries = await ledgerOf(group, ADMIN_ACTIONS.requestForbidden);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actor: "alice", actorRole: "administrator" });
    expect(entries[0]?.resource).toContain("GET users refused, not permitted (403)");
  });

  it("records a 400 with its reason", async () => {
    const token = await signIn("boss", ROOT_PW);
    const answer = await call("policy/rules", {
      ...json({ resourceKind: "command", pattern: "(a+)+$", description: "probe" }),
      cookie: token,
    });
    expect(answer.status).toBe(400);
    const [entry] = await ledgerOf(group, ADMIN_ACTIONS.requestInvalid);
    expect(entry?.resource).toContain("catastrophic");
  });

  it("does not record the procedural answers: re-authentication and a forced password change", async () => {
    const token = await signIn("boss", ROOT_PW);
    const file = (await import("node:fs/promises")).readFile;
    const { sessionsFilePath } = await import("../governance/paths.js");
    const sessions = JSON.parse(await file(sessionsFilePath(), "utf8"));
    for (const s of sessions.sessions) {
      s.createdAt = new Date(Date.now() - 11 * 60_000).toISOString();
    }
    await (
      await import("node:fs/promises")
    ).writeFile(sessionsFilePath(), JSON.stringify(sessions));
    const asked = await call("users/password", {
      ...json({ userId: "x", password: "Abc-Def-Ghi-9" }),
      cookie: token,
    });
    expect(asked.body.error.type).toBe("reauth_required");
    expect(await ledgerOf(group, ADMIN_ACTIONS.requestForbidden)).toHaveLength(0);
  });

  it("records a wrong password at the re-check once, as a failed sign-in, not as a forbidden request", async () => {
    // OWASP row 1.7 on the VPS (2026-12-13): one wrong password in "Confirm with your password"
    // wrote both a failed sign-in and "POST session/reauth refused, not permitted (403): Your
    // password is incorrect.", which reads as a permission refusal and counts the same act twice.
    const token = await signIn("boss", ROOT_PW);
    const wrongReauth = await call("session/reauth", {
      ...json({ password: "nope" }),
      cookie: token,
    });
    expect(wrongReauth.body.error.type).toBe("reauth_failed");
    const wrongChange = await call("password/change", {
      ...json({ currentPassword: "nope", newPassword: "Fresh-Harbor-Quill-4" }),
      cookie: token,
    });
    expect(wrongChange.body.error.type).toBe("reauth_failed");
    expect(await ledgerOf(group, ADMIN_ACTIONS.requestForbidden)).toHaveLength(0);
    expect(await ledgerOf(INSTALLATION_LEDGER_GROUP, ADMIN_ACTIONS.requestForbidden)).toHaveLength(
      0,
    );
    const failed = (await tailLedger(INSTALLATION_LEDGER_GROUP, 5000)).filter(
      (e) => e.toolName === "governance.auth.login-failed",
    );
    expect(failed).toHaveLength(2);
  });
});

describe("EL-17 at the Chat gate", () => {
  it("records a request for an agent outside the account's reach", async () => {
    const { listUsers } = await import("../governance/user-store.js");
    const alice = (await listUsers(group)).find((u) => u.username === "alice")!;
    const user = await createUser(
      {
        username: "ulla",
        password: "River-Stone-Owl-5",
        role: "user",
        groupId: group,
        managedBy: alice.id,
      },
      "bootstrap",
    );
    const session = await issueSession({ ...user, assignedAgents: ["agent-a"] });
    const outcome = await governChatRequest({
      method: "chat.history",
      params: { sessionKey: "agent:agent-b:chat-ulla" },
      client: {
        connect: { client: { id: "openclaw-control-ui" } },
        governanceSessionToken: session.token,
      },
      getConfig: () => ({}) as OpenClawConfig,
    });
    expect(outcome && "error" in outcome).toBe(true);
    const entries = await ledgerOf(group, ADMIN_ACTIONS.requestForbidden);
    expect(
      entries.some((e) => e.resource.startsWith("chat chat.history refused, not permitted")),
    ).toBe(true);
  });
});

describe("FM-3 at the route", () => {
  it("answers an executable upload 415", async () => {
    const token = await signIn("boss", ROOT_PW);
    const answer = await call("agent/attachment", {
      body: Buffer.concat([Buffer.from("MZ"), Buffer.alloc(100, 0x90)]),
      headers: {
        "content-type": "application/octet-stream",
        "x-agent-id": "agent-a",
        "x-attachment-name": Buffer.from("tool.exe").toString("base64"),
      },
      cookie: token,
    });
    expect(answer.status).toBe(415);
    expect(answer.body.error.message).toMatch(/executable program/);
  });
});

describe("FM-3 at the Chat gate", () => {
  // T47-OWASP 5.1 on the VPS (2026-12-13): a Windows program attached on the Chat page was
  // accepted and read by the agent from its inbox; only the governance page's upload route
  // checked the type.
  async function ullaSession() {
    const { listUsers } = await import("../governance/user-store.js");
    const alice = (await listUsers(group)).find((u) => u.username === "alice")!;
    const user = await createUser(
      {
        username: "ulla",
        password: "River-Stone-Owl-5",
        role: "user",
        groupId: group,
        managedBy: alice.id,
      },
      "bootstrap",
    );
    return issueSession({ ...user, assignedAgents: ["agent-a"] });
  }

  const send = (token: string, content: string, fileName: string) =>
    governChatRequest({
      method: "chat.send",
      params: {
        sessionKey: "agent:agent-a:chat-ulla",
        message: "what's this file?",
        idempotencyKey: `run-${fileName}`,
        attachments: [{ fileName, mimeType: "application/octet-stream", content }],
      },
      client: {
        connect: { client: { id: "openclaw-control-ui" } },
        governanceSessionToken: token,
      },
      getConfig: () => ({}) as OpenClawConfig,
    });

  it("refuses an executable with the upload route's sentence, and records it", async () => {
    const session = await ullaSession();
    const exe = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(100, 0x90)]).toString("base64");
    const outcome = await send(session.token, exe, "Project7.exe");
    expect(outcome && "error" in outcome && outcome.error?.message).toMatch(
      /^This kind of file is not accepted \(an executable program\)/,
    );
    const entries = await ledgerOf(group, ADMIN_ACTIONS.requestInvalid);
    expect(
      entries.some((e) => e.resource.includes("chat chat.send refused, invalid request")),
    ).toBe(true);
  });

  it("judges the bytes, not the name: an executable called .txt is refused too", async () => {
    const session = await ullaSession();
    const elf = `data:text/plain;base64,${Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(60, 1)]).toString("base64")}`;
    const outcome = await send(session.token, elf, "notes.txt");
    expect(outcome && "error" in outcome && outcome.error?.message).toMatch(/executable program/);
  });

  it("lets text in any language and a PNG through", async () => {
    const session = await ullaSession();
    const arabic = Buffer.from("مرحبا بالعالم\n", "utf8").toString("base64");
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(40, 0),
    ]).toString("base64");
    for (const [content, name] of [
      [arabic, "arabic.txt"],
      [png, "pic.png"],
    ] as const) {
      const outcome = await send(session.token, content, name);
      const message = outcome && "error" in outcome ? (outcome.error?.message ?? "") : "";
      expect(message).not.toMatch(/This kind of file is not accepted/);
    }
  });
});
