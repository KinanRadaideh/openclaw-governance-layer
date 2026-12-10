// Cancel for a task sent from OpenClaw's Chat page, from the governance page's Active agent
// sessions (T47 finding X, 2026-12-10).
//
// Talk's Cancel stops one task and leaves the agent free (`prompt-runs.ts`, Q-90). A Chat-page
// task is a Gateway chat run, not one of Talk's, so its row offered only Observe and Stop agent,
// and Stop agent is the agent's Lock down: an Administrator could not stop one Chat-page task
// without locking the agent. Mohammad (2026-12-03): "everything that applies to the talk in the
// governance page should also apply to the chat page".
//
// The same rules as Talk's Cancel: a task belongs to the account that sent it; Administrators
// and Root may stop any task on their organisation's agents, a User only their own. Only tasks a
// governance account sent from the Chat page are found here. The ledger entries are written
// where the Chat page's own Stop has them written (`chat-turn-results.ts`): "prompt cancelled"
// under whoever pressed, then "run cancelled after N chars" under the sender.
import { canonicalAccountName } from "./account-name.js";
import {
  type ChatAccount,
  chatAccountForConversation,
  noteChatCancel,
  takeChatCancel,
} from "./chat-account-runs.js";

/** A running Chat answer as the Gateway's run registry holds it. */
export type ChatRunRef = { agentId: string; sessionKey: string };

/** The Gateway's half, registered at start-up (`governance-chat-run-cancel.ts`). */
export type ChatRunCanceller = {
  find: (runId: string) => Promise<ChatRunRef | undefined>;
  /** Stops the run; false when it had already ended. */
  stop: (runId: string, sessionKey: string, notice: string) => Promise<boolean>;
};

export type ChatRunCancelOutcome =
  | { cancelled: true; agentId: string }
  | { cancelled: false; reason: "not-found" | "forbidden" };

let canceller: ChatRunCanceller | undefined;

export function registerChatRunCanceller(next: ChatRunCanceller): void {
  canceller = next;
}

/** Test-only. */
export function clearChatRunCanceller(): void {
  canceller = undefined;
}

/** What the sender's Chat page shows, as Talk says it ("…cancelled by admin1."). */
export function chatCancelNotice(by: ChatAccount): string {
  return `⚠️ The prompt was cancelled by ${by.name}.`;
}

export async function cancelChatRun(input: {
  runId: string;
  by: ChatAccount;
  /** Administrators and Root; a User may stop only their own task. */
  mayCancelOthers: boolean;
  /** The organisation's agents: a run on any other agent is not found, not refused. */
  groupAgentIds: readonly string[];
}): Promise<ChatRunCancelOutcome> {
  const run = canceller ? await canceller.find(input.runId) : undefined;
  const sender = run ? chatAccountForConversation(run.sessionKey) : undefined;
  if (!canceller || !run || !sender || !input.groupAgentIds.includes(run.agentId)) {
    return { cancelled: false, reason: "not-found" };
  }
  if (
    !input.mayCancelOthers &&
    canonicalAccountName(sender.name) !== canonicalAccountName(input.by.name)
  ) {
    return { cancelled: false, reason: "forbidden" };
  }
  noteChatCancel(run.sessionKey, input.by);
  if (!(await canceller.stop(input.runId, run.sessionKey, chatCancelNotice(input.by)))) {
    takeChatCancel(run.sessionKey);
    return { cancelled: false, reason: "not-found" };
  }
  return { cancelled: true, agentId: run.agentId };
}
