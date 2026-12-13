// OpenClaw's Chat page answers to the governance account signed in (2026-12-01, Mohammad's
// rule): nobody signed in, no agent and "sign in first"; a Viewer, none; a User, their own;
// an Administrator or Root, every agent in the organisation. Ask OpenClaw is turned off for
// every account, Root included (2026-12-13). Conversations are private to each account,
// Administrators included.
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import {
  clearActiveSessionsSupplier,
  registerActiveSessionsSupplier,
} from "../governance/active-sessions.js";
import { tailLedger } from "../governance/audit-ledger.js";
import {
  chatAccountForConversation,
  resetChatAccountRuns,
  takeChatAccountRun,
  takeChatCancel,
  takeChatFirstMessageFiles,
  takeChatRunNote,
} from "../governance/chat-account-runs.js";
import { lockedPromptRefusal } from "../governance/lockdown-wording.js";
import { lockAgent, unlockAgent } from "../governance/policy-store.js";
import type { GovernanceRole } from "../governance/roles.js";
import { issueSession, revokeSession } from "../governance/session-tokens.js";
import { seedGroupWithAgents } from "../governance/test-group.js";
import {
  advertisedGatewayMethods,
  AGENT_NOT_ASSIGNED_REASON,
  ASK_OPENCLAW_OFF,
  attachmentFacts,
  canReceiveGovernedChatEvent,
  chatTurnScopes,
  type GovernedChatClient,
  governChatRequest,
  armGovernedChatTurnLimit,
  governedChatTurnTimeoutMs,
  isGovernedChatTurn,
  MODEL_IS_THE_AGENTS,
  ownsSessionKey,
  resolveGovernedChatAccount,
  SIGN_IN_FIRST,
} from "./governance-chat-gate.js";
import { watchGovernedChatStop } from "./governance-chat-stop.js";
import {
  clientHasAdminScope,
  resolveAllowModelOverrideFromClient,
} from "./server-methods/agent-handler-helpers.js";
import { hasGatewayAdminScope } from "./server-methods/chat-origin-routing.js";
import type { GatewayRequestHandler } from "./server-methods/types.js";

const cfg = {} as OpenClawConfig;
let dir: string;
let groupId: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-chat-gate-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  groupId = await seedGroupWithAgents(["agent-a", "agent-b"]);
  resetChatAccountRuns();
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  await rm(dir, { recursive: true, force: true });
});

const NAMES: Record<string, string> = {
  user: "UserTest",
  viewer: "Viewer1",
  administrator: "Admin1",
  root: "ROOT",
};

async function signedIn(role: GovernanceRole, assignedAgents: string[] = [], username?: string) {
  const session = await issueSession({
    id: `user-${username ?? role}`,
    username: username ?? NAMES[role] ?? role,
    role,
    assignedAgents,
    groupId,
  });
  return session.token;
}

function browser(token?: string): GovernedChatClient {
  return {
    connect: { client: { id: "openclaw-control-ui" } },
    ...(token ? { governanceSessionToken: token } : {}),
  };
}

/** An account's own main conversation with an agent, as the Chat page names it. */
const own = (agentId: string, account = "usertest") => `agent:${agentId}:chat-${account}`;

const send = (sessionKey: string, runId = "run-1") => ({
  sessionKey,
  message: "hello",
  idempotencyKey: runId,
});

async function gate(method: string, params: unknown, client = browser()) {
  return governChatRequest({ method, params, client, getConfig: () => cfg });
}

function errorMessage(outcome: Awaited<ReturnType<typeof gate>>): string | undefined {
  return outcome && "error" in outcome ? outcome.error.message : undefined;
}

function filtered(outcome: Awaited<ReturnType<typeof gate>>, result: unknown): unknown {
  const filter = outcome && !("error" in outcome) ? outcome.filterResult : undefined;
  if (!filter) {
    throw new Error("expected a filtered result");
  }
  return filter(result);
}

describe("nobody signed in to governance", () => {
  it("passes a Gateway-internal client with no connection details (plugin subagent runs)", async () => {
    // isGovernedChatTurn read `client.connect.client` and threw for such a client, failing
    // the agent handler's owner check (found 2026-12-03 by agent.test.ts).
    const internal = { governanceChatAccount: { accountId: "a" } } as never;
    expect(isGovernedChatTurn(internal)).toBe(false);
    expect(canReceiveGovernedChatEvent(internal, [own("agent-a")])).toBe(true);
    expect(
      await governChatRequest({
        method: "chat.send",
        params: send(own("agent-a")),
        client: internal,
        getConfig: () => cfg,
      }),
    ).toBeUndefined();
  });

  it("refuses every agent request from the Chat page with 'sign in first'", async () => {
    expect(errorMessage(await gate("chat.send", send(own("agent-a"))))).toBe(SIGN_IN_FIRST);
    expect(errorMessage(await gate("agents.list", {}))).toBe(SIGN_IN_FIRST);
    expect(errorMessage(await gate("chat.history", { sessionKey: own("agent-a") }))).toBe(
      SIGN_IN_FIRST,
    );
  });

  it("refuses after the session is revoked, on the same connection", async () => {
    const token = await signedIn("user", ["agent-a"]);
    const client = browser(token);
    expect(await gate("chat.send", send(own("agent-a")), client)).toBeUndefined();
    expect(client.governanceChatAccount).toEqual({ segment: "chat-usertest", role: "user" });
    await revokeSession(token);
    expect(errorMessage(await gate("chat.send", send(own("agent-a")), client))).toBe(SIGN_IN_FIRST);
    // And its live events stop with it.
    expect(client.governanceChatAccount).toBeUndefined();
  });

  it("leaves other clients and other methods alone", async () => {
    const cli = { connect: { client: { id: "cli" } } };
    expect(await gate("chat.send", send("agent:agent-a:main"), cli)).toBeUndefined();
    expect(await gate("config.get", {})).toBeUndefined();
  });
});

