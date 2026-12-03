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

const MAX_ENTRIES = 1000;
const TTL_MS = 10 * 60 * 1000;

const runs = new Map<string, { account: ChatAccount; at: number }>();
/**
 * The same account by conversation (T47 6k.11, 2026-12-03). A message that waits in the
 * follow-up queue runs under a run id the queue makes up (`followup-turn-admission.ts`), so
 * the run id the gate noted is never asked for, and the ledger said "no governance account".
 * Every Chat conversation belongs to one account (the gate refuses any other), so its key
 * names the sender whatever the run id. Not read once: several queued messages of one
 * conversation each need it.
 */
const conversations = new Map<string, { account: ChatAccount; at: number }>();

function conversationId(sessionKey: string): string {
  return sessionKey.trim().toLowerCase();
}

function prune(now: number): void {
  for (const map of [runs, conversations]) {
    for (const [id, entry] of map) {
      if (now - entry.at > TTL_MS) {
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
): void {
  const id = runId.trim();
  if (id) {
    runs.delete(id);
    runs.set(id, { account, at: now });
  }
  for (const key of sessionKeys) {
    const conversation = conversationId(key);
    if (conversation) {
      conversations.delete(conversation);
      conversations.set(conversation, { account, at: now });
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
  return entry && now - entry.at <= TTL_MS ? entry.account : undefined;
}

/** The account that started run `runId` from the Chat page, if one was noted; read once. */
export function takeChatAccountRun(
  runId: string | undefined,
  now = Date.now(),
): ChatAccount | undefined {
  if (!runId) {
    return undefined;
  }
  const entry = runs.get(runId);
  runs.delete(runId);
  if (!entry || now - entry.at > TTL_MS) {
    return undefined;
  }
  return entry.account;
}

/** Test-only: forget every noted run. */
export function resetChatAccountRuns(): void {
  runs.clear();
  conversations.clear();
}
