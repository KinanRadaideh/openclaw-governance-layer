// The result of a turn sent from OpenClaw's Chat page, in the ledger as the governance page's
// Talk records it (T47 6k, 2026-12-03, Mohammad: "everything that applies to the talk in the
// governance page should also apply to the chat page").
//
// Talk writes two entries per prompt: `governance.agent.prompt` before the run and
// `governance.agent.prompt-result` after it ("reply delivered (N chars)", "run failed: ...",
// "run cancelled after N chars", "run stopped by the kill switch after N chars"), and a
// `governance.agent.prompt-cancel` naming whoever stopped it. A Chat-page turn already had the
// first (`host-prompt-audit.ts`); this writes the other two.
//
// Read from the Gateway's own "chat" broadcast, the one place every Chat answer passes when it
// ends (`server-broadcast.ts`): `final`, `error` or `aborted`. Only conversations a governance
// account sent a message in are recorded, under that account (`chat-account-runs.ts`); the
// reply's length is recorded, never its words, as Talk does.
import { createSubsystemLogger } from "../logging/subsystem.js";
import { parseAgentSessionKey } from "../sessions/session-key-utils.js";
import { INTERNAL_MESSAGE_CHANNEL } from "../utils/message-channel-constants.js";
import { ADMIN_ACTIONS, recordAdminAction } from "./admin-audit.js";
import { sanitizePromptForAudit } from "./agent-conversation.js";
import { resolveAgentGroup } from "./agent-group.js";
import {
  type ChatAccount,
  chatAccountForConversation,
  takeChatCancel,
  unrecordedChatPrompt,
} from "./chat-account-runs.js";
import { recordHostPrompt } from "./host-prompt-audit.js";
import { INSTALLATION_LEDGER_GROUP, isUnconfiguredTestRun } from "./paths.js";
import { loadPolicy } from "./policy-store.js";

const log = createSubsystemLogger("governance/chat-results");

/** A text part's text; anything else counts as none. */
const textPart = (value: unknown): string => (typeof value === "string" ? value : "");

/** A run's result is recorded once; a second terminal event for the same run is ignored. */
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_TRACKED_RUNS = 1000;
const recordedRuns = new Map<string, number>();

function claimRun(runId: string, now: number): boolean {
  const seen = recordedRuns.get(runId);
  if (seen !== undefined && now - seen < DUPLICATE_WINDOW_MS) {
    return false;
  }
  recordedRuns.set(runId, now);
  for (const [id, at] of recordedRuns) {
    if (recordedRuns.size <= MAX_TRACKED_RUNS && now - at < DUPLICATE_WINDOW_MS) {
      break;
    }
    recordedRuns.delete(id);
  }
  return true;
}

type TerminalState = "final" | "error" | "aborted";

function replyText(message: unknown): string {
  if (!message || typeof message !== "object") {
    return "";
  }
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((part) =>
      part && typeof part === "object" && (part as { type?: unknown }).type === "text"
        ? textPart((part as { text?: unknown }).text)
        : "",
    )
    .join("");
}

export type ChatTurnResult = {
  account: ChatAccount;
  agentId: string;
  runId: string;
  state: TerminalState;
  replyLength: number;
  errorMessage?: string;
  cancelledBy?: ChatAccount;
  /** The aborted event's reason; "timeout" is the turn's time limit (T47 6l.9). */
  stopReason?: string;
};

/** Writes the result entry, and a cancel entry first when someone pressed Stop. */
export async function recordChatTurnResult(result: ChatTurnResult): Promise<void> {
  const groupId = (await resolveAgentGroup(result.agentId)) ?? INSTALLATION_LEDGER_GROUP;
  const actor = { name: result.account.name, role: result.account.role };
  let stoppedBy: "cancel" | "kill-switch" | "timeout" | undefined;
  if (result.state === "aborted") {
    if (result.stopReason === "timeout") {
      // Talk's wording for the same ending ("run timeout after N chars", agent-conversation.ts).
      stoppedBy = "timeout";
    } else if (result.cancelledBy) {
      stoppedBy = "cancel";
      await recordAdminAction(groupId, {
        actor: { name: result.cancelledBy.name, role: result.cancelledBy.role },
        action: ADMIN_ACTIONS.agentPromptCancel,
        agentId: result.agentId,
        subjectId: result.runId,
        target: "prompt cancelled",
      });
    } else if ((await loadPolicy(groupId)).lockedAgents.includes(result.agentId)) {
      stoppedBy = "kill-switch";
    }
  }
  const length = result.replyLength;
  const target =
    result.state === "final"
      ? `reply delivered (${length} chars)`
      : result.state === "error"
        ? `run failed: ${sanitizePromptForAudit(result.errorMessage?.trim() || "unknown")}`
        : stoppedBy === "kill-switch"
          ? `run stopped by the kill switch after ${length} chars`
          : stoppedBy === "timeout"
            ? `run timeout after ${length} chars`
            : `run cancelled after ${length} chars`;
  await recordAdminAction(groupId, {
    actor,
    action: ADMIN_ACTIONS.agentPromptResult,
    agentId: result.agentId,
    subjectId: result.runId,
    outcome: result.state === "final" ? "allow" : "deny",
    target,
  });
}

/**
 * Reads one Gateway "chat" event and, when it ends a governance account's Chat turn, records
 * its result in the background. Never throws: a failed write is logged, the broadcast goes on.
 */
export function observeChatEvent(payload: unknown, now = Date.now()): void {
  if (!payload || typeof payload !== "object" || isUnconfiguredTestRun()) {
    return;
  }
  const event = payload as Record<string, unknown>;
  const state = event.state;
  if (state !== "final" && state !== "error" && state !== "aborted") {
    return;
  }
  const runId = typeof event.runId === "string" ? event.runId.trim() : "";
  const sessionKey = typeof event.sessionKey === "string" ? event.sessionKey : "";
  const agentId = parseAgentSessionKey(sessionKey)?.agentId;
  const account = chatAccountForConversation(sessionKey, now);
  if (!runId || !agentId || !account || !claimRun(runId, now)) {
    return;
  }
  const cancelledBy = state === "aborted" ? takeChatCancel(sessionKey, now) : undefined;
  // A run that ended before its turn started (stopped while being prepared) never had its
  // prompt recorded: it is recorded now, before its result (T47 6i.2, finding W).
  const unrecorded = unrecordedChatPrompt(runId, now);
  const recordPrompt = async () => {
    if (unrecorded !== undefined) {
      await recordHostPrompt({
        agentId,
        message: unrecorded,
        channel: INTERNAL_MESSAGE_CHANNEL,
        runId,
        sessionKey,
      });
    }
  };
  void recordPrompt()
    .then(() =>
      recordChatTurnResult({
        account,
        agentId,
        runId,
        state,
        replyLength: replyText(event.message).length,
        ...(typeof event.errorMessage === "string" ? { errorMessage: event.errorMessage } : {}),
        ...(cancelledBy ? { cancelledBy } : {}),
        ...(typeof event.stopReason === "string" ? { stopReason: event.stopReason } : {}),
      }),
    )
    .catch((err: unknown) => {
      recordedRuns.delete(runId);
      log.warn(`could not record a Chat turn's result in the ledger: ${String(err)}`);
    });
}

/** Test-only: forget which runs were recorded. */
export function resetChatTurnResultsForTests(): void {
  recordedRuns.clear();
}
