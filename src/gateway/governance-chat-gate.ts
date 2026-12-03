// OpenClaw's own Chat page answers to the governance account that is signed in (2026-12-01).
//
// Decided with Mohammad: every conversation with an agent goes through a governance account,
// and OpenClaw's Chat page is where people talk to agents. So the agents that page offers, and
// the ones it may reach, follow the same rule as the governance dashboard:
//
//   - nobody signed in to governance: no agent, and the page says to sign in first;
//   - a Viewer: no agent;
//   - a User: the agents assigned to them;
//   - an Administrator or Root: every agent registered in their organisation.
//
// Ask OpenClaw (the setup assistant) is for Root and Administrators only.
//
// **Conversations are private to the account** (same day, Mohammad). Two accounts allowed the
// same agent must not read each other's chats, Root and Administrators included, which is the
// governance dashboard's own rule (`governanceSessionKey`: one conversation per account). On
// the Chat page an account's conversations are the session keys under its own segment,
// `agent:<agent>:chat-<account>` and `agent:<agent>:chat-<account>:<more>`. The page is told
// that segment as its main key, so it opens the account's own conversation; a new
// conversation is created under it; every other session key is refused, left out of lists,
// and its live events are not sent to this connection. Oversight is unchanged and lives where
// it did: the ledger records every prompt under the account's name.
//
// **What this is and is not.** The browser holds the Gateway token as well as the governance
// cookie, and the token opens the whole Control UI (configuration, terminal, scheduled jobs).
// This check governs talking to agents from the browser: listing them, sending, reading a
// conversation, and changing or ending its sessions. It is not a boundary against someone who
// holds the Gateway token and writes their own client; the governance gate on every tool call
// stays the enforcement that does not depend on which door a prompt came through. The command
// line, chat channels and scheduled jobs are unchanged (Mohammad's choice C, 2026-12-01).
import { randomUUID } from "node:crypto";
import {
  GATEWAY_CLIENT_IDS,
  normalizeGatewayClientId,
} from "../../packages/gateway-protocol/src/client-info.js";
import type { ErrorShape } from "../../packages/gateway-protocol/src/index.js";
import { ErrorCodes, errorShape } from "../../packages/gateway-protocol/src/index.js";
import { resolveDefaultAgentId } from "../agents/agent-scope-config.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { encodeAccountSegment } from "../governance/account-name.js";
import { ADMIN_ACTIONS, recordAdminAction } from "../governance/admin-audit.js";
import { resolveAgentGroup } from "../governance/agent-group.js";
import { listAgents } from "../governance/agent-registry.js";
import { noteChatAccountRun } from "../governance/chat-account-runs.js";
import { lockedPromptLedgerTarget, lockedPromptRefusal } from "../governance/lockdown-wording.js";
import { isUnconfiguredTestRun } from "../governance/paths.js";
import { canManageAgent } from "../governance/permissions.js";
import { loadPolicy } from "../governance/policy-store.js";
import { type GovernanceRole, roleAtLeast } from "../governance/roles.js";
import { type GovernanceSession, verifySession } from "../governance/session-tokens.js";
import { normalizeAgentId } from "../routing/session-key.js";
import { parseAgentSessionKey } from "../sessions/session-key-utils.js";
import { SYSTEM_AGENT_ID } from "../system-agent/agent-id.js";

/** The browser clients this applies to: the Control UI and its chat views. */
const GOVERNED_CLIENT_IDS = new Set<string>([
  GATEWAY_CLIENT_IDS.CONTROL_UI,
  GATEWAY_CLIENT_IDS.BROWSER_COPILOT,
  GATEWAY_CLIENT_IDS.WEBCHAT_UI,
  GATEWAY_CLIENT_IDS.WEBCHAT,
]);

/** Ask OpenClaw's conversation. Its setup steps are operator configuration and are not gated. */
const SYSTEM_AGENT_METHODS = new Set(["openclaw.chat", "openclaw.chat.history"]);

/** Methods that talk to an agent, read a conversation, or act on an agent's sessions. */
const AGENT_METHOD_PREFIXES = ["chat.", "sessions.", "session.", "talk."];
const AGENT_METHODS = new Set(["agent", "agent.wait", "agents.list"]);
/** Methods whose message starts an agent turn. */
const TURN_METHODS = new Set(["chat.send", "sessions.send", "agent"]);

export const SIGN_IN_FIRST =
  "Sign in to Governance first. Open Settings, then Governance, and sign in with your account: the agents you can talk to here depend on it.";

/** The account a Chat connection last proved, kept on the connection for its live events. */
export type GovernedChatAccount = { segment: string; role: GovernanceRole };

/** What the gate reads from, and notes on, a Gateway connection. */
export type GovernedChatClient = {
  connect: { client?: { id?: string | null } | null };
  governanceSessionToken?: string;
  governanceChatAccount?: GovernedChatAccount;
};

