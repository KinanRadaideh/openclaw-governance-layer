// OpenClaw's Chat page answers to the governance account signed in (2026-12-01, Mohammad's
// rule): nobody signed in, no agent and "sign in first"; a Viewer, none; a User, their own;
// an Administrator or Root, every agent in the organisation. Ask OpenClaw is Root and
// Administrators only. Conversations are private to each account, Administrators included.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { tailLedger } from "../governance/audit-ledger.js";
import {
  chatAccountForConversation,
  resetChatAccountRuns,
  takeChatAccountRun,
} from "../governance/chat-account-runs.js";
import { lockedPromptRefusal } from "../governance/lockdown-wording.js";
import { lockAgent, unlockAgent } from "../governance/policy-store.js";
import type { GovernanceRole } from "../governance/roles.js";
import { issueSession, revokeSession } from "../governance/session-tokens.js";
import { seedGroupWithAgents } from "../governance/test-group.js";
import {
  canReceiveGovernedChatEvent,
  type GovernedChatClient,
  governChatRequest,
  ownsSessionKey,
  resolveGovernedChatAccount,
  SIGN_IN_FIRST,
} from "./governance-chat-gate.js";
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

  it("may not use Ask OpenClaw", async () => {
    const token = await signedIn("user", ["agent-a"]);
    expect(errorMessage(await gate("openclaw.chat", { message: "hi" }, browser(token)))).toContain(
      "Ask OpenClaw is for Root and Administrators",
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
    expect(
      await gate("chat.history", { sessionKey: own("agent-a", "admin1") }, browser(token)),
    ).toBeUndefined();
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

  it("carry Ask OpenClaw's conversation to Root and Administrators", async () => {
    const client = browser(await signedIn("administrator"));
    await gate("agents.list", {}, client);
    expect(canReceiveGovernedChatEvent(client, ["agent:openclaw:main"])).toBe(true);
    expect(canReceiveGovernedChatEvent(client, [own("agent-a", "usertest")])).toBe(false);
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
  it("talks to every agent registered in the organisation, and uses Ask OpenClaw", async () => {
    const token = await signedIn("administrator");
    expect(await gate("chat.send", send(own("agent-a", "admin1")), browser(token))).toBeUndefined();
    expect(await gate("chat.send", send(own("agent-b", "admin1")), browser(token))).toBeUndefined();
    expect(await gate("openclaw.chat", { message: "hi" }, browser(token))).toBeUndefined();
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
