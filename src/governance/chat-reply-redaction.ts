// Secrets hidden in what OpenClaw's Chat page shows, as the governance page's Talk hides them
// (T47 6k, 2026-12-03, Mohammad: "everything that applies to the talk in the governance page
// should also apply to the chat page").
//
// Talk passes every reply snapshot, and the saved conversation, through `redactToolPayloadText`
// (requirement #8): a password or key the agent quotes is masked on screen. The Chat page showed
// it as written. This masks the text of a governance account's Chat conversation in the two ways
// it reaches the page: the live "chat" events, and a conversation's history when it is opened.
//
// Whole snapshots, never pieces: a secret split across two streamed pieces matches no pattern in
// either half (the reason Talk streams snapshots). A live event is sent as the redacted whole
// reply so far, marked to replace what the page shows.
import { redactToolPayloadText } from "../logging/redact.js";
import { chatAccountForConversation } from "./chat-account-runs.js";

/** A text part's text; anything else counts as none. */
const textPart = (value: unknown): string => (typeof value === "string" ? value : "");

function redactContent(content: unknown): unknown {
  if (typeof content === "string") {
    return redactToolPayloadText(content);
  }
  if (!Array.isArray(content)) {
    return content;
  }
  return content.map((part) => {
    if (
      part &&
      typeof part === "object" &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string"
    ) {
      return { ...part, text: redactToolPayloadText((part as { text: string }).text) };
    }
    return part;
  });
}

/** One transcript message with the text of its content redacted; anything else unchanged. */
export function redactChatMessage(message: unknown): unknown {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return message;
  }
  const record = message as Record<string, unknown>;
  return "content" in record ? { ...record, content: redactContent(record.content) } : message;
}

function textOf(message: unknown): string | undefined {
  const content =
    message && typeof message === "object" ? (message as { content?: unknown }).content : undefined;
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return undefined;
  }
  const parts = content.flatMap((part) =>
    part && typeof part === "object" && (part as { type?: unknown }).type === "text"
      ? [textPart((part as { text?: unknown }).text)]
      : [],
  );
  return parts.length > 0 ? parts.join("") : undefined;
}

/**
 * A Gateway "chat" event as every client receives it: redacted when it belongs to a conversation
 * a governance account sent a message in, unchanged otherwise.
 */
export function redactGovernedChatEvent(payload: unknown): unknown {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return payload;
  }
  const event = payload as Record<string, unknown>;
  const sessionKey = typeof event.sessionKey === "string" ? event.sessionKey : undefined;
  if (!chatAccountForConversation(sessionKey) || !("message" in event)) {
    return payload;
  }
  const message = redactChatMessage(event.message);
  if (event.state === "delta" && typeof event.deltaText === "string") {
    const whole = textOf(message);
    if (whole !== undefined) {
      return { ...event, message, deltaText: whole, replace: true };
    }
  }
  return { ...event, message };
}

/** A `chat.history` result with every message's text redacted. */
export function redactChatHistoryResult(result: unknown): unknown {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return result;
  }
  const record = result as Record<string, unknown>;
  const inFlight = record.inFlightRun;
  return {
    ...record,
    ...(Array.isArray(record.messages) ? { messages: record.messages.map(redactChatMessage) } : {}),
    // The answer still being written, shown when a conversation is reopened mid-answer.
    ...(inFlight &&
    typeof inFlight === "object" &&
    typeof (inFlight as { text?: unknown }).text === "string"
      ? {
          inFlightRun: {
            ...inFlight,
            text: redactToolPayloadText((inFlight as { text: string }).text),
          },
        }
      : {}),
  };
}
