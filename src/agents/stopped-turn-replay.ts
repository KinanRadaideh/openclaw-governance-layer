// What the model reads where a turn was stopped (T47 finding B, 2026-12-10).
//
// A stopped turn (Stop, the kill switch, a time limit, Cancel) is closed by a Gateway-written
// assistant row marked `openclawAbort`. The replay drops Gateway-written rows (they are not model
// output) and the runner's cut-off reply (stopReason "aborted"), so the model read the stopped
// request and then the next message with nothing between, and answered both: "what is 2+2?"
// got "4", then a new story (sixth cause, `1077e10`).
//
// `1077e10` replayed the close as a note in the assistant's own voice ("(I was stopped before I
// finished this request, so it is cancelled…)"). The model copied it: in a conversation where
// every earlier long story had been stopped, "write a long story, 2000 words" was answered with
// that sentence and nothing else, twice (T47 B retest on `fe83569`, 2026-12-10). Words put in the
// assistant's mouth are words it repeats.
//
// So the close is dropped, as before, and the **request** carries the fact instead: the user
// turn the close answers is replayed with a bracketed line saying it was stopped and is
// cancelled. A model does not write user turns, so there is nothing to copy, and the request is
// still there for "now do it shorter". The page shows the transcript as it was saved.
import type { AgentMessage } from "./runtime/index.js";

export const STOPPED_REQUEST_MARK =
  "[This request was stopped before it was answered, and it is cancelled. Do not answer it or continue it now; answer only what comes after it.]";

/** A Gateway-written close of a stopped turn: it carries `openclawAbort`. */
export function closesStoppedTurn(message: AgentMessage): boolean {
  const abort = (message as { openclawAbort?: unknown }).openclawAbort;
  return (
    message?.role === "assistant" &&
    Boolean(abort) &&
    typeof abort === "object" &&
    (abort as { aborted?: unknown }).aborted === true
  );
}

function carriesMark(content: unknown): boolean {
  if (typeof content === "string") {
    return content.includes(STOPPED_REQUEST_MARK);
  }
  return (
    Array.isArray(content) &&
    content.some((part) => {
      const text =
        part && typeof part === "object" && (part as { type?: unknown }).type === "text"
          ? (part as { text?: unknown }).text
          : undefined;
      return typeof text === "string" && text.includes(STOPPED_REQUEST_MARK);
    })
  );
}

/**
 * Marks the newest user turn in `replayed` as a stopped request, in place of the close that was
 * just dropped. A turn already marked, or no user turn at all, is left as it is.
 */
export function markStoppedRequest(replayed: AgentMessage[]): void {
  for (let index = replayed.length - 1; index >= 0; index -= 1) {
    const message = replayed[index];
    if (message?.role !== "user") {
      continue;
    }
    const content = (message as { content?: unknown }).content;
    if (carriesMark(content)) {
      return;
    }
    const marked =
      typeof content === "string"
        ? `${content}\n\n${STOPPED_REQUEST_MARK}`
        : Array.isArray(content)
          ? [...content, { type: "text", text: STOPPED_REQUEST_MARK }]
          : undefined;
    if (marked !== undefined) {
      replayed[index] = { ...message, content: marked } as AgentMessage;
    }
    return;
  }
}