export function isGovernedChatClient(client: { id?: string | null } | undefined | null): boolean {
  const id = normalizeGatewayClientId(client?.id ?? undefined);
  return id !== undefined && GOVERNED_CLIENT_IDS.has(id);
}

function isAgentMethod(method: string): boolean {
  return (
    AGENT_METHODS.has(method) || AGENT_METHOD_PREFIXES.some((prefix) => method.startsWith(prefix))
  );
}

/** The session-key segment under which this account's Chat conversations live. */
export function chatConversationSegment(username: string): string {
  return `chat-${encodeAccountSegment(username)}`;
}

/** True when `key` is one of the conversations under `segment`, on any agent. */
export function ownsSessionKey(key: string, segment: string): boolean {
  const rest = parseAgentSessionKey(key)?.rest;
  return rest !== undefined && (rest === segment || rest.startsWith(`${segment}:`));
}

/** The agent a session key belongs to; a key with no agent part runs on the default agent. */
function agentOfSessionKey(key: string, cfg: OpenClawConfig): string {
  return normalizeAgentId(parseAgentSessionKey(key)?.agentId ?? resolveDefaultAgentId(cfg));
}

/**
 * Every session key a request or a row names: `sessionKey`, `key`, any `…SessionKey` field
 * (a parent, a target), and `sessionKeys`.
 */
export function sessionKeysNamedBy(params: unknown): string[] {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return [];
  }
  const named: string[] = [];
  for (const [field, value] of Object.entries(params as Record<string, unknown>)) {
    if (field === "sessionKeys" && Array.isArray(value)) {
      named.push(...value.filter((key): key is string => typeof key === "string"));
    } else if (field === "key" || field === "sessionKey" || field.endsWith("SessionKey")) {
      if (typeof value === "string") {
        named.push(value);
      }
    }
  }
  return named.map((key) => key.trim()).filter(Boolean);
}

/** Every agent a request names, through an agent id or a session key. */
export function agentsNamedBy(params: unknown, cfg: OpenClawConfig): string[] {
  if (!params || typeof params !== "object") {
    return [];
  }
  const record = params as Record<string, unknown>;
  const named = new Set<string>();
  if (typeof record.agentId === "string" && record.agentId.trim()) {
    named.add(normalizeAgentId(record.agentId));
  }
  for (const key of sessionKeysNamedBy(params)) {
    named.add(agentOfSessionKey(key, cfg));
  }
  return [...named];
}

/** The agents this account may talk to, by the dashboard's own rule. */
export async function agentsAllowedFor(session: GovernanceSession): Promise<Set<string>> {
  if (!roleAtLeast(session.role, "user")) {
    return new Set();
  }
  const actor = {
    username: session.username,
    role: session.role,
    assignedAgents: session.assignedAgents,
  };
  const registered = (await listAgents(session.groupId)).map((agent) => normalizeAgentId(agent.id));
  return new Set(registered.filter((agentId) => canManageAgent(actor, agentId)));
}

/**
 * The Chat page's defaults for this account: its own conversation as the main one, on the
 * configured default agent when the account may use it, otherwise its first agent.
 */
export function chatSessionDefaultsFor(
  username: string,
  allowed: ReadonlySet<string>,
  cfg: OpenClawConfig,
): { defaultAgentId: string; mainKey: string; mainSessionKey: string } {
  const configured = normalizeAgentId(resolveDefaultAgentId(cfg));
  const defaultAgentId = allowed.has(configured)
    ? configured
    : ([...allowed].toSorted()[0] ?? configured);
  const mainKey = chatConversationSegment(username);
  return { defaultAgentId, mainKey, mainSessionKey: `agent:${defaultAgentId}:${mainKey}` };
}

/**
 * The account behind a connection's governance cookie, for the hello reply: its segment and
 * the Chat page's defaults. `undefined` when nobody is signed in (or this is a test process).
 */
export async function resolveGovernedChatAccount(
  token: string | undefined,
  cfg: OpenClawConfig,
): Promise<
  | (GovernedChatAccount & {
      sessionDefaults: ReturnType<typeof chatSessionDefaultsFor>;
    })
  | undefined
> {
  if (!token || isUnconfiguredTestRun()) {
    return undefined;
  }
  const session = await verifySession(token);
  if (!session) {
    return undefined;
  }
  const allowed = await agentsAllowedFor(session);
  return {
    segment: chatConversationSegment(session.username),
    role: session.role,
    sessionDefaults: chatSessionDefaultsFor(session.username, allowed, cfg),
  };
}

/**
 * Whether a live event about `sessionKeys` may go to this connection. A Chat connection gets
 * events only for its account's own conversations (and, for Root and Administrators, Ask
 * OpenClaw's); a Chat connection with nobody signed in gets none. Other clients are unchanged.
 */