describe("a User", () => {
  it("talks to their own agent, and the turn is noted under their name", async () => {
    const token = await signedIn("user", ["agent-a"]);
    expect(await gate("chat.send", send(own("agent-a"), "run-7"), browser(token))).toBeUndefined();
    expect(takeChatAccountRun("run-7")).toEqual({ name: "UserTest", role: "user" });
    // Also by conversation, for a queued turn that runs under a new run id (T47 6k.11).
    expect(chatAccountForConversation(own("agent-a"))).toEqual({ name: "UserTest", role: "user" });
  });

  it("is refused another agent, by name, with what to do", async () => {
    const token = await signedIn("user", ["agent-a"]);
    const message = errorMessage(await gate("chat.send", send(own("agent-b")), browser(token)));
    expect(message).toContain('UserTest (user) cannot talk to agent "agent-b"');
    expect(message).toContain("ask an Administrator to assign it");
    expect(
      errorMessage(
        await gate("sessions.patch", { key: own("agent-b"), label: "x" }, browser(token)),
      ),
    ).toContain("cannot talk to agent");
    // Marked, so the Control UI reads its agent list again and moves off the agent (findings AE
    // and AH, 2026-12-13); another refusal, such as somebody else's conversation, is not.
    const refused = await gate("chat.history", { sessionKey: own("agent-b") }, browser(token));
    expect(refused).toMatchObject({ error: { details: { reason: AGENT_NOT_ASSIGNED_REASON } } });
    const notMine = await gate(
      "chat.history",
      { sessionKey: own("agent-a", "someone-else") },
      browser(token),
    );
    expect(errorMessage(notMine)).toContain("not one of UserTest's");
    expect(notMine).not.toMatchObject({ error: { details: expect.anything() } });
  });

  it("is listed only their own agents, with their own conversation as the main one", async () => {
    const token = await signedIn("user", ["agent-a"]);
    const list = await gate("agents.list", {}, browser(token));
    expect(
      filtered(list, {
        agents: [{ id: "agent-a" }, { id: "agent-b" }, { id: "main" }],
        defaultId: "main",
        mainKey: "main",
      }),
    ).toEqual({ agents: [{ id: "agent-a" }], defaultId: "agent-a", mainKey: "chat-usertest" });
  });

  // T47 6k.6 (2026-12-03): the Chat page's start-up reply carries the agent list too; UserTest's
  // picker listed every agent from it.
  it("is listed only their own agents in the Chat page's start-up reply", async () => {
    const token = await signedIn("user", ["agent-a"]);
    const startup = await gate("chat.startup", { sessionKey: own("agent-a") }, browser(token));
    expect(
      filtered(startup, {
        messages: [{ role: "assistant", text: "hi" }],
        agentsList: {
          agents: [{ id: "agent-a" }, { id: "agent-b" }, { id: "main" }],
          defaultId: "main",
          mainKey: "main",
        },
      }),
    ).toEqual({
      messages: [{ role: "assistant", text: "hi" }],
      agentsList: { agents: [{ id: "agent-a" }], defaultId: "agent-a", mainKey: "chat-usertest" },
    });
    expect(filtered(startup, { messages: [] })).toEqual({ messages: [] });
  });

  it("is listed only their own conversations, even on a list that names the agent", async () => {
    const token = await signedIn("user", ["agent-a"]);
    const rows = {
      sessions: [
        { key: own("agent-a") },
        { key: `${own("agent-a")}:second` },
        { key: own("agent-a", "admin1") },
        { key: "agent:agent-a:main" },
        { key: own("agent-b") },
        { label: "no agent" },
      ],
    };
    const expected = {
      sessions: [
        { key: own("agent-a") },
        { key: `${own("agent-a")}:second` },
        { label: "no agent" },
      ],
    };
    expect(filtered(await gate("sessions.list", {}, browser(token)), rows)).toEqual(expected);
    expect(
      filtered(await gate("sessions.list", { agentId: "agent-a" }, browser(token)), rows),
    ).toEqual(expected);
  });

  it("is listed their new chat although the Gateway parented it to the shared main conversation", async () => {
    // T47 6l, 2026-12-03: the VPS stored UserTest's new chat with
    // parentSessionKey "agent:zebra-quill:main", and the list dropped it.
    const token = await signedIn("user", ["agent-a"]);
    const newChat = `${own("agent-a")}:e89b616c-8039-45ed-837c-3558680bb8f8`;
    const rows = {
      sessions: [
        {
          key: newChat,
          parentSessionKey: "agent:agent-a:main",
          controlOwnerSessionKey: own("agent-a", "admin1"),
          sessionKeys: [own("agent-a"), "agent:agent-a:main"],
          agentId: "agent-a",
          kind: "direct",
        },
        { key: own("agent-a", "admin1"), parentSessionKey: own("agent-a") },
        { key: `${own("agent-b")}:x`, parentSessionKey: own("agent-a") },
        { key: `${own("agent-a")}:y`, agentId: "agent-b" },
      ],
    };
    expect(filtered(await gate("sessions.list", {}, browser(token)), rows)).toEqual({
      sessions: [
        { key: newChat, sessionKeys: [own("agent-a")], agentId: "agent-a", kind: "direct" },
      ],
    });
  });

  it("keeps a reference to a conversation of their own on a listed row", async () => {
    const token = await signedIn("user", ["agent-a"]);
    const row = { key: `${own("agent-a")}:t`, parentSessionKey: own("agent-a") };
    expect(filtered(await gate("sessions.list", {}, browser(token)), { sessions: [row] })).toEqual({
      sessions: [row],
    });
  });

  it("may not use Ask OpenClaw", async () => {
    const token = await signedIn("user", ["agent-a"]);
    expect(errorMessage(await gate("openclaw.chat", { message: "hi" }, browser(token)))).toBe(
      ASK_OPENCLAW_OFF,
    );
  });
});

