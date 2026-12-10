import { describe, expect, it } from "vitest";
import { normalizeAssistantReplayContent } from "./embedded-agent-runner/replay-history.js";
import type { AgentMessage } from "./runtime/index.js";
import { STOPPED_REQUEST_MARK } from "./stopped-turn-replay.js";
import { transformTransportMessages } from "./transport-message-transform.js";

const zeroUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function user(content: string | unknown[]): AgentMessage {
  return { role: "user", content, timestamp: 1 } as unknown as AgentMessage;
}

function reply(text: string, stopReason = "stop"): AgentMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: "kimi",
    model: "kimi-code",
    usage: { ...zeroUsage, input: 900, output: 400, totalTokens: 1300 },
    stopReason,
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

const CLOSE = "(This request was stopped before it finished.)";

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

const send = (history: AgentMessage[], next: string) =>
  transformTransportMessages(
    [...normalizeAssistantReplayContent(history), user(next)] as never,
    kimi,
  ) as unknown as AgentMessage[];

describe("the model reads a stopped request as stopped (T47 finding B)", () => {
  it("marks the stopped story request as cancelled, so the next message is answered alone", () => {
    const sent = send(
      [
        user("write a long story, 2000 words"),
        reply("The Apartment. The woman who lived in it was named Sarah, or she", "aborted"),
        gatewayRow(CLOSE, { aborted: true }),
      ],
      "what is 2+2?",
    );
    // Before the sixth-cause fix the model was sent the two requests back to back, unmarked.
    expect(texts(sent)).toEqual([
      `write a long story, 2000 words\n\n${STOPPED_REQUEST_MARK}`,
      "what is 2+2?",
    ]);
  });

  it("gives the model no sentence of its own about being stopped to copy (retest on fe83569)", () => {
    // "hi" on the VPS: every earlier long story had been stopped, and the assistant-voiced note
    // of 1077e10 was answered back, word for word, to the next "write a long story".
    const sent = send(
      [
        user("write a long story, 5000 words. take your time"),
        gatewayRow(CLOSE, { aborted: true }),
        user("write a 200-word story"),
        reply("The old man kept keys in a shoebox under his bed."),
        user("write a long story, 2000 words"),
        reply("Once upon", "aborted"),
        gatewayRow("Once upon", { aborted: true }),
      ],
      "write a long story, 2000 words",
    );
    const assistantText = texts(sent.filter((message) => message.role === "assistant")).join(" ");
    expect(assistantText).toBe("The old man kept keys in a shoebox under his bed.");
    expect(texts(sent)).toEqual([
      `write a long story, 5000 words. take your time\n\n${STOPPED_REQUEST_MARK}`,
      "write a 200-word story",
      "The old man kept keys in a shoebox under his bed.",
      `write a long story, 2000 words\n\n${STOPPED_REQUEST_MARK}`,
      "write a long story, 2000 words",
    ]);
  });

  it("marks a request sent with a file the same way, and only once on a second pass", () => {
    const once = normalizeAssistantReplayContent([
      user([
        { type: "text", text: "summarise this" },
        { type: "image", data: "AAAA", mimeType: "image/png" },
      ]),
      gatewayRow(CLOSE, { aborted: true }),
    ]);
    expect(once).toHaveLength(1);
    expect((once[0] as unknown as { content: unknown[] }).content).toEqual([
      { type: "text", text: "summarise this" },
      { type: "image", data: "AAAA", mimeType: "image/png" },
      { type: "text", text: STOPPED_REQUEST_MARK },
    ]);
    expect(normalizeAssistantReplayContent(once)).toBe(once);
  });

  it("changes nothing else: other Gateway-written rows still just stay out of the replay", () => {
    const replayed = normalizeAssistantReplayContent([
      user("hello"),
      gatewayRow("an injected note"),
      gatewayRow("not really stopped", { aborted: false }),
      { ...gatewayRow("channel mirror"), model: "delivery-mirror" } as unknown as AgentMessage,
    ]);
    expect(texts(replayed)).toEqual(["hello"]);
  });

  it("changes nothing for a history with no stopped turn", () => {
    const history = [user("what is 2+2?"), reply("4")];
    expect(normalizeAssistantReplayContent(history)).toBe(history);
  });
});
