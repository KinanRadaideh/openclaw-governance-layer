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

function prune(now: number): void {
  for (const [runId, entry] of runs) {
    if (now - entry.at > TTL_MS) {
      runs.delete(runId);
    }
  }
  while (runs.size > MAX_ENTRIES) {
    const oldest = runs.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    runs.delete(oldest);
  }
}

/** Notes the account that sent the Chat message which will start run `runId`. */
export function noteChatAccountRun(runId: string, account: ChatAccount, now = Date.now()): void {
  const id = runId.trim();
  if (!id) {
    return;
  }
  runs.delete(id);
  runs.set(id, { account, at: now });
  prune(now);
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
}