describe("conversations are private to each account", () => {
  it("refuses another account's conversation on a shared agent, Administrators included", async () => {
    const user = await signedIn("user", ["agent-a"]);
    const admin = await signedIn("administrator");
    expect(await gate("chat.send", send(own("agent-a", "admin1")), browser(admin))).toBeUndefined();
    const message = errorMessage(
      await gate("chat.history", { sessionKey: own("agent-a", "usertest") }, browser(admin)),
    );
    expect(message).toContain("That conversation is not one of Admin1's");
    expect(message).toContain("private to each account");
    expect(
      errorMessage(
        await gate("chat.history", { sessionKey: own("agent-a", "admin1") }, browser(user)),
      ),
    ).toContain("not one of UserTest's");
  });

  it("refuses the agent's shared main conversation, which belongs to nobody", async () => {
    const token = await signedIn("user", ["agent-a"]);
    expect(
      errorMessage(await gate("chat.send", send("agent:agent-a:main"), browser(token))),
    ).toContain("not one of UserTest's");
  });

  // T47 6k.33 retest (2026-12-08, finding L): the page stores the account's main conversation
  // as "global" with the agent (its `mainKey` is the account's segment), and a Retry asked
  // chat.history for "global". Refused as somebody else's, the message waited forever.
  it('reads chat.history of "global" with an agent as the account\'s own main conversation', async () => {
    const token = await signedIn("user", ["agent-a"]);
    const outcome = await gate(
      "chat.history",
      { sessionKey: "global", agentId: "agent-a", limit: 1000 },
      browser(token),
    );
    expect((outcome as { error?: unknown }).error).toBeUndefined();
    expect((outcome as { params?: unknown }).params).toEqual({
      sessionKey: own("agent-a"),
      agentId: "agent-a",
      limit: 1000,
    });
  });

  it('nothing else changes: "global" without an agent, on another agent, or in a send', async () => {
    const token = await signedIn("user", ["agent-a"]);
    // With no agent, "global" runs on the default agent, which this account may not use.
    expect(
      errorMessage(await gate("chat.history", { sessionKey: "global" }, browser(token))),
    ).toContain("cannot talk to agent");
    expect(
      errorMessage(
        await gate("chat.history", { sessionKey: "global", agentId: "agent-b" }, browser(token)),
      ),
    ).toContain('cannot talk to agent "agent-b"');
    expect(
      errorMessage(
        await gate("chat.send", { ...send("global"), agentId: "agent-a" }, browser(token)),
      ),
    ).toContain("cannot talk to agent");
  });

  it("refuses a turn that names no conversation, which would run in the shared one", async () => {
    const token = await signedIn("user", ["agent-a"]);
    expect(
      errorMessage(
        await gate(
          "agent",
          { agentId: "agent-a", message: "hi", idempotencyKey: "r" },
          browser(token),
        ),
      ),
    ).toContain("not one of UserTest's");
  });

  it("checks every session key a request names, a parent included", async () => {
    const token = await signedIn("user", ["agent-a"]);
    expect(
      errorMessage(
        await gate(
          "sessions.create",
          { key: `${own("agent-a")}:new`, parentSessionKey: own("agent-a", "admin1") },
          browser(token),
        ),
      ),
    ).toContain("not one of UserTest's");
  });

  it("names a new conversation under the account, on the agent asked for", async () => {
    const token = await signedIn("user", ["agent-a"]);
    const outcome = await gate("sessions.create", { agentId: "agent-a" }, browser(token));
    const key = (outcome as { params?: { key?: string } }).params?.key ?? "";
    expect(key.startsWith(`${own("agent-a")}:`)).toBe(true);
    expect(ownsSessionKey(key, "chat-usertest")).toBe(true);
    const fromParent = await gate(
      "sessions.create",
      { parentSessionKey: own("agent-a") },
      browser(token),
    );
    expect((fromParent as { params?: { key?: string } }).params?.key).toMatch(
      /^agent:agent-a:chat-usertest:/,
    );
  });

  it("does not take one account's name for the start of another's", () => {
    expect(ownsSessionKey("agent:agent-a:chat-usertest", "chat-user")).toBe(false);
    expect(ownsSessionKey("agent:agent-a:chat-user:x", "chat-user")).toBe(true);
    expect(ownsSessionKey("chat-user", "chat-user")).toBe(false);
  });

  it("keeps an account name with a colon in it from reaching into another's", async () => {
    const token = await signedIn("user", ["agent-a"], "user:test");
    const client = browser(token);
    expect(await gate("chat.send", send(own("agent-a", "user%3atest")), client)).toBeUndefined();
    expect(
      errorMessage(await gate("chat.send", send("agent:agent-a:chat-user:test"), client)),
    ).toContain("not one of user:test's");
  });
});

