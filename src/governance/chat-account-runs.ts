// Which governance account started a turn from OpenClaw's own Chat page (2026-12-01).
//
// The Chat page now requires a governance sign-in, and the Gateway checks the account before a
// message is accepted (`src/gateway/governance-chat-gate.ts`). The turn itself is recorded later
// and elsewhere, by `recordHostPrompt` when the host starts it, and nothing on that path knows
// about the browser connection. The gate notes the account here under the turn's run id, and
// the recorder reads it back, so the ledger names the person instead of "no governance account".
//
// Bounded and short-lived: an entry is read once, and one that is never read (a send the host
// refused before starting a turn) expires. Losing an entry costs only the name in one ledger
// entry, which then reads as it did before this existed.
import type { GovernanceRole } from "./roles.js";

export type ChatAccount = { name: string; role: GovernanceRole };

/** What the ledger records about a file sent with a Chat message: never its content (as Talk). */
export type ChatAttachmentFact = {
  declaredName: string;
  mimeType: string;
  bytes: number;
  sha256: string;
};

type RunNote = {
  account: ChatAccount;
  at: number;
  attachments?: readonly ChatAttachmentFact[];
  /** The message's text, for a run stopped before its turn recorded it (T47 finding W). */
  message?: string;
};

/** A noted message is kept up to this many characters; the ledger entry cuts it sooner. */
const MAX_NOTED_MESSAGE = 16 * 1024;

const MAX_ENTRIES = 1000;
const TTL_MS = 10 * 60 * 1000;
/**
 * A conversation's account is kept for a day, not ten minutes: an answer can finish long after
 * its message, and its result entry (`chat-turn-results.ts`) still needs the name. Safe because
 * a Chat conversation's key carries its account's segment, so it never changes hands.
 */
const CONVERSATION_TTL_MS = 24 * 60 * 60 * 1000;

const runs = new Map<string, RunNote>();
/**
 * The same account by conversation (T47 6k.11, 2026-12-03). A message that waits in the
 * follow-up queue runs under a run id the queue makes up (`followup-turn-admission.ts`), so
 * the run id the gate noted is never asked for, and the ledger said "no governance account".
 * Every Chat conversation belongs to one account (the gate refuses any other), so its key
 * names the sender whatever the run id. Not read once: several queued messages of one
 * conversation each need it.
 */
const conversations = new Map<string, { account: ChatAccount; at: number }>();
/** Who pressed Stop in a conversation, read by the result entry of the run that stopped. */
const cancels = new Map<string, { account: ChatAccount; at: number }>();
/**
 * Files of a conversation's first message sent with `sessions.create` (a chat started with +),
 * whose run id the Gateway makes up past the gate, so they are noted by conversation instead
 * (T47 6l, 2026-12-03). Read once, by that message's prompt entry.
 */
const firstMessageFiles = new Map<
  string,
  { at: number; attachments: readonly ChatAttachmentFact[] }
>();

function conversationId(sessionKey: string): string {
  return sessionKey.trim().toLowerCase();
}

function prune(now: number): void {
  for (const map of [runs, conversations, cancels, firstMessageFiles]) {
    const ttl = map === conversations ? CONVERSATION_TTL_MS : TTL_MS;
    for (const [id, entry] of map) {
      if (now - entry.at > ttl) {
        map.delete(id);
      }
    }
    while (map.size > MAX_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      map.delete(oldest);
    }
  }
}

/**
 * Notes the account that sent the Chat message which will start run `runId`, in the
 * conversations `sessionKeys` the message names.
 */