export function canReceiveGovernedChatEvent(
  client: GovernedChatClient,
  sessionKeys: readonly string[],
): boolean {
  if (!isGovernedChatClient(client.connect.client) || isUnconfiguredTestRun()) {
    return true;
  }
  const account = client.governanceChatAccount;
  if (!account) {
    return false;
  }
  return sessionKeys.every(
    (key) =>
      ownsSessionKey(key, account.segment) ||
      (roleAtLeast(account.role, "administrator") &&
        parseAgentSessionKey(key)?.agentId === SYSTEM_AGENT_ID),
  );
}

/** A turn's run id: the request's idempotency key, on the methods that start a turn. */
function idempotencyKeyOf(params: unknown): string | undefined {
  const key =
    params && typeof params === "object"
      ? (params as { idempotencyKey?: unknown }).idempotencyKey
      : undefined;
  return typeof key === "string" && key ? key : undefined;
}

function refusal(message: string): ErrorShape {
  return errorShape(ErrorCodes.FORBIDDEN, message);
}

function notYours(session: GovernanceSession, agentId: string): string {
  return roleAtLeast(session.role, "user")
    ? `${session.username} (${session.role}) cannot talk to agent "${agentId}". Pick one of your agents, or ask an Administrator to assign it to you.`
    : `${session.username} is a Viewer, and a Viewer cannot talk to agents. A Viewer reads the audit trail on the Governance page.`;
}

function notYourConversation(session: GovernanceSession): string {
  return `That conversation is not one of ${session.username}'s. Chats here are private to each account: open your own conversation with the agent, or start a new one.`;
}

/**
 * Drops the rows of a list result that the account may not see: a row on an agent it may not
 * talk to, or a conversation that is not its own.
 *
 * Looks one level into the result, at arrays of objects. A row that names no agent and no
 * session is kept: it is not a conversation. `idField` names a row's own agent id (the agent
 * list), whose rows are agents rather than conversations.
 */
export function filterAgentRows(
  result: unknown,
  allowed: ReadonlySet<string>,
  cfg: OpenClawConfig,
  segment: string,
  idField?: string,
): unknown {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return result;
  }
  const out: Record<string, unknown> = { ...(result as Record<string, unknown>) };
  for (const [field, value] of Object.entries(out)) {
    if (!Array.isArray(value)) {
      continue;
    }
    out[field] = value.filter((row) => {
      if (!row || typeof row !== "object") {
        return true;
      }
      const record = row as Record<string, unknown>;
      const own = idField && typeof record[idField] === "string" ? [record[idField]] : [];
      const agents = [
        ...own.map((id) => normalizeAgentId(id as string)),
        ...agentsNamedBy(record, cfg),
      ];
      const keys = idField ? [] : sessionKeysNamedBy(record);
      return (
        agents.every((agentId) => allowed.has(agentId)) &&
        keys.every((key) => ownsSessionKey(key, segment))
      );
    });
  }
  return out;
}

export type ChatGateOutcome =
  | undefined
  | { error: ErrorShape }
  | {
      /** Applied to a successful result before it is sent. */
      filterResult?: (result: unknown) => unknown;
      /** The parameters the handler receives instead of the request's own. */
      params?: Record<string, unknown>;
    };

/**
 * Judges one request from OpenClaw's Chat page against the governance account signed in now.
 * `undefined` lets it through unchanged; otherwise through with new parameters, a filtered
 * result, or both.
 */