describe("a new chat's first message, sent with sessions.create (T47 6l.4)", () => {
  it("is refused for a locked agent, like any other message", async () => {
    await lockAgent(groupId, "agent-a");
    const token = await signedIn("user", ["agent-a"]);
    expect(
      errorMessage(
        await gate("sessions.create", { agentId: "agent-a", message: "say hello" }, browser(token)),
      ),
    ).toBe(lockedPromptRefusal("agent-a"));
  });

  it("is noted under the account, with its files under the new conversation", async () => {
    const token = await signedIn("user", ["agent-a"]);
    const outcome = await gate(
      "sessions.create",
      {
        agentId: "agent-a",
        message: "what does the file say?",
        attachments: [
          {
            fileName: "notes.txt",
            mimeType: "text/plain",
            content: Buffer.from("hello").toString("base64"),
          },
        ],
      },
      browser(token),
    );
    const key = (outcome as { params?: { key?: string } }).params?.key ?? "";
    expect(key.startsWith(`${own("agent-a")}:`)).toBe(true);
    expect(chatAccountForConversation(key)).toEqual({ name: "UserTest", role: "user" });
    expect(takeChatFirstMessageFiles(key)).toEqual([
      {
        declaredName: "notes.txt",
        mimeType: "text/plain",
        bytes: 5,
        sha256: createHash("sha256").update("hello").digest("hex"),
      },
    ]);
    // Read once.
    expect(takeChatFirstMessageFiles(key)).toBeUndefined();
  });

  it("is refused when it asks for another model", async () => {
    const token = await signedIn("user", ["agent-a"]);
    expect(
      errorMessage(
        await gate(
          "sessions.create",
          { agentId: "agent-a", message: "/model kimi-k2" },
          browser(token),
        ),
      ),
    ).toContain("The model cannot be changed from a conversation");
  });
});

describe("a locked-down agent (2026-12-02, T47 6k)", () => {
  // Found by Mohammad: a locked agent still answered on the Chat page. Only its actions were
  // refused; the governance page's own conversation refuses the message itself.
  it("refuses a message to it, with the governance page's sentence, and records the refusal", async () => {
    await lockAgent(groupId, "agent-a");
    const token = await signedIn("user", ["agent-a"]);
    for (const [method, params] of [
      ["chat.send", send(own("agent-a"), "run-locked")],
      ["sessions.send", send(own("agent-a"), "run-locked-2")],
      ["agent", { agentId: "agent-a", sessionKey: own("agent-a"), message: "hi" }],
    ] as const) {
      expect(errorMessage(await gate(method, params, browser(token)))).toBe(
        lockedPromptRefusal("agent-a"),
      );
    }
    // No turn was noted under the account, since none will run.
    expect(takeChatAccountRun("run-locked")).toBeUndefined();
    const refused = (await tailLedger(groupId, 20)).filter(
      (entry) => entry.resource === 'prompt refused: agent "agent-a" is locked down',
    );
    expect(refused).toHaveLength(3);
    expect(refused[0]).toMatchObject({ agentId: "agent-a", decision: "deny" });
  });

  it("leaves reading the conversation alone, and the account's other agents", async () => {
    await lockAgent(groupId, "agent-a");
    const token = await signedIn("administrator");
    // Reading is not refused; its only change is the secret masking Talk applies too (T47 6k).
    const reading = await gate(
      "chat.history",
      { sessionKey: own("agent-a", "admin1") },
      browser(token),
    );
    expect(reading && "error" in reading).toBeFalsy();
    const history = { messages: [{ role: "assistant", content: "hello" }] };
    expect(
      reading && "filterResult" in reading ? reading.filterResult?.(history) : history,
    ).toEqual(history);
    expect(await gate("chat.send", send(own("agent-b", "admin1")), browser(token))).toBeUndefined();
  });

  it("lets the message through again once the agent is released", async () => {
    await lockAgent(groupId, "agent-a");
    const token = await signedIn("user", ["agent-a"]);
    expect(errorMessage(await gate("chat.send", send(own("agent-a")), browser(token)))).toBe(
      lockedPromptRefusal("agent-a"),
    );
    await unlockAgent(groupId, "agent-a");
    expect(await gate("chat.send", send(own("agent-a"), "run-8"), browser(token))).toBeUndefined();
    expect(takeChatAccountRun("run-8")).toEqual({ name: "UserTest", role: "user" });
  });
});

describe("live events on the Chat page", () => {
  it("go only to the account whose conversation they are about", async () => {
    const token = await signedIn("user", ["agent-a"]);
    const client = browser(token);
    // Before any request, nobody proved: nothing.
    expect(canReceiveGovernedChatEvent(client, [own("agent-a")])).toBe(false);
    await gate("agents.list", {}, client);
    expect(canReceiveGovernedChatEvent(client, [own("agent-a")])).toBe(true);
    expect(canReceiveGovernedChatEvent(client, [own("agent-a", "admin1")])).toBe(false);
    expect(canReceiveGovernedChatEvent(client, ["agent:agent-a:main"])).toBe(false);
    expect(canReceiveGovernedChatEvent(client, ["agent:openclaw:main"])).toBe(false);
  });

  it("carry Ask OpenClaw's conversation to nobody, Root and Administrators included", async () => {
    for (const [role, account] of [
      ["administrator", "admin1"],
      ["root", "root"],
    ] as const) {
      const client = browser(await signedIn(role));
      await gate("agents.list", {}, client);
      expect(canReceiveGovernedChatEvent(client, ["agent:openclaw:main"])).toBe(false);
      expect(canReceiveGovernedChatEvent(client, [own("agent-a", account)])).toBe(true);
    }
  });

  it("are unchanged for other clients", () => {
    expect(canReceiveGovernedChatEvent({ connect: { client: { id: "cli" } } }, ["x"])).toBe(true);
  });

  it("are set up at connect from the cookie, with the account's own conversation as main", async () => {
    const token = await signedIn("user", ["agent-a"]);
    expect(await resolveGovernedChatAccount(token, cfg)).toEqual({
      segment: "chat-usertest",
      role: "user",
      sessionDefaults: {
        defaultAgentId: "agent-a",
        mainKey: "chat-usertest",
        mainSessionKey: "agent:agent-a:chat-usertest",
      },
    });
    expect(await resolveGovernedChatAccount(undefined, cfg)).toBeUndefined();
    expect(await resolveGovernedChatAccount("not-a-token", cfg)).toBeUndefined();
  });
});

