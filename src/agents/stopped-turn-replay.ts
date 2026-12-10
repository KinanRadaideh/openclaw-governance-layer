// What the model reads where a stopped turn was closed (T47 finding B, sixth cause, 2026-12-10).
//
// A stopped turn (Stop, the kill switch, a time limit) is closed by a Gateway-written assistant
// row marked `openclawAbort`. The replay drops Gateway-written rows (they are not model output)
// and the runner's cut-off reply (stopReason "aborted"), so the model read the stopped request
// and then the next message with nothing between, and answered both: "what is 2+2?" got "4",
// then a new story. The close is replayed instead as a short note saying the request was
// stopped and is not to be resumed. The page still shows the row as it was saved.
import type { AgentMessage } from "./runtime/index.js";

export const STOPPED_TURN_REPLAY_TEXT =
  "(I was stopped before I finished this request, so it is cancelled. I will not continue or redo it unless I am asked again.)";

/** Not a transcript-only model name, so a second replay pass keeps the note. */
const STOPPED_TURN_REPLAY_MODEL = "stopped-turn-note";

function closesStoppedTurn(message: AgentMessage): boolean {
  const abort = (message as { openclawAbort?: unknown }).openclawAbort;
  return (
    Boolean(abort) && typeof abort === "object" && (abort as { aborted?: unknown }).aborted === true
  );
}

/**
 * The note the model reads in place of a Gateway-written close of a stopped turn, or
 * undefined for any other Gateway-written row (those stay out of the replay).
 */
export function stoppedTurnReplayNote(message: AgentMessage): AgentMessage | undefined {
  if (message?.role !== "assistant" || !closesStoppedTurn(message)) {
    return undefined;
  }
  const {
    openclawAbort: _abort,
    idempotencyKey: _idempotencyKey,
    ...rest
  } = message as unknown as Record<string, unknown>;
  return {
    ...rest,
    model: STOPPED_TURN_REPLAY_MODEL,
    content: [{ type: "text", text: STOPPED_TURN_REPLAY_TEXT }],
  } as unknown as AgentMessage;
}