export async function governChatRequest(input: {
  method: string;
  params: unknown;
  client: GovernedChatClient | null | undefined;
  /** Read only when a Chat request is judged, so every other request costs nothing. */
  getConfig: () => OpenClawConfig;
}): Promise<ChatGateOutcome> {
  const { method, client } = input;
  let params = input.params;
  if (!client || !isGovernedChatClient(client.connect.client)) {
    return undefined;
  }
  // A process that never asked to be governed (a test with no governance directory) is not
  // an installation; production always is. The same exemption the tool gate makes.
  if (isUnconfiguredTestRun()) {
    return undefined;
  }
  const systemAgent = SYSTEM_AGENT_METHODS.has(method);
  if (!systemAgent && !isAgentMethod(method)) {
    return undefined;
  }
  const session = client.governanceSessionToken
    ? await verifySession(client.governanceSessionToken)
    : undefined;
  if (!session) {
    client.governanceChatAccount = undefined;
    return { error: refusal(SIGN_IN_FIRST) };
  }
  const segment = chatConversationSegment(session.username);
  // Kept current for the connection's live events: a sign-out or an account change shows here
  // on the next request.
  client.governanceChatAccount = { segment, role: session.role };
  if (systemAgent) {
    return roleAtLeast(session.role, "administrator")
      ? undefined
      : {
          error: refusal(
            `Ask OpenClaw is for Root and Administrators. You are signed in to Governance as ${session.username} (${session.role}).`,
          ),
        };
  }
  const cfg = input.getConfig();
  const allowed = await agentsAllowedFor(session);
  const defaults = chatSessionDefaultsFor(session.username, allowed, cfg);
  const ownAgentsList = (result: unknown) => {
    const filtered = filterAgentRows(result, allowed, cfg, segment, "id");
    return filtered && typeof filtered === "object" && !Array.isArray(filtered)
      ? { ...filtered, defaultId: defaults.defaultAgentId, mainKey: defaults.mainKey }
      : filtered;
  };
  if (method === "agents.list") {
    return { filterResult: ownAgentsList };
  }
  // A new conversation with no name of its own is created under the account's segment, so it
  // is the account's from the start. Named on the agent the request asks for, else its parent's,
  // else the account's default.
  let rewritten = false;
  if (method === "sessions.create" && params && typeof params === "object") {
    const record = params as Record<string, unknown>;
    const requestedKey = typeof record.key === "string" ? record.key.trim() : "";
    if (!requestedKey && record.catalogId === undefined) {
      const parentKey =
        typeof record.parentSessionKey === "string" ? record.parentSessionKey.trim() : "";
      const agentId =
        typeof record.agentId === "string" && record.agentId.trim()
          ? normalizeAgentId(record.agentId)
          : parentKey
            ? agentOfSessionKey(parentKey, cfg)
            : chatSessionDefaultsFor(session.username, allowed, cfg).defaultAgentId;
      params = { ...record, key: `agent:${agentId}:${segment}:${randomUUID()}` };
      rewritten = true;
    }
  }
  const named = agentsNamedBy(params, cfg);
  for (const agentId of named) {
    if (!allowed.has(agentId)) {
      return { error: refusal(notYours(session, agentId)) };
    }
  }
  const keys = sessionKeysNamedBy(params);
  if (keys.some((key) => !ownsSessionKey(key, segment))) {
    return { error: refusal(notYourConversation(session)) };
  }
  if (TURN_METHODS.has(method) && keys.length === 0) {
    // With no conversation named, the host would run the turn in the agent's shared main
    // conversation, which belongs to nobody here.
    return { error: refusal(notYourConversation(session)) };
  }
  // A message to a locked agent is refused before the model is reached, as the governance
  // page's own conversation refuses it (2026-12-02, T47 6k, found by Mohammad: a locked agent
  // still talked here, and only its actions were refused). Same sentence, same ledger entry.
  // The lock is read from the agent's own group, as the tool gate reads it (`resolveAgentGroup`).
  if (TURN_METHODS.has(method)) {
    for (const agentId of named) {
      const agentGroup = await resolveAgentGroup(agentId);
      if (!agentGroup || !(await loadPolicy(agentGroup)).lockedAgents.includes(agentId)) {
        continue;
      }
      await recordAdminAction(agentGroup, {
        actor: { name: session.username, role: session.role },
        action: ADMIN_ACTIONS.agentPrompt,
        agentId,
        subjectId: idempotencyKeyOf(params) ?? `chat-${randomUUID()}`,
        outcome: "deny",
        target: lockedPromptLedgerTarget(agentId),
      });
      return { error: refusal(lockedPromptRefusal(agentId)) };
    }
  }
  // A message that will start a turn: the ledger entry for that turn names this account. The
  // turn's run id is the request's idempotency key on these methods.
  // Also under the conversation, which a queued message keeps when its run id changes.
  if (TURN_METHODS.has(method)) {
    const runId = idempotencyKeyOf(params) ?? "";
    noteChatAccountRun(runId, { name: session.username, role: session.role }, Date.now(), keys);
  }
  // A list is filtered whatever it names; a request about no agent may still return rows of
  // many. Other results (a conversation's messages, a send's receipt) are not lists of
  // conversations and pass as they are.
  // chat.startup carries the Chat page's agent list too, nested in its result: filtered like
  // agents.list (T47 6k.6, 2026-12-03: UserTest's picker listed every agent from it).
  const startup = method === "chat.startup";
  const filtered = named.length === 0 || method.endsWith(".list");
  if (!filtered && !rewritten && !startup) {
    return undefined;
  }
  const filterRows = (result: unknown) =>
    filtered ? filterAgentRows(result, allowed, cfg, segment) : result;
  return {
    ...(filtered || startup
      ? {
          filterResult: (result: unknown) => {
            const rows = filterRows(result);
            if (!startup || !rows || typeof rows !== "object" || Array.isArray(rows)) {
              return rows;
            }
            const record = rows as Record<string, unknown>;
            return "agentsList" in record
              ? { ...record, agentsList: ownAgentsList(record.agentsList) }
              : record;
          },
        }
      : {}),
    ...(rewritten ? { params: params as Record<string, unknown> } : {}),
  };
}