describe("a Viewer", () => {
  it("talks to no agent, even one assigned to them", async () => {
    const token = await signedIn("viewer", ["agent-a"]);
    expect(
      errorMessage(
        await gate("chat.history", { sessionKey: own("agent-a", "viewer1") }, browser(token)),
      ),
    ).toContain("a Viewer cannot talk to agents");
    const list = await gate("agents.list", {}, browser(token));
    expect(filtered(list, { agents: [{ id: "agent-a" }] })).toMatchObject({ agents: [] });
  });
});

describe("an Administrator", () => {
  it("talks to every agent registered in the organisation", async () => {
    const token = await signedIn("administrator");
    expect(await gate("chat.send", send(own("agent-a", "admin1")), browser(token))).toBeUndefined();
    expect(await gate("chat.send", send(own("agent-b", "admin1")), browser(token))).toBeUndefined();
  });

  it("is refused an agent not registered in the organisation", async () => {
    const token = await signedIn("administrator");
    expect(
      errorMessage(await gate("chat.send", send(own("elsewhere", "admin1")), browser(token))),
    ).toContain('cannot talk to agent "elsewhere"');
  });

  it("is judged on a session key with no agent part as the default agent", async () => {
    const token = await signedIn("administrator");
    // The default agent here is "main", which this organisation has not registered.
    expect(
      errorMessage(await gate("chat.history", { sessionKey: "main" }, browser(token))),
    ).toContain('cannot talk to agent "main"');
  });
});

// Mohammad, 2026-12-13: Ask OpenClaw is turned off for every account. Before, Root and
// Administrators were let through.
describe("Ask OpenClaw is turned off", () => {
  it("is refused for every tier, Root and Administrators included, with no ledger entry", async () => {
    for (const role of ["root", "administrator", "user", "viewer"] as const) {
      const token = await signedIn(role, role === "user" ? ["agent-a"] : []);
      for (const method of ["openclaw.chat", "openclaw.chat.history"]) {
        expect(errorMessage(await gate(method, { message: "hi" }, browser(token)))).toBe(
          ASK_OPENCLAW_OFF,
        );
      }
    }
    // Recorded as the User and Viewer refusal was before: not at all.
    const entries = await tailLedger(groupId, 50);
    expect(entries.filter((entry) => JSON.stringify(entry).includes("openclaw.chat"))).toEqual([]);
  });

  it("is refused with nobody signed in", async () => {
    expect(errorMessage(await gate("openclaw.chat", { message: "hi" }))).toBe(SIGN_IN_FIRST);
  });

  it("leaves Root's and an Administrator's own Chat-page conversations working", async () => {
    for (const [role, account] of [
      ["root", "root"],
      ["administrator", "admin1"],
    ] as const) {
      const token = await signedIn(role);
      expect(
        await gate("chat.send", send(own("agent-a", account)), browser(token)),
      ).toBeUndefined();
      // Reading is let through; its only change is the secret masking (filterResult).
      expect(
        errorMessage(
          await gate("chat.history", { sessionKey: own("agent-b", account) }, browser(token)),
        ),
      ).toBeUndefined();
      const list = await gate("agents.list", {}, browser(token));
      expect(filtered(list, { agents: [{ id: "agent-a" }, { id: "agent-b" }] })).toMatchObject({
        agents: [{ id: "agent-a" }, { id: "agent-b" }],
      });
    }
  });

  it("is not offered to a browser, and still offered to other clients", () => {
    const methods = [
      "chat.send",
      "openclaw.chat",
      "openclaw.chat.history",
      "openclaw.setup.detect",
    ];
    expect(advertisedGatewayMethods({ id: "openclaw-control-ui" }, methods)).toEqual([
      "chat.send",
      "openclaw.setup.detect",
    ]);
    expect(advertisedGatewayMethods({ id: "cli" }, methods)).toEqual(methods);
  });
});

