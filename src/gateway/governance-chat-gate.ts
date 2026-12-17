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
// Ask OpenClaw (the setup assistant) is turned off for every account, Root included (Mohammad,
// 2026-12-13; before, it was for Root and Administrators). Its conversation is refused, and a
// browser is not told the Gateway offers it, so the Control UI shows no way in.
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
import { createHash, randomUUID } from "node:crypto";
import {
  GATEWAY_CLIENT_IDS,
  normalizeGatewayClientId,
} from "../../packages/gateway-protocol/src/client-info.js";
import type { ErrorShape } from "../../packages/gateway-protocol/src/index.js";
import { ErrorCodes, errorShape } from "../../packages/gateway-protocol/src/index.js";
import { resolveDefaultAgentId } from "../agents/agent-scope-config.js";
import { parseInlineDirectives } from "../auto-reply/reply/directive-handling.parse.js";
import { resolveConfiguredDirectiveAliases } from "../auto-reply/reply/get-reply-directive-aliases.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { encodeAccountSegment } from "../governance/account-name.js";
import { activeSessionKeys } from "../governance/active-sessions.js";
import { ADMIN_ACTIONS, recordAdminAction } from "../governance/admin-audit.js";
import { resolveAgentGroup } from "../governance/agent-group.js";
import { listAgents } from "../governance/agent-registry.js";
import {
  type ChatAttachmentFact,
  noteChatAccountRun,
  noteChatCancel,
} from "../governance/chat-account-runs.js";
import {
  chatAttachmentBytes,
  chatAttachmentTypeRefusal,
} from "../governance/chat-attachment-types.js";
import { redactChatHistoryResult } from "../governance/chat-reply-redaction.js";
import { lockedPromptLedgerTarget, lockedPromptRefusal } from "../governance/lockdown-wording.js";
import { isUnconfiguredTestRun } from "../governance/paths.js";
import { canManageAgent } from "../governance/permissions.js";
import { loadPolicy } from "../governance/policy-store.js";
import {
  listRunningPromptsForSessions,
  MAX_CONCURRENT_PROMPTS,
  MAX_CONCURRENT_PROMPTS_PER_ACCOUNT,
  PROMPT_TIMEOUT_MS,
} from "../governance/prompt-runs.js";
import { auditRefusedRequest } from "../governance/request-refusal-audit.js";
import { type GovernanceRole, roleAtLeast } from "../governance/roles.js";
import { auditRejectedSession } from "../governance/session-audit.js";
import {
  type GovernanceSession,
  touchSessionActivity,
  verifySession,
  verifySessionDetailed,
} from "../governance/session-tokens.js";
import { normalizeAgentId } from "../routing/session-key.js";
import { parseAgentSessionKey } from "../sessions/session-key-utils.js";

/** The browser clients this applies to: the Control UI and its chat views. */
const GOVERNED_CLIENT_IDS = new Set<string>([
  GATEWAY_CLIENT_IDS.CONTROL_UI,
  GATEWAY_CLIENT_IDS.BROWSER_COPILOT,
  GATEWAY_CLIENT_IDS.WEBCHAT_UI,
  GATEWAY_CLIENT_IDS.WEBCHAT,
]);

/** Ask OpenClaw's conversation. Its setup steps are operator configuration and are not gated. */
const SYSTEM_AGENT_METHODS = new Set(["openclaw.chat", "openclaw.chat.history"]);

export const ASK_OPENCLAW_OFF = "Ask OpenClaw is turned off for every account, Root included.";

/**
 * The methods a browser connection is told the Gateway offers: on a governed installation,
 * without Ask OpenClaw's conversation, which is turned off for every account.
 */
export function advertisedGatewayMethods(
  client: { id?: string | null } | undefined | null,
  methods: string[],
): string[] {
  return isGovernedChatClient(client) && !isUnconfiguredTestRun()
    ? methods.filter((method) => !SYSTEM_AGENT_METHODS.has(method))
    : methods;
}

