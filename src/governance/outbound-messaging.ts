// Outbound messaging under the gate (decision 11, option A, Kinan 2026-12-17; reverses D13 option B
// of 2026-10-11 and the T8 "the integration is the permission" exemption of 2026-08-26).
//
// The five tools an agent sends with (`message`, `conversations_send`, `conversations_turn`,
// `sessions_send`, `heartbeat_respond`) were recorded as `ungoverned` and never judged. The
// supervisor asked how the system stops an agent leaking data through them. Three answers, all
// through the existing gate rather than a new one:
//
//   1. **Recipient rules.** Each call is judged as one `command` resource per recipient,
//      `message:<action>:<channel>:<target>`, the shape `voice_call:to:<number>` already has
//      (finding 450). No fourth resource kind: the requirements name three, and a `command` rule
//      is what an Administrator already knows how to write. "Always allow" on an escalation
//      proposes exactly that recipient.
//   2. **Approval for an unmatched send.** A recipient no rule allows is the ordinary miss: asked
//      under `enforce` (`ask: on-miss`), refused under `ask: off`, recorded under `monitor`.
//   3. **No credential leaves.** A message in which the ledger's own secret detector finds a
//      credential is refused whatever the rules say, as a core denial is (monitor included).
//
// **The reply to the person who wrote in stays free** (the T8 concern: on a chat deployment the
// reply is the product). A call that names no destination goes where the host routes it, the
// conversation the turn came from, and is judged as `message:<action>:source`, which a shipped
// baseline rule allows. So is a call that names that same conversation, read from the session
// key. Anything else that could choose a destination (a target, a channel, an account, another
// Gateway, a plugin's own field) makes the recipient the agent's choice, and it is judged.
//
// The message text is not a resource (the `voice_call` precedent: a rule matching text would turn
// every send into a question). It is checked for credentials, and shown, redacted and cut, to the
// person asked to approve.
import {
  normalizeOptionalLowercaseString,
  normalizeOptionalString,
  normalizeOptionalStringifiedId,
} from "@openclaw/normalization-core/string-coerce";
import { getRuntimeConfigSnapshot } from "../config/runtime-snapshot.js";
import {
  resolveConversation,
  resolveConversationRegistryScope,
} from "../config/sessions/conversation-registry.js";
import { MESSAGE_ACTION_TARGET_MODE } from "../infra/outbound/message-action-spec.js";
import { redactFreeFormSecrets } from "../logging/redact-free-form.js";
import { redactToolPayloadTextFully } from "../logging/redact.js";
import { parseAgentSessionKey } from "../sessions/session-key-utils.js";
import { attachedWebAddress, attachmentSlots } from "./outbound-attachments.js";

/** The ledger's own masking (`redactLedgerText` in audit-ledger.ts), built from the same two passes. */
export function redactLedgerText(text: string): string {
  return redactFreeFormSecrets(redactToolPayloadTextFully(text));
}

type MessageCall = { toolName: string; params: Record<string, unknown> };

/** Who is calling: the gate's own canonical agent id and the session the call runs in. */
export type GateCaller = { agentId?: string; sessionKey?: string };

/** The ledger rule id of a send refused because it carries a credential. */
export const OUTBOUND_SECRET_RULE_ID = "outbound-message-secret";

/** What the agent reads back. Never the text itself: it holds the credential. */
export const OUTBOUND_SECRET_BLOCK_REASON =
  "governance: this message was not sent because it contains what looks like a password, key " +
  "or token. Credentials may not be sent in messages. Remove it and send the message again.";

/** The recipient a call names nothing for: where the host routes it, the turn's own conversation. */
export const SOURCE_RECIPIENT = "source";

/** Fields that choose where a `message` call goes, or through which account or Gateway. */
const ROUTING_KEYS = new Set([
  "channel",
  "target",
  "targets",
  "to",
  "channelId",
  "accountId",
  "gatewayUrl",
  "gatewayToken",
]);

/**
 * Fields of a `message` call that carry content or describe the message, never a destination:
 * upstream's standard send fields (`message-action-param-keys.ts`) without the routing ones, and
 * the fields that name the message acted on in the same conversation (`messageId`, an emoji).
 * Any other field may be a plugin's own way of naming a chat (`chatId`, `guildId`, `userId`),
 * which the gate cannot read the way the plugin does, so it makes the destination the agent's.
 */