describe("the Gateway dispatcher applies the gate", () => {
  function responseError(responses: unknown[][]): string | undefined {
    return (responses[0]?.[2] as { message?: string } | undefined)?.message;
  }

  async function dispatch(
    token: string | undefined,
    params: unknown,
    rows?: unknown,
    method = "sessions.zzTest",
  ) {
    const { createGatewayMethodRegistry, createPluginGatewayMethodDescriptor } =
      await import("./methods/registry.js");
    const { handleGatewayRequest } = await import("./server-methods.js");
    const reached: unknown[] = [];
    const handler: GatewayRequestHandler = ({ params: received, respond }) => {
      reached.push(received);
      respond(true, rows ?? { ok: true });
    };
    const methodRegistry = createGatewayMethodRegistry([
      createPluginGatewayMethodDescriptor({
        pluginId: "zz-test",
        name: method,
        handler,
        scope: "operator.write",
      }),
    ]);
    const responses: unknown[][] = [];
    await handleGatewayRequest({
      req: { type: "req", id: "req-1", method, params },
      respond: (...args: unknown[]) => {
        responses.push(args);
      },
      client: {
        connId: "conn-1",
        connect: {
          role: "operator",
          scopes: ["operator.write"],
          client: { id: "openclaw-control-ui", version: "1", platform: "test", mode: "webchat" },
          minProtocol: 1,
          maxProtocol: 1,
        },
        ...(token ? { governanceSessionToken: token } : {}),
      } as unknown as Parameters<typeof handleGatewayRequest>[0]["client"],
      isWebchatConnect: () => false,
      context: {
        logGateway: { warn: () => {} },
        getRuntimeConfig: () => cfg,
      } as unknown as Parameters<typeof handleGatewayRequest>[0]["context"],
      methodRegistry,
    });
    return { reached, responses };
  }

  it("refuses before the handler runs, and lets an allowed request through", async () => {
    const token = await signedIn("user", ["agent-a"]);
    const refused = await dispatch(token, { key: own("agent-b") });
    expect(refused.reached).toEqual([]);
    expect(refused.responses[0]?.[0]).toBe(false);
    expect(responseError(refused.responses)).toContain('cannot talk to agent "agent-b"');

    const notTheirs = await dispatch(token, { key: own("agent-a", "admin1") });
    expect(notTheirs.reached).toEqual([]);
    expect(responseError(notTheirs.responses)).toContain("not one of UserTest's");

    const allowed = await dispatch(token, { key: own("agent-a") });
    expect(allowed.reached).toHaveLength(1);
    expect(allowed.responses[0]?.[0]).toBe(true);
  });

  it("filters a list the handler returns", async () => {
    const token = await signedIn("user", ["agent-a"]);
    const { responses } = await dispatch(
      token,
      {},
      {
        sessions: [
          { key: own("agent-a") },
          { key: own("agent-a", "admin1") },
          { key: own("agent-b") },
        ],
      },
    );
    expect(responses[0]?.[1]).toEqual({ sessions: [{ key: own("agent-a") }] });
  });

  it("hands the handler a new conversation named under the account", async () => {
    const token = await signedIn("user", ["agent-a"]);
    const { reached } = await dispatch(token, { agentId: "agent-a" }, undefined, "sessions.create");
    expect(reached).toHaveLength(1);
    expect((reached[0] as { key?: string }).key).toMatch(/^agent:agent-a:chat-usertest:/);
  });

  it("tells a browser with no governance sign-in to sign in first", async () => {
    const { reached, responses } = await dispatch(undefined, { key: own("agent-a") });
    expect(reached).toEqual([]);
    expect(responseError(responses)).toBe(SIGN_IN_FIRST);
  });
});

// T47 6k (Mohammad, 2026-12-03): UserTest ran the owner-only `/loop help` from the Chat page,
// because the browser's Gateway connection carries `operator.admin` and a chat turn counted that
// as the machine's owner. The governance page's Talk never runs a prompt as the owner.
describe("a Chat turn under a governance account is never the owner's", () => {
  const withScopes = (client: GovernedChatClient, scopes: string[]) =>
    Object.assign(client, { connect: { ...client.connect, scopes } }) as GovernedChatClient & {
      connect: { scopes: string[] };
    };

  for (const role of ["user", "root"] as const) {
    it(`drops the owner and admin standing for ${role}`, async () => {
      const token = await signedIn(role, ["agent-a"]);
      const client = withScopes(browser(token), ["operator.admin", "operator.write"]);
      const account = NAMES[role]!.toLowerCase();
      const outcome = await governChatRequest({
        method: "chat.send",
        params: send(own("agent-a", account)),
        client,
        getConfig: () => cfg,
      });
      expect(outcome && "error" in outcome).toBeFalsy();
      expect(isGovernedChatTurn(client)).toBe(true);
      expect(hasGatewayAdminScope(client as never)).toBe(false);
      expect(clientHasAdminScope(client as never)).toBe(false);
      expect(resolveAllowModelOverrideFromClient(client as never)).toBe(false);
      expect(chatTurnScopes(client)).toEqual(["operator.write"]);
    });
  }

  it("leaves every other connection as it was", () => {
    const cli = {
      connect: { client: { id: "cli" }, scopes: ["operator.admin", "operator.write"] },
    } as GovernedChatClient & { connect: { scopes: string[] } };
    expect(isGovernedChatTurn(cli)).toBe(false);
    expect(hasGatewayAdminScope(cli as never)).toBe(true);
    expect(clientHasAdminScope(cli as never)).toBe(true);
    expect(chatTurnScopes(cli)).toEqual(["operator.admin", "operator.write"]);
    // A Chat connection nobody has signed in on is refused before any turn; its scopes are untouched.
    const unsigned = withScopes(browser(), ["operator.admin"]);
    expect(isGovernedChatTurn(unsigned)).toBe(false);
    expect(chatTurnScopes(unsigned)).toEqual(["operator.admin"]);
  });
});