/** Methods that talk to an agent, read a conversation, or act on an agent's sessions. */
const AGENT_METHOD_PREFIXES = ["chat.", "sessions.", "session.", "talk."];
const AGENT_METHODS = new Set(["agent", "agent.wait", "agents.list"]);
/** Methods whose message starts an agent turn. */
// `sessions.steer` (the Chat page's `/redirect`) and `talk.client.toolCall` (a voice consult) run
// their message through the `chat.send` handler too (QA 2026-12-17, finding 464).
const TURN_METHODS = new Set([
  "chat.send",
  "sessions.send",
  "sessions.steer",
  "agent",
  "talk.client.toolCall",
]);

/**
 * True when a request starts an answer: a turn method, or `sessions.create` carrying the new
 * conversation's first message, which the Gateway runs through the `chat.send` handler
 * directly, past this gate (T47 6l.4, 2026-12-03: a chat started with + ran its first message
 * without the account limit, the lock check or the account note).
 */
function startsTurn(method: string, params: unknown): boolean {
  if (TURN_METHODS.has(method)) {
    return true;
  }
  if (!params || typeof params !== "object") {
    return false;
  }
  // Also run through the `chat.send` handler past this gate (QA 2026-12-17, finding 464): an
  // accepted suggestion, sent or queued (`sessions-suggestions.ts`).
  if (method === "session.suggestions.resolve") {
    const resolution = (params as { resolution?: unknown }).resolution;
    return resolution === "send" || resolution === "queue";
  }
  if (method !== "sessions.create") {
    return false;
  }
  const record = params as { message?: unknown; attachments?: unknown };
  return (
    (typeof record.message === "string" && record.message.trim() !== "") ||
    (Array.isArray(record.attachments) && record.attachments.length > 0)
  );
}

export const SIGN_IN_FIRST =
  "Sign in to Governance first. Open Settings, then Governance, and sign in with your account: the agents you can talk to here depend on it.";

/** The account a Chat connection last proved, kept on the connection for its live events. */
export type GovernedChatAccount = { segment: string; role: GovernanceRole };

/** What the gate reads from, and notes on, a Gateway connection. */
export type GovernedChatClient = {
  /** Absent on a Gateway-internal client, such as a plugin subagent run (T47 6l). */
  connect?: { client?: { id?: string | null } | null };
  governanceSessionToken?: string;
  governanceChatAccount?: GovernedChatAccount;
};

export function isGovernedChatClient(client: { id?: string | null } | undefined | null): boolean {
  const id = normalizeGatewayClientId(client?.id ?? undefined);
  return id !== undefined && GOVERNED_CLIENT_IDS.has(id);
}

/**
 * True for a turn sent from OpenClaw's Chat page under a governance account. Such a turn runs as
 * the governance page's Talk runs it (`agent-conversation.ts`, `senderIsOwner=false`): never as
 * the machine's owner and without the connection's admin scope, whatever role the account holds
 * (T47 6k, Mohammad 2026-12-03: UserTest ran the owner-only `/loop` from the Chat page because
 * the browser's Gateway connection carries `operator.admin`).
 */
export function isGovernedChatTurn(client: GovernedChatClient | null | undefined): boolean {
  return Boolean(
    client &&
    isGovernedChatClient(client.connect?.client) &&
    client.governanceChatAccount &&
    !isUnconfiguredTestRun(),
  );
}

/** A governed Chat turn's time limit: at most Talk's five minutes (`PROMPT_TIMEOUT_MS`). */
export function governedChatTurnTimeoutMs(
  client: GovernedChatClient | null | undefined,
  timeoutMs: number,
): number {
  return isGovernedChatTurn(client) && !(timeoutMs > 0 && timeoutMs <= PROMPT_TIMEOUT_MS)
    ? PROMPT_TIMEOUT_MS
    : timeoutMs;
}

/** Talk's sentence for a turn that ran out of time (`agent-conversation.ts`), marked for the Chat page. */
export const GOVERNED_TURN_TIMEOUT_NOTICE = `⚠️ The prompt ran longer than ${Math.round(PROMPT_TIMEOUT_MS / 60_000)} minutes and was stopped.`;

/**
 * Stops a governed Chat turn when its time is up, as Talk's own timer does (`prompt-runs.ts`).
 * The limit above only set when the Gateway's sweep may reap the run: a minute's grace plus the
 * sweep's interval later, and recorded as a cancel (T47 6l.9: cut at 6 min 48 s, "run cancelled
 * after 0 chars"). Returns the disarm; a turn that is not governed gets no timer.
 */
