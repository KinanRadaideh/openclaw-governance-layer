// Tells OpenClaw's Chat page that a governance escalation waits on the dashboard (L41).
//
// A chat channel such as Telegram is sent a message saying where its question waits
// (`governance-approvals.ts`, T86 D7). The Chat page cannot be sent one: the Gateway's
// `send` refuses its internal channel. Without a sign, the person who asked saw "Working"
// with a running timer until the escalation was answered or refused.
//
// The page already shows "Waiting for approval" while one of OpenClaw's own exec approvals
// waits. It learns of that wait from two agent lifecycle events of the run,
// `waiting-approval` and `approval-resolved` (`bash-tools.exec-host-gateway.ts`).
// Governance escalations send the same two events, with one sentence saying where the
// question is answered. These events go only to the pages watching the session; nothing
// is written to the transcript, so the model never reads the sentence.
import { emitAgentEvent } from "../infra/agent-events.js";

/** What the Chat page shows while a governance escalation waits. */
export function governanceApprovalWaitNotice(timeoutMs: number): string {
  const minutes = Math.max(1, Math.round(timeoutMs / 60_000));
  return (
    "Waiting for approval on the governance dashboard. An administrator or a user the agent " +
    `is assigned to answers it there. If nobody answers within about ${minutes} ` +
    `minute${minutes === 1 ? "" : "s"}, it is refused.`
  );
}

/**
 * Announces a governance escalation's wait to the run's Chat page. Returns the call that
 * ends it, to make once the wait is over however it ended. Nothing without a run to
 * attach the events to.
 */
export function announceGovernanceApprovalWait(params: {
  runId?: string;
  sessionKey?: string;
  sessionId?: string;
  approvalId: string;
  toolCallId?: string;
  timeoutMs: number;
}): () => void {
  const runId = params.runId?.trim();
  if (!runId) {
    return () => {};
  }
  const event = (data: Record<string, unknown>) =>
    emitAgentEvent({
      runId,
      sessionKey: params.sessionKey,
      sessionId: params.sessionId,
      stream: "lifecycle",
      data: { approvalId: params.approvalId, toolCallId: params.toolCallId, ...data },
    });
  event({ phase: "waiting-approval", notice: governanceApprovalWaitNotice(params.timeoutMs) });
  let ended = false;
  return () => {
    if (!ended) {
      ended = true;
      event({ phase: "approval-resolved" });
    }
  };
}