// Talk runs every prompt on the agent's configured model; so does the Chat page (T47 6k,
// 2026-12-03): the picker and a typed `/model` are refused, nothing else is.
describe("the model is the agent's own", () => {
  const judge = async (method: string, params: Record<string, unknown>, config = cfg) =>
    governChatRequest({
      method,
      params,
      client: browser(await signedIn("root")),
      getConfig: () => config,
    });
  const refusedWith = (outcome: Awaited<ReturnType<typeof judge>>) =>
    outcome && "error" in outcome ? outcome.error.message : undefined;
  const mine = own("agent-a", "root");

  it("refuses the picker's change and a typed /model with a name", async () => {
    expect(
      refusedWith(await judge("sessions.patch", { key: mine, model: "moonshot/kimi-k2" })),
    ).toBe(MODEL_IS_THE_AGENTS);
    expect(
      refusedWith(await judge("chat.send", { ...send(mine), message: "/model kimi-k2" })),
    ).toBe(MODEL_IS_THE_AGENTS);
    expect(
      refusedWith(
        await judge("chat.send", { ...send(mine), message: "hi\n/model openai/gpt-5 now" }),
      ),
    ).toBe(MODEL_IS_THE_AGENTS);
  });

  it("refuses a configured model shortcut", async () => {
    const withAlias = {
      agents: { defaults: { models: { "moonshot/kimi-k2": { alias: "kimi" } } } },
    } as unknown as OpenClawConfig;
    expect(
      refusedWith(await judge("chat.send", { ...send(mine), message: "/kimi hello" }, withAlias)),
    ).toBe(MODEL_IS_THE_AGENTS);
  });

  it("lets everything else through", async () => {
    for (const [method, params] of [
      ["sessions.patch", { key: mine, label: "Notes" }],
      ["sessions.patch", { key: mine, model: null }],
      ["chat.send", { ...send(mine), message: "/model" }],
      ["chat.send", { ...send(mine), message: "what model are you? see /docs/model" }],
      ["chat.send", { ...send(mine), message: "hello" }],
    ] as const) {
      expect(refusedWith(await judge(method, params)), `${method} ${JSON.stringify(params)}`).toBe(
        undefined,
      );
    }
  });
});

// Talk records the files a prompt carried and who cancelled it; so does the Chat page (T47 6k).
describe("files and Stop on the Chat page", () => {
  const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

  it("notes each file's name, type, size and fingerprint with the message, never its content", async () => {
    const client = browser(await signedIn("user", ["agent-a"]));
    await governChatRequest({
      method: "chat.send",
      params: {
        ...send(own("agent-a"), "msg-files"),
        attachments: [
          {
            fileName: "notes.txt",
            mimeType: "text/plain",
            content: Buffer.from("hello").toString("base64"),
          },
          // A real PNG signature: since T47-OWASP 5.1 (2026-12-13) the gate judges a file's bytes,
          // and three arbitrary bytes are refused as unrecognised binary.
          { content: `data:image/png;base64,${PNG_BYTES.toString("base64")}` },
        ],
      },
      client,
      getConfig: () => cfg,
    });
    const note = takeChatRunNote("msg-files");
    expect(note?.account.name).toBe("UserTest");
    expect(note?.attachments).toEqual([
      {
        declaredName: "notes.txt",
        mimeType: "text/plain",
        bytes: 5,
        sha256: createHash("sha256").update("hello").digest("hex"),
      },
      {
        declaredName: "unnamed",
        mimeType: "image/png",
        bytes: PNG_BYTES.length,
        sha256: createHash("sha256").update(PNG_BYTES).digest("hex"),
      },
    ]);
    expect(attachmentFacts({ message: "no files" })).toEqual([]);
  });

  it("notes who pressed Stop in their own conversation", async () => {
    const client = browser(await signedIn("user", ["agent-a"]));
    await governChatRequest({
      method: "chat.abort",
      params: { sessionKey: own("agent-a"), runId: "run-1" },
      client,
      getConfig: () => cfg,
    });
    expect(takeChatCancel(own("agent-a"))).toEqual({ name: "UserTest", role: "user" });
    expect(takeChatCancel(own("agent-a"))).toBeUndefined();
  });
});

