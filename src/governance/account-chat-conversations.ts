// An account's conversations on OpenClaw's own Chat page, removed when the account is deleted
// (T47 6m.6, 2026-12-09).
//
// The Chat page names an account's conversations after its username (`agent:<agent>:chat-<name>`,
// `chatConversationSegment` in `src/gateway/governance-chat-gate.ts`), and they live in each
// agent's own session store, not in governance's `conversations.json`. Account deletion purged
// only governance's stores (`account-purge.ts`), so a new account given the released name opened
// the Chat page and read the deleted account's conversation in full, and the agent answered from
// it: the 2026-09-05 defect `account-purge.ts` describes, again, on the Chat page.
//
// **Why the Gateway supplies the remover.** The session stores, and OpenClaw's own
// `sessions.delete` that stops a running answer and archives the transcript, belong to the
// Gateway; the governance layer reaches them through this seam, as it reaches `agents.delete`
// (`agent-host-deletion.ts`), and stays runnable without one.

/** What removing one account's Chat conversations did. */
export type ChatConversationRemoval = {
  /** Conversations OpenClaw deleted. */
  removed: number;
  /** Conversations that could not be deleted, each with OpenClaw's reason. */
  failed: string[];
};

export type ChatConversationRemover = (username: string) => Promise<ChatConversationRemoval>;

let registeredRemover: ChatConversationRemover | undefined;

/** Installs the Gateway's remover. Called once during startup. */
export function registerChatConversationRemover(remover: ChatConversationRemover): void {
  registeredRemover = remover;
}

/** Removes the registered remover. Used by tests and on Gateway shutdown. */
export function clearChatConversationRemover(): void {
  registeredRemover = undefined;
}

/**
 * Deletes every Chat page conversation held under `username`, on every agent, and returns how
 * many went. With no Gateway serving this process there are no Chat conversations to reach,
 * and nothing is removed. Throws when any conversation stays, so the deletion reports residue
 * instead of a clean finish (`finishDeletedAccount` runs it again).
 */
export async function forgetAccountChatConversations(username: string): Promise<number> {
  const remover = registeredRemover;
  if (!remover) {
    return 0;
  }
  const result = await remover(username);
  if (result.failed.length > 0) {
    throw new Error(`Chat conversations not removed: ${result.failed.join("; ")}`);
  }
  return result.removed;
}