const CONTENT_KEYS = new Set([
  "action",
  "asDocument",
  "attachments",
  "base64",
  "bestEffort",
  "buffer",
  "caption",
  "content",
  "contentType",
  "delivery",
  "dryRun",
  "effect",
  "effectId",
  "emoji",
  "filePath",
  "fileUrl",
  "file_path",
  "file_url",
  "filename",
  "final",
  "forceDocument",
  "gifPlayback",
  "idempotencyKey",
  "image",
  "interactive",
  "json",
  "media",
  "mediaUrl",
  "mediaUrls",
  "media_url",
  "media_urls",
  "message",
  "messageId",
  "message_id",
  "mimeType",
  "path",
  "pin",
  "pollAnonymous",
  "pollDurationHours",
  "pollMulti",
  "pollOption",
  "poll_option",
  "pollPublic",
  "pollQuestion",
  "poll_question",
  "presentation",
  "quoteText",
  "quote_text",
  "remove",
  "replyTo",
  "SendMessage",
  "silent",
  "text",
  "timeoutMs",
  "topLevel",
]);

/**
 * File and inline-bytes fields: not text a person reads, so not scanned for credentials. A file
 * named in one is judged as a read instead (M11, `outbound-attachments.ts`).
 */
const MEDIA_KEYS = new Set([
  "base64",
  "buffer",
  "filePath",
  "fileUrl",
  "file_path",
  "file_url",
  "image",
  "media",
  "mediaUrl",
  "mediaUrls",
  "media_url",
  "media_urls",
  "path",
]);

const MAX_PREVIEW_CHARS = 600;

function present(value: unknown): boolean {
  if (typeof value === "string") {
    return value.trim().length > 0;
  }
  return value !== undefined && value !== null && value !== false;
}