// Talk's limits apply to the Chat page (T47 6k, 2026-12-03): two answers running per account, six
// in all, and five minutes per answer.
describe("Talk's limits on the Chat page", () => {
  const running = (...sessionKeys: string[]) =>
    registerActiveSessionsSupplier(() =>
      sessionKeys.map((sessionKey, index) => ({
        runId: `live-${index}`,
        agentId: "agent-a",
        sessionKey,
        startedAtMs: 0,
      })),
    );
  afterEach(() => clearActiveSessionsSupplier());

  it("refuses a third answer for one account, and records the refusal", async () => {
    running(`${own("agent-a")}:one`, `${own("agent-a")}:two`);
    const client = browser(await signedIn("user", ["agent-a"]));
    const third = await governChatRequest({
      method: "chat.send",
      params: send(`${own("agent-a")}:three`, "msg-third"),
      client,
      getConfig: () => cfg,
    });
    expect(third && "error" in third ? third.error.message : undefined).toBe(
      "You already have 2 prompts running. Wait for one to finish, or cancel it.",
    );
    const refused = (await tailLedger(groupId, 20)).find((entry) => entry.ruleId === "msg-third");
    expect(refused?.resource).toBe("prompt refused: account prompt limit reached");
    expect(refused?.decision).toBe("deny");
    // A message to a conversation already answering waits behind it: no new slot, not refused.
    const queued = await governChatRequest({
      method: "chat.send",
      params: send(`${own("agent-a")}:one`, "msg-queued"),
      client,
      getConfig: () => cfg,
    });
    expect(queued && "error" in queued).toBeFalsy();
  });

  it("refuses a seventh answer across accounts", async () => {
    running(...["a", "b", "c", "d", "e", "f"].map((n) => `agent:agent-a:chat-someone${n}`));
    const outcome = await governChatRequest({
      method: "chat.send",
      params: send(own("agent-a")),
      client: browser(await signedIn("user", ["agent-a"])),
      getConfig: () => cfg,
    });
    expect(outcome && "error" in outcome ? outcome.error.message : undefined).toBe(
      "This installation is already running 6 prompts. Try again shortly.",
    );
  });

  it("does not count other conversations' runs", async () => {
    running("agent:agent-a:main", "agent:agent-a:cron:x", "agent:agent-b:main");
    const outcome = await governChatRequest({
      method: "chat.send",
      params: send(own("agent-a")),
      client: browser(await signedIn("user", ["agent-a"])),
      getConfig: () => cfg,
    });
    expect(outcome && "error" in outcome).toBeFalsy();
  });

  it("refuses a third answer started as a new chat with +, whose first message rides on sessions.create", async () => {
    // T47 6l.4, 2026-12-03: three chats started with + all answered at once. The Gateway runs
    // the first message of sessions.create through the chat.send handler directly, past the gate.
    running(`${own("agent-a")}:one`, `${own("agent-a")}:two`);
    const client = browser(await signedIn("user", ["agent-a"]));
    const third = await gate(
      "sessions.create",
      { agentId: "agent-a", message: "write a long story, 3000 words. take your time" },
      client,
    );
    expect(errorMessage(third)).toBe(
      "You already have 2 prompts running. Wait for one to finish, or cancel it.",
    );
    const refused = (await tailLedger(groupId, 20)).filter(
      (entry) => entry.resource === "prompt refused: account prompt limit reached",
    );
    expect(refused).toHaveLength(1);
    // A new chat with no first message starts no answer, so the limit does not apply to it.
    const empty = await gate("sessions.create", { agentId: "agent-a" }, client);
    expect(empty && "error" in empty).toBeFalsy();
  });

  it("ends a governed answer after five minutes at most", async () => {
    const client = browser(await signedIn("user", ["agent-a"]));
    await governChatRequest({
      method: "chat.send",
      params: send(own("agent-a")),
      client,
      getConfig: () => cfg,
    });
    expect(governedChatTurnTimeoutMs(client, 48 * 3_600_000)).toBe(300_000);
    expect(governedChatTurnTimeoutMs(client, 60_000)).toBe(60_000);
    const cli = { connect: { client: { id: "cli" } } } as GovernedChatClient;
    expect(governedChatTurnTimeoutMs(cli, 48 * 3_600_000)).toBe(48 * 3_600_000);
  });

  it("stops a governed answer when its time is up, and only a governed one (T47 6l.9)", async () => {
    const client = browser(await signedIn("user", ["agent-a"]));
    await governChatRequest({
      method: "chat.send",
      params: send(own("agent-a")),
      client,
      getConfig: () => cfg,
    });
    vi.useFakeTimers();
    try {
      const stop = vi.fn();
      armGovernedChatTurnLimit(client, 300_000, stop);
      vi.advanceTimersByTime(299_999);
      expect(stop).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(stop).toHaveBeenCalledTimes(1);

      const disarmed = vi.fn();
      armGovernedChatTurnLimit(client, 300_000, disarmed)();
      const cliStop = vi.fn();
      const cli = { connect: { client: { id: "cli" } } } as GovernedChatClient;
      armGovernedChatTurnLimit(cli, 300_000, cliStop);
      vi.advanceTimersByTime(600_000);
      expect(disarmed).not.toHaveBeenCalled();
      expect(cliStop).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes a stopped governed turn so the next message does not carry it back (T47 6l.23)", async () => {
    const client = browser(await signedIn("user", ["agent-a"]));
    await governChatRequest({
      method: "chat.send",
      params: send(own("agent-a")),
      client,
      getConfig: () => cfg,
    });
    const turn = { agentId: "agent-a", sessionKey: own("agent-a"), runId: "run-1" };
    let buffer = "Here is a new tale";
    const watch = (who: GovernedChatClient, controller: AbortController, reason?: string) => {
      const close = vi.fn(async () => true);
      const settle = watchGovernedChatStop({
        client: who,
        signal: controller.signal,
        readReplySoFar: () => buffer,
        stopReason: () => reason,
        close,
      });
      return { close, settle };
    };

    // Stopped (kill switch, time limit, Stop): closed with what had streamed at the stop,
    // although the abort clears the buffer before the turn settles.
    const stopped = new AbortController();
    const killed = watch(client, stopped, "governance-kill-switch");
    stopped.abort();
    buffer = "";
    await killed.settle(turn);
    expect(killed.close).toHaveBeenCalledWith({ ...turn, replySoFar: "Here is a new tale" });

    // Nothing else changes: a finished turn, a restart (recovery resumes it) and a
    // non-governance client are left as they were.
    const finished = watch(client, new AbortController());
    await finished.settle(turn);
    const restarting = new AbortController();
    const restart = watch(client, restarting, "restart");
    restarting.abort();
    await restart.settle(turn);
    const cliStopped = new AbortController();
    const cli = watch({ connect: { client: { id: "cli" } } } as GovernedChatClient, cliStopped);
    cliStopped.abort();
    await cli.settle(turn);
    expect(finished.close).not.toHaveBeenCalled();
    expect(restart.close).not.toHaveBeenCalled();
    expect(cli.close).not.toHaveBeenCalled();
  });

  it("closes the stopped turn where the Chat page's turn settles (T47 6l.23)", async () => {
    // The kill switch, the time limit and the sweep all stop a turn through its abort
    // signal; the one place every stop passes is the end of chat.send's dispatch.
    const source = (file: string) =>
      readFile(new URL(`./server-methods/${file}`, import.meta.url), "utf8");
    const admission = await source("chat-send-admission.ts");
    expect(admission).toMatch(
      /watchGovernedChatTurn\(\{[^}]*signal: activeRunAbort\.controller\.signal/,
    );
    expect(admission).toMatch(/cleanupAdmittedRun[^{]*\{\s*governedTurn\.disarm\(\);/);
    expect(admission).toMatch(/settleGovernedTurn: governedTurn\.settle,/);
    expect(await source("chat-send-handler.ts")).toMatch(
      /\.then\(dispatchErrorLifecycle\.settleGovernedTurn, dispatchErrorLifecycle\.handleError\)\s*\.finally\(dispatchErrorLifecycle\.finalize\)/,
    );
  });
});
