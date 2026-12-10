import { describe, expect, it } from "vitest";
import { normalizeAssistantReplayContent } from "./embedded-agent-runner/replay-history.js";
import type { AgentMessage } from "./runtime/index.js";
import { STOPPED_TURN_REPLAY_TEXT, stoppedTurnReplayNote } from "./stopped-turn-replay.js";
import { transformTransportMessages } from "./transport-message-transform.js";

const zeroUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function user(text: string): AgentMessage {
  return { role: "user", content: text, timestamp: 1 } as unknown as AgentMessage;
}

/** The runner's save of a reply cut off mid-stream. */
function cutReply(text: string): AgentMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: "kimi",
    model: "kimi-code",
    usage: { ...zeroUsage, input: 900, output: 400, totalTokens: 1300 },
    stopReason: "aborted",
    timestamp: 2,
  } as unknown as AgentMessage;
}

/** A Gateway-written row, the shape `appendInjectedAssistantMessageToTranscript` saves. */
function gatewayRow(text: string, abort?: { aborted: boolean }): AgentMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    stopReason: "stop",
    usage: zeroUsage,
    api: "openai-responses",
    provider: "openclaw",
    model: "gateway-injected",
    idempotencyKey: "run-1:assistant",
    ...(abort ? { openclawAbort: { ...abort, origin: "rpc", runId: "run-1" } } : {}),
    timestamp: 3,
  } as unknown as AgentMessage;
}

function texts(messages: AgentMessage[]): string[] {
  return messages.map((message) => {
    const content = (message as { content: unknown }).content;
    return typeof content === "string"
      ? content
      : (content as Array<{ text?: string }>).map((block) => block.text ?? "").join("");
  });
}

const kimi = {
  api: "openai-completions",
  provider: "kimi",
  id: "kimi-code",
} as unknown as Parameters<typeof transformTransportMessages>[1];

describe("the model reads a stopped turn as stopped (T47 finding B, sixth cause)", () => {
  it("replays the governance close of a stopped story as a note, so the next message is not answered with the story", () => {
    const history = [
      user("write a long story, 2000 words"),
      cutReply("The Apartment. The woman who lived in it was named Sarah, or she"),
      gatewayRow("(This request was stopped before it finished.)", { aborted: true }),
    ];
    const replayed = normalizeAssistantReplayContent(history);
    const sent = transformTransportMessages(
      [...replayed, user("what is 2+2?")] as never,
      kimi,
    ) as unknown as AgentMessage[];
    // Before the fix the model was sent the two requests back to back.
    expect(texts(sent)).toEqual([
      "write a long story, 2000 words",
      STOPPED_TURN_REPLAY_TEXT,
      "what is 2+2?",
    ]);
    expect(sent.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
  });

  it("replays upstream Stop's copy of the cut reply as the same note, not the half story", () => {
    const replayed = normalizeAssistantReplayContent([
      user("write a long story"),
      cutReply("Once upon a time"),
      gatewayRow("Once upon a time", { aborted: true }),
    ]);
    const sent = transformTransportMessages(replayed as never, kimi) as unknown as AgentMessage[];
    expect(texts(sent)).toEqual(["write a long story", STOPPED_TURN_REPLAY_TEXT]);
  });

  it("keeps the note on a second replay pass, and drops the Gateway markers from it", () => {
    const once = normalizeAssistantReplayContent([
      user("write a long story"),
      gatewayRow("(This request was stopped before it finished.)", { aborted: true }),
    ]);
    expect(normalizeAssistantReplayContent(once)).toBe(once);
    const note = once[1] as unknown as Record<string, unknown>;
    expect(note.openclawAbort).toBeUndefined();
    expect(note.idempotencyKey).toBeUndefined();
    expect(note.model).toBe("stopped-turn-note");
    expect(note.stopReason).toBe("stop");
  });

  it("changes nothing else: other Gateway-written rows still stay out of the replay", () => {
    const replayed = normalizeAssistantReplayContent([
      user("hello"),
      gatewayRow("an injected note"),
      gatewayRow("not really stopped", { aborted: false }),
      { ...gatewayRow("channel mirror"), model: "delivery-mirror" } as unknown as AgentMessage,
    ]);
    expect(texts(replayed)).toEqual(["hello"]);
    expect(stoppedTurnReplayNote(user("hello"))).toBeUndefined();
  });

  it("changes nothing for a history with no stopped turn", () => {
    const history = [
      user("what is 2+2?"),
      { ...cutReply("4"), stopReason: "stop" } as unknown as AgentMessage,
    ];
    expect(normalizeAssistantReplayContent(history)).toBe(history);
  });
});