export function armGovernedChatTurnLimit(
  client: GovernedChatClient | null | undefined,
  timeoutMs: number,
  stop: () => void,
): () => void {
  if (!isGovernedChatTurn(client) || !(timeoutMs > 0)) {
    return () => {};
  }
  const timer = setTimeout(stop, timeoutMs);
  timer.unref?.();
  return () => clearTimeout(timer);
}

/** The Gateway scopes a turn carries: a governed Chat turn's lose `operator.admin`. */
export function chatTurnScopes(
  client: (GovernedChatClient & { connect: { scopes?: readonly string[] } }) | null | undefined,
): string[] {
  const scopes = [...(client?.connect.scopes ?? [])];
  return isGovernedChatTurn(client) ? scopes.filter((scope) => scope !== "operator.admin") : scopes;
}

/**
 * Name, type, size and SHA-256 of each file a turn carries, for its ledger entry: what the
 * governance page's Talk records about a file, never its content (T47 6k, 2026-12-03).
 */
export function attachmentFacts(params: unknown): ChatAttachmentFact[] {
  const list =
    params && typeof params === "object" && !Array.isArray(params)
      ? (params as { attachments?: unknown }).attachments
      : undefined;
  if (!Array.isArray(list)) {
    return [];
  }
  const facts: ChatAttachmentFact[] = [];
  for (const item of list) {
    const decoded = chatAttachmentBytes(item);
    if (!decoded) {
      continue;
    }
    const { bytes, mimeFromUrl } = decoded;
    const file = item as { fileName?: unknown; mimeType?: unknown };
    facts.push({
      declaredName:
        typeof file.fileName === "string" && file.fileName.trim()
          ? file.fileName.trim()
          : "unnamed",
      mimeType:
        (typeof file.mimeType === "string" && file.mimeType.trim()) ||
        mimeFromUrl ||
        "application/octet-stream",
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  return facts;
}

/**
 * Talk's refusal when a new answer would exceed its limits, counting this account's running
 * Chat conversations, every governance account's, and Talk's own running prompts.
 */
function chatCapacityRefusal(
  segment: string,
  keys: readonly string[],
): { scope: "account" | "installation"; message: string } | undefined {
  const running = new Set(
    activeSessionKeys()
      .map((key) => key.trim().toLowerCase())
      .filter((key) => parseAgentSessionKey(key)?.rest?.startsWith("chat-")),
  );
  if (keys.some((key) => running.has(key.trim().toLowerCase()))) {
    return undefined;
  }
  const mine = [...running].filter((key) => ownsSessionKey(key, segment)).length;
  if (mine >= MAX_CONCURRENT_PROMPTS_PER_ACCOUNT) {
    return {
      scope: "account",
      message:
        `You already have ${MAX_CONCURRENT_PROMPTS_PER_ACCOUNT} prompts running. ` +
        "Wait for one to finish, or cancel it.",
    };
  }
  if (running.size + listRunningPromptsForSessions().length >= MAX_CONCURRENT_PROMPTS) {
    return {
      scope: "installation",
      message: `This installation is already running ${MAX_CONCURRENT_PROMPTS} prompts. Try again shortly.`,
    };
  }
  return undefined;
}

export const MODEL_IS_THE_AGENTS =
  "Each agent answers with its own configured model, as it does on the Governance page. The model cannot be changed from a conversation.";

/**
 * True when a Chat request would change a conversation's model: `model` on `sessions.patch` or
 * `sessions.create` (the picker), or a `/model <name>` or model-shortcut directive in a turn's
 * message, read with the host's own directive parser. A bare `/model` (show the current model)
 * and clearing the field (`model: null`, back to the agent's own) are not changes.
 */
function asksForModelChange(method: string, params: unknown, cfg: OpenClawConfig): boolean {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return false;
  }
  const record = params as Record<string, unknown>;
  if (
    (method === "sessions.patch" || method === "sessions.create") &&
    typeof record.model === "string" &&
    record.model.trim() !== ""
  ) {
    return true;
  }
  if (!startsTurn(method, params) || typeof record.message !== "string") {
    return false;
  }
  if (!record.message.includes("/")) {
    return false;
  }
  const directives = parseInlineDirectives(record.message, {
    modelAliases: resolveConfiguredDirectiveAliases({
      cfg,
      commandTextHasSlash: true,
      reservedCommands: new Set(),
    }),
  });
  return (
    directives.hasModelDirective &&
    Boolean(
      directives.rawModelDirective ||
      directives.rawModelRuntime ||
      directives.modelDirectiveSource === "alias",
    )
  );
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

/**
 * `{ sessionKey: "global", agentId }` as the account's own main conversation on that agent;
 * undefined for anything else.
 */
export function ownMainConversationFor(
  params: unknown,
  segment: string,
): Record<string, unknown> | undefined {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return undefined;
  }
  const record = params as Record<string, unknown>;
  const key = typeof record.sessionKey === "string" ? record.sessionKey.trim().toLowerCase() : "";
  const agentId = typeof record.agentId === "string" ? record.agentId.trim() : "";
  return key === "global" && agentId
    ? { ...record, sessionKey: `agent:${normalizeAgentId(agentId)}:${segment}` }
    : undefined;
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
 * events only for its account's own conversations (none of Ask OpenClaw's, which is turned off
 * for every account since 2026-12-13); a Chat connection with nobody signed in gets none. Other
 * clients are unchanged.
 */
export function canReceiveGovernedChatEvent(
  client: GovernedChatClient,
  sessionKeys: readonly string[],
): boolean {
  if (!isGovernedChatClient(client.connect?.client) || isUnconfiguredTestRun()) {
    return true;
  }
  const account = client.governanceChatAccount;
  if (!account) {
    return false;
  }
  return sessionKeys.every((key) => ownsSessionKey(key, account.segment));
}

/** A turn's run id: the request's idempotency key, on the methods that start a turn. */
function idempotencyKeyOf(params: unknown): string | undefined {
  const key =
    params && typeof params === "object"
      ? (params as { idempotencyKey?: unknown }).idempotencyKey
      : undefined;
  return typeof key === "string" && key ? key : undefined;
}

/**
 * A request for an agent or conversation outside the account's reach, refused and recorded
 * (OWASP SCP EL-17, 2026-12-09; bounded in `request-refusal-audit.ts`).
 */
async function refuseAccess(
  session: GovernanceSession,
  method: string,
  message: string,
  details?: { reason: string },
): Promise<ChatGateOutcome> {
  await auditRefusedRequest({
    kind: "access",
    request: `chat ${method}`,
    detail: message,
    actor: {
      name: session.username,
      role: session.role,
      userId: session.userId,
      ...(session.groupId ? { groupId: session.groupId } : {}),
    },
  });
  return {
    error: details ? errorShape(ErrorCodes.FORBIDDEN, message, { details }) : refusal(message),
  };
}

/**
 * `details.reason` of a refusal of an agent the account may not talk to. The Control UI reads its
 * agent list again on it, so the picker and the open chat move off that agent (T47-OWASP findings
 * AE and AH, 2026-12-13). Mirrored in `ui/src/lib/governance-agent-signal.ts`.
 */
export const AGENT_NOT_ASSIGNED_REASON = "governance-agent-not-assigned";

/** A turn request's message text, noted for a run stopped before its turn (T47 finding W). */
function messageOf(params: unknown): string | undefined {
  const message =
    params && typeof params === "object" ? (params as { message?: unknown }).message : undefined;
  return typeof message === "string" && message.trim() ? message : undefined;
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
 *
 * A conversation row (one with its own `key` or `sessionKey`) is judged by that key alone. The
 * other conversations it names (`parentSessionKey`, `controlOwnerSessionKey`, …) are references,
 * and one the account may not see is removed from the row rather than dropping the row: the
 * Gateway parents every new Chat conversation to the agent's shared main conversation, so
 * judging by the parent hid each account's new chats from its own list (T47 6l, 2026-12-03,
 * Mohammad: "where did the new chat go?").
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
  const visible = (key: string) =>
    ownsSessionKey(key, segment) && allowed.has(agentOfSessionKey(key, cfg));
  const out: Record<string, unknown> = { ...(result as Record<string, unknown>) };
  for (const [field, value] of Object.entries(out)) {
    if (!Array.isArray(value)) {
      continue;
    }
    out[field] = value.flatMap((row) => {
      if (!row || typeof row !== "object") {
        return [row];
      }
      const record = row as Record<string, unknown>;
      const ownKeys = idField ? [] : ownSessionKeysOf(record);
      if (ownKeys.length > 0) {
        const agentId =
          typeof record.agentId === "string" && record.agentId.trim()
            ? [normalizeAgentId(record.agentId)]
            : [];
        if (!ownKeys.every(visible) || !agentId.every((id) => allowed.has(id))) {
          return [];
        }
        return [withoutHiddenReferences(record, visible)];
      }
      const own = idField && typeof record[idField] === "string" ? [record[idField]] : [];
      const agents = [
        ...own.map((id) => normalizeAgentId(id as string)),
        ...agentsNamedBy(record, cfg),
      ];
      const keys = idField ? [] : sessionKeysNamedBy(record);
      return agents.every((agentId) => allowed.has(agentId)) &&
        keys.every((key) => ownsSessionKey(key, segment))
        ? [row]
        : [];
    });
  }
  return out;
}

/** A row's own conversation key: `key` or `sessionKey`, when it has one. */
function ownSessionKeysOf(record: Record<string, unknown>): string[] {
  return ["key", "sessionKey"].flatMap((field) => {
    const value = record[field];
    return typeof value === "string" && value.trim() ? [value.trim()] : [];
  });
}

/** The row without the references to conversations the account may not see. */
function withoutHiddenReferences(
  record: Record<string, unknown>,
  visible: (key: string) => boolean,
): Record<string, unknown> {
  let copy: Record<string, unknown> | undefined;
  for (const [field, value] of Object.entries(record)) {
    if (field === "key" || field === "sessionKey") {
      continue;
    }
    if (field === "sessionKeys" && Array.isArray(value)) {
      const kept = value.filter((key) => typeof key !== "string" || visible(key.trim()));
      if (kept.length !== value.length) {
        copy ??= { ...record };
        copy[field] = kept;
      }
    } else if (field.endsWith("SessionKey") && typeof value === "string" && value.trim()) {
      if (!visible(value.trim())) {
        copy ??= { ...record };
        delete copy[field];
      }
    }
  }
  return copy ?? record;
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
  if (!client || !isGovernedChatClient(client.connect?.client)) {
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
  const token = client.governanceSessionToken;
  const verified = token ? await verifySessionDetailed(token) : undefined;
  const session = verified && "session" in verified ? verified.session : undefined;
  if (token && verified && "rejected" in verified) {
    // A Chat page holding an ended session is recorded as the dashboard's is (EL-19).
    await auditRejectedSession(token, verified.rejected);
  }
  if (!session) {
    client.governanceChatAccount = undefined;
    return { error: refusal(SIGN_IN_FIRST) };
  }
  if (session.mustChangePassword) {
    // A temporary password opens nothing but the password change (OWASP SCP AM-24).
    return {
      error: refusal(
        "This account is using a temporary password set by Root. Choose a new password on the Governance page first.",
      ),
    };
  }
  const segment = chatConversationSegment(session.username);
  // Kept current for the connection's live events: a sign-out or an account change shows here
  // on the next request.
  client.governanceChatAccount = { segment, role: session.role };
  if (systemAgent) {
    return { error: refusal(ASK_OPENCLAW_OFF) };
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
  // The page reads "global" with an agent as that agent's main conversation, which for this
  // account is its own (`mainKey`, above). A Retry on a refused message asked for "global" and
  // was refused as somebody else's conversation, so it waited forever (T47 6k.33, finding L).
  const ownMain = method === "chat.history" ? ownMainConversationFor(params, segment) : undefined;
  if (ownMain) {
    params = ownMain;
    rewritten = true;
  }
  const named = agentsNamedBy(params, cfg);
  for (const agentId of named) {
    if (!allowed.has(agentId)) {
      return refuseAccess(session, method, notYours(session, agentId), {
        reason: AGENT_NOT_ASSIGNED_REASON,
      });
    }
  }
  const keys = sessionKeysNamedBy(params);
  if (keys.some((key) => !ownsSessionKey(key, segment))) {
    return refuseAccess(session, method, notYourConversation(session));
  }
  const turn = startsTurn(method, params);
  if (turn && keys.length === 0) {
    // With no conversation named, the host would run the turn in the agent's shared main
    // conversation, which belongs to nobody here.
    return refuseAccess(session, method, notYourConversation(session));
  }
  // A file the governance page's own upload would refuse is refused here too (FM-3; T47-OWASP
  // 5.1, 2026-12-13: a Windows program attached on the Chat page reached the agent's inbox).
  const badFile = turn ? chatAttachmentTypeRefusal(params) : undefined;
  if (badFile) {
    await auditRefusedRequest({
      kind: "validation",
      request: `chat ${method}`,
      status: 415,
      detail: badFile,
      actor: {
        name: session.username,
        role: session.role,
        userId: session.userId,
        ...(session.groupId ? { groupId: session.groupId } : {}),
      },
    });
    return { error: errorShape(ErrorCodes.INVALID_REQUEST, badFile) };
  }
  if (turn && token) {
    // Sending a message is the person acting (SM-7); reading history is not.
    await touchSessionActivity(token);
  }
  // A message to a locked agent is refused before the model is reached, as the governance
  // page's own conversation refuses it (2026-12-02, T47 6k, found by Mohammad: a locked agent
  // still talked here, and only its actions were refused). Same sentence, same ledger entry.
  // The lock is read from the agent's own group, as the tool gate reads it (`resolveAgentGroup`).
  if (turn) {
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
  // Talk's limits (`prompt-runs.ts`): at most two answers running for one account and six in
  // all. A message to a conversation that is already answering waits behind it instead, so it
  // takes no new slot (T47 6k, 2026-12-03).
  if (turn) {
    const full = chatCapacityRefusal(segment, keys);
    if (full) {
      const agentId = named[0];
      const agentGroup = agentId ? await resolveAgentGroup(agentId) : undefined;
      if (agentId && agentGroup) {
        await recordAdminAction(agentGroup, {
          actor: { name: session.username, role: session.role },
          action: ADMIN_ACTIONS.agentPromptResult,
          agentId,
          subjectId: idempotencyKeyOf(params) ?? `chat-${randomUUID()}`,
          outcome: "deny",
          target: `prompt refused: ${full.scope} prompt limit reached`,
        });
      }
      return { error: refusal(full.message) };
    }
  }
  // The agent answers with its own configured model, as the governance page's Talk runs it
  // (`allowModelOverride=false`): the Chat page's model picker and a typed `/model` (or a
  // configured model shortcut) cannot change it (T47 6k, 2026-12-03, Mohammad: "everything that
  // applies to the talk in the governance page should also apply to the chat page").
  if (asksForModelChange(method, params, cfg)) {
    return { error: refusal(MODEL_IS_THE_AGENTS) };
  }
  // A message that will start a turn: the ledger entry for that turn names this account. The
  // turn's run id is the request's idempotency key on these methods.
  // Also under the conversation, which a queued message keeps when its run id changes.
  if (turn) {
    const runId = idempotencyKeyOf(params) ?? "";
    noteChatAccountRun(
      runId,
      { name: session.username, role: session.role },
      Date.now(),
      keys,
      attachmentFacts(params),
      messageOf(params),
    );
  }
  // Stop, noted so the stopped run's ledger entries name who stopped it, as Talk's Cancel does.
  if (method === "chat.abort" || method === "sessions.abort") {
    for (const key of keys) {
      noteChatCancel(key, { name: session.username, role: session.role });
    }
  }
  // A list is filtered whatever it names; a request about no agent may still return rows of
  // many. Other results (a conversation's messages, a send's receipt) are not lists of
  // conversations and pass as they are.
  // chat.startup carries the Chat page's agent list too, nested in its result: filtered like
  // agents.list (T47 6k.6, 2026-12-03: UserTest's picker listed every agent from it).
  const startup = method === "chat.startup";
  // A conversation's messages are shown with secrets hidden, as Talk shows them (T47 6k).
  const history = startup || method === "chat.history";
  const filtered = named.length === 0 || method.endsWith(".list");
  if (!filtered && !rewritten && !history) {
    return undefined;
  }
  const filterRows = (result: unknown) =>
    filtered ? filterAgentRows(result, allowed, cfg, segment) : result;
  return {
    ...(filtered || history
      ? {
          filterResult: (result: unknown) => {
            const rows = history ? redactChatHistoryResult(filterRows(result)) : filterRows(result);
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
