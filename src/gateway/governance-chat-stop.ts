// Closing a stopped Chat page turn of a governance account, as Talk closes its own (T47 6l.23).
//
// Upstream merges a transcript's trailing user turn into the next prompt
// (`mergeOrphanedTrailingUserPrompt`), and only `chat.abort` with some streamed text
// closes an aborted turn. A Chat turn stopped by the kill switch, by its time limit or
// by Stop before any text left the request as the leaf, so the person's next,
// unrelated message carried it back: after a lock-down cut a story at 87 characters,
// "run sleep 600 in the background" started the command and then wrote the story.
// Talk closes its stopped turns with `closeStoppedGovernanceTurn`; this does the same
// for the Chat page, once the turn has settled, and only when the request is still
// the leaf.
import { closeStoppedGovernanceTurn } from "../agents/governance-stopped-turn.js";
import {
  armGovernedChatTurnLimit,
  GOVERNED_TURN_TIMEOUT_NOTICE,
  isGovernedChatTurn,
  type GovernedChatClient,
} from "./governance-chat-gate.js";

type ChatTurnRef = { agentId: string; sessionKey: string; runId: string };

/**
 * Watches a governed Chat turn's abort signal. The reply streamed so far is read when
 * the stop lands, because the abort clears the run's buffer right after. The returned
 * function, called once the turn has settled, closes the turn if it was stopped. A
 * restart's abort is left alone: restart recovery resumes that turn.
 */
export function watchGovernedChatStop(params: {
  client: GovernedChatClient | null | undefined;
  signal: AbortSignal;
  readReplySoFar: () => string;
  stopReason: () => string | undefined;
  close?: typeof closeStoppedGovernanceTurn;
}): (turn: ChatTurnRef) => Promise<void> {
  if (!isGovernedChatTurn(params.client)) {
    return async () => {};
  }
  let replySoFar: string | undefined;
  const capture = () => {
    replySoFar = params.readReplySoFar();
  };
  if (params.signal.aborted) {
    capture();
  } else {
    params.signal.addEventListener("abort", capture, { once: true });
  }
  return async (turn) => {
    params.signal.removeEventListener("abort", capture);
    if (!params.signal.aborted || params.stopReason() === "restart") {
      return;
    }
    await (params.close ?? closeStoppedGovernanceTurn)({ ...turn, replySoFar: replySoFar ?? "" });
  };
}

/**
 * The governed rules of one Chat page turn, set up when the run is admitted: Talk's
 * time limit, ended with Talk's sentence (T47 6l.9), and the closing of a stopped turn
 * (T47 6l.23). `disarm` goes with the run's cleanup; `settle` runs once the turn has
 * settled and never throws.
 */
export function watchGovernedChatTurn(params: {
  client: GovernedChatClient | null | undefined;
  timeoutMs: number;
  signal: AbortSignal;
  readReplySoFar: () => string;
  stopReason: () => string | undefined;
  stopForTimeout: (notice: string) => void;
  turn: ChatTurnRef;
}): { disarm: () => void; settle: () => Promise<void> } {
  const disarm = armGovernedChatTurnLimit(params.client, params.timeoutMs, () =>
    params.stopForTimeout(GOVERNED_TURN_TIMEOUT_NOTICE),
  );
  const closeIfStopped = watchGovernedChatStop(params);
  return {
    disarm,
    settle: async () => {
      disarm();
      await closeIfStopped(params.turn);
    },
  };
}