/** A field's value as one line in a resource: ids as written, anything else as JSON. */
function fieldText(key: string, value: unknown): string {
  if (key === "gatewayToken") {
    return "***";
  }
  const id = normalizeOptionalStringifiedId(value);
  if (id !== undefined) {
    return id;
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** The peer the session key names (`agent:<id>:<channel>[:<account>]:<kind>:<peer>`), if any. */
function sessionPeer(sessionKey?: string): { channel: string; peer: string } | undefined {
  const rest = parseAgentSessionKey(sessionKey)?.rest.split(":") ?? [];
  const kindAt = rest.findIndex(
    (part) => part === "direct" || part === "group" || part === "channel",
  );
  const channel = rest[0];
  const peer = kindAt > 0 ? rest[kindAt + 1] : undefined;
  return channel && peer ? { channel, peer } : undefined;
}

/**
 * Whether a target names the session's own conversation, as the session key spells its peer:
 * lowercase, without a `<channel>:`, `<kind>:` or `#` prefix.
 */
function namesOwnPeer(target: string, own: { channel: string; peer: string }): boolean {
  let bare = target.trim().toLowerCase();
  if (bare.startsWith(`${own.channel}:`)) {
    bare = bare.slice(own.channel.length + 1);
  }
  bare = bare.replace(/^(?:channel|group|user|direct|dm|chat):/u, "").replace(/^#/u, "");
  return bare === own.peer;
}

/**
 * Whether a thread id names the turn's own thread: the session key's `:thread:` suffix, or its peer
 * (a Discord thread is a channel of its own). Any other thread is another destination: Discord
 * sends to `channel:<threadId>` whatever the target says (QA 2026-12-17, finding 462).
 */
function namesOwnThread(value: unknown, sessionKey?: string): boolean {
  const id = normalizeOptionalStringifiedId(value)?.toLowerCase();
  const own = sessionPeer(sessionKey);
  const at = sessionKey?.toLowerCase().lastIndexOf(":thread:") ?? -1;
  const thread = at >= 0 ? sessionKey?.slice(at + 8).toLowerCase() : undefined;
  return id !== undefined && (id === thread || (own !== undefined && namesOwnPeer(id, own)));
}

function namedTargets(params: Record<string, unknown>): string[] {
  const list = Array.isArray(params.targets) ? params.targets : [];
  return [params.target, params.to, params.channelId, ...list]
    .map((value) => normalizeOptionalStringifiedId(value))
    .filter((value): value is string => value !== undefined);
}

/**
 * The recipients of one `message` call, one resource each (see the file header).
 *
 * - Nothing that could choose a destination named, on an action that goes to a conversation:
 *   `message:<action>:source`.
 * - Each named target: `message:<action>:<channel>:<target>`, `channel` as named or `current`
 *   (the turn's own channel). A target naming the session's own conversation counts as `source`.
 * - A field the gate cannot read as content: one more resource listing them,
 *   `message:<action>:<channel>:<key>=<value>;…`, so the person asked sees what the agent sent.
 * - Otherwise (an account or channel named with no target, or an action with no conversation,
 *   such as `broadcast` or `kick`): `message:<action>:<channel>:default`.
 */
export async function extractMessageRecipients(
  event: MessageCall,
  _cwd?: string,
  _foreignRoots?: readonly string[],
  caller?: GateCaller,
): Promise<string[]> {
  const params = event.params;
  const action = normalizeOptionalString(params.action) ?? "unknown";
  const named = normalizeOptionalLowercaseString(params.channel);
  const channel = named ?? (action === "broadcast" ? "all" : "current");
  const goesToConversation = Object.hasOwn(MESSAGE_ACTION_TARGET_MODE, action)
    ? MESSAGE_ACTION_TARGET_MODE[action as keyof typeof MESSAGE_ACTION_TARGET_MODE] !== "none"
    : false;
  const own = sessionPeer(caller?.sessionKey);
  const extras = Object.keys(params)
    .filter((key) => !CONTENT_KEYS.has(key) && !ROUTING_KEYS.has(key) && present(params[key]))
    .filter((key) => key !== "threadId" || !namesOwnThread(params.threadId, caller?.sessionKey))
    .toSorted();
  const resources = namedTargets(params).map((target) =>
    goesToConversation &&
    own &&
    namesOwnPeer(target, own) &&
    (named === undefined || named === own.channel) &&
    !present(params.accountId) &&
    !present(params.gatewayUrl)
      ? `message:${action}:${SOURCE_RECIPIENT}`
      : `message:${action}:${channel}:${target}`,
  );
  // Another Gateway is a destination of its own, whatever the target says.
  if (present(params.gatewayUrl)) {
    extras.push("gatewayUrl");
  }
  if (extras.length > 0) {
    const listed = [...new Set(extras)].map((key) => `${key}=${fieldText(key, params[key])}`);
    resources.push(`message:${action}:${channel}:${listed.join(";")}`);
  }
  if (resources.length > 0) {
    return [...new Set(resources)];
  }
  const routed = [...ROUTING_KEYS].some((key) => present(params[key]));
  return [
    goesToConversation && !routed
      ? `message:${action}:${SOURCE_RECIPIENT}`
      : `message:${action}:${channel}:default`,
  ];
}

/**
 * `conversations_send` and `conversations_turn` name an opaque `conv_…` reference. The gate looks
 * it up the way the Gateway's send does (`resolveConversation`, the agent's own registry), so a
 * rule names the real channel and target, and one rule covers `message` and these alike. Both are
 * judged as `send`: what is judged is who receives the text. A reference that does not resolve is
 * judged as written, which no ordinary rule matches; the send itself would fail on it anyway.
 */
export async function extractConversationRecipient(
  event: MessageCall,
  _cwd?: string,
  _foreignRoots?: readonly string[],
  caller?: GateCaller,
): Promise<string[]> {
  const ref = normalizeOptionalLowercaseString(event.params.conversationRef) ?? "";
  let record: { channel: string; target: string } | undefined;
  try {
    record = caller?.agentId
      ? resolveConversation(
          resolveConversationRegistryScope({
            agentId: caller.agentId,
            config: getRuntimeConfigSnapshot() ?? {},
          }),
          ref,
        )
      : undefined;
  } catch {
    record = undefined;
  }
  return [
    record ? `message:send:${record.channel}:${record.target}` : `message:send:unresolved:${ref}`,
  ];
}

/**
 * `sessions_send` hands text to another local session, whose agent may act on it or post it. The
 * recipient is named the way the tool resolves it, in its order: a session key, else a label
 * (with the agent it belongs to), else an agent's main session.
 */
export async function extractSessionRecipient(event: MessageCall): Promise<string[]> {
  const key = normalizeOptionalString(event.params.sessionKey);
  const label = normalizeOptionalString(event.params.label);
  const agent = normalizeOptionalString(event.params.agentId);
  const target = key
    ? key
    : label
      ? `label=${label}${agent ? `;agent=${agent}` : ""}`
      : agent
        ? `agent=${agent}`
        : "unresolved";
  return [`message:send:session:${target}`];
}

/**
 * `heartbeat_respond` names no recipient: with `notify` the host sends the notification to the
 * heartbeat target the operator configured (the `voice_call` precedent: a configured default is the
 * operator's choice). Without it nothing is sent. A shipped baseline rule allows both.
 */
export async function extractHeartbeatRecipient(event: MessageCall): Promise<string[]> {
  return [`message:${event.params.notify === true ? "send" : "record"}:heartbeat:configured`];
}

/** Every string a person could read in a value, media and inline bytes left out. */
function readableStrings(value: unknown, depth = 0): string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (depth > 6 || value === null || typeof value !== "object") {
    return [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => readableStrings(item, depth + 1));
  }
  return Object.entries(value).flatMap(([key, item]) =>
    MEDIA_KEYS.has(key) || ROUTING_KEYS.has(key) ? [] : readableStrings(item, depth + 1),
  );
}

/** Fields that name or steer a send rather than carry its text. */
const IDENTIFIER_KEYS = new Set([
  "action",
  "agentId",
  "conversationRef",
  "idempotencyKey",
  "label",
  "notify",
  "outcome",
  "priority",
  "sessionKey",
  "timeoutSeconds",
]);

/**
 * Every text a send carries, whatever field it rides in: a tool may take its text under more than
 * one name (`sessions_send` reads `SendMessage`, `content` and `text` when `message` is
 * empty), and a check reading one field would be passed by the next.
 */
export function outboundMessageText(event: MessageCall): string[] {
  return readableStrings(
    Object.fromEntries(Object.entries(event.params).filter(([key]) => !IDENTIFIER_KEYS.has(key))),
  );
}

/** The fields that hold what a person reads, in the order the tools read them. */
const BODY_KEYS = [
  "message",
  "text",
  "content",
  "caption",
  "SendMessage",
  "notificationText",
  "pollQuestion",
  "poll_question",
];

/**
 * Whether the ledger's own secret detector finds a credential in the text a send carries: the
 * pattern redactor (keys, tokens, `password:` fields, private keys, secrets in URLs) and the
 * prose pass ("my password is …"). The same test that keeps a credential out of the ledger keeps
 * it out of a message, so the two cannot disagree about what a credential is.
 */
export function outboundMessageCarriesSecret(event: MessageCall): boolean {
  return (
    outboundMessageText(event).some((text) => redactLedgerText(text) !== text) ||
    attachedAddressCarriesSecret(event)
  );
}

/**
 * Whether a web address the message attaches carries a credential: a token, key or signature in
 * its query, or a password before its host (Kinan, 2026-12-18). The Gateway or the chat platform
 * fetches the address, so the credential would reach the site it names and every recipient. The
 * same detector as the text; file paths are not checked here (a file is judged as a read, M11).
 */
function attachedAddressCarriesSecret(event: MessageCall): boolean {
  return attachmentSlots(event.params).slots.some((slot) => {
    const address = attachedWebAddress(slot.value);
    return address !== undefined && redactLedgerText(address) !== address;
  });
}

/**
 * What the person asked to approve reads: the text, redacted and cut, in quotation marks, so the
 * sentence the card prints after it is not read as part of the message (seen live, 2026-12-17).
 * Empty when there is none.
 */
export function outboundMessagePreview(event: MessageCall): string {
  const text = BODY_KEYS.flatMap((key) => readableStrings(event.params[key]))
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n");
  if (!text) {
    return "";
  }
  const shown = redactLedgerText(text);
  return shown.length > MAX_PREVIEW_CHARS
    ? `Message: "${shown.slice(0, MAX_PREVIEW_CHARS)}…"`
    : `Message: "${shown}"`;
}