export function noteChatAccountRun(
  runId: string,
  account: ChatAccount,
  now = Date.now(),
  sessionKeys: readonly string[] = [],
  attachments: readonly ChatAttachmentFact[] = [],
  message?: string,
): void {
  const id = runId.trim();
  if (id) {
    runs.delete(id);
    runs.set(id, {
      account,
      at: now,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(message ? { message: message.slice(0, MAX_NOTED_MESSAGE) } : {}),
    });
  }
  for (const key of sessionKeys) {
    const conversation = conversationId(key);
    if (conversation) {
      conversations.delete(conversation);
      conversations.set(conversation, { account, at: now });
      if (!id && attachments.length > 0) {
        firstMessageFiles.delete(conversation);
        firstMessageFiles.set(conversation, { at: now, attachments });
      }
    }
  }
  prune(now);
}

/** The account that last sent a Chat message in conversation `sessionKey`, if noted. */
export function chatAccountForConversation(
  sessionKey: string | undefined,
  now = Date.now(),
): ChatAccount | undefined {
  const entry = sessionKey ? conversations.get(conversationId(sessionKey)) : undefined;
  return entry && now - entry.at <= CONVERSATION_TTL_MS ? entry.account : undefined;
}

/** Notes that `account` asked to stop the running answer in conversation `sessionKey`. */
export function noteChatCancel(sessionKey: string, account: ChatAccount, now = Date.now()): void {
  const conversation = conversationId(sessionKey);
  if (conversation) {
    cancels.delete(conversation);
    cancels.set(conversation, { account, at: now });
    prune(now);
  }
}

/** The account that asked to stop conversation `sessionKey`'s answer, if noted; read once. */
export function takeChatCancel(
  sessionKey: string | undefined,
  now = Date.now(),
): ChatAccount | undefined {
  const id = sessionKey ? conversationId(sessionKey) : "";
  const entry = cancels.get(id);
  cancels.delete(id);
  return entry && now - entry.at <= TTL_MS ? entry.account : undefined;
}

/**
 * What the gate noted for the Chat message with id `runId` (its idempotency key): the account
 * and the files it carried. Read once.
 */
export function takeChatRunNote(
  runId: string | undefined,
  now = Date.now(),
): { account: ChatAccount; attachments?: readonly ChatAttachmentFact[] } | undefined {
  const id = runId?.trim();
  if (!id) {
    return undefined;
  }
  const entry = runs.get(id);
  runs.delete(id);
  if (!entry || now - entry.at > TTL_MS) {
    return undefined;
  }
  return {
    account: entry.account,
    ...(entry.attachments ? { attachments: entry.attachments } : {}),
  };
}

/**
 * The text of the Chat message that started run `runId`, when the run's turn never recorded
 * it: the note is still unread, because `recordHostPrompt` reads it when the turn starts.
 * A run stopped in its first seconds (a Lock down while the turn is being prepared) ends
 * before that, and its result entry alone never said what was asked (T47 6i.2, finding W,
 * 2026-12-10). Not read: `recordHostPrompt` reads the note itself.
 */
export function unrecordedChatPrompt(
  runId: string | undefined,
  now = Date.now(),
): string | undefined {
  const entry = runId?.trim() ? runs.get(runId.trim()) : undefined;
  return entry && now - entry.at <= TTL_MS ? entry.message : undefined;
}

/** The files noted for conversation `sessionKey`'s first message (`sessions.create`); read once. */
export function takeChatFirstMessageFiles(
  sessionKey: string | undefined,
  now = Date.now(),
): readonly ChatAttachmentFact[] | undefined {
  const id = sessionKey ? conversationId(sessionKey) : "";
  const entry = firstMessageFiles.get(id);
  firstMessageFiles.delete(id);
  return entry && now - entry.at <= TTL_MS ? entry.attachments : undefined;
}

/** The account that started run `runId` from the Chat page, if one was noted; read once. */
export function takeChatAccountRun(
  runId: string | undefined,
  now = Date.now(),
): ChatAccount | undefined {
  return takeChatRunNote(runId, now)?.account;
}

/** Test-only: forget every noted run. */
export function resetChatAccountRuns(): void {
  runs.clear();
  conversations.clear();
  firstMessageFiles.clear();
  cancels.clear();
}
