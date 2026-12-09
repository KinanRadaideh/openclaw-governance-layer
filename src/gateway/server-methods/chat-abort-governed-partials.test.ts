// T47 R4 (2026-12-08): on a governance account's Chat conversation, OpenClaw's Stop saved a copy
// of the cut-off reply as a finished one, and the model then answered "what is 5+5?" with "10"
// and a new story. The governed turn's close ends such a turn instead.
import { afterEach, describe, expect, it, vi } from "vitest";

const append = vi.hoisted(() => vi.fn(async (_params: unknown) => ({ ok: true as const })));
vi.mock("./chat-transcript-persistence.js", () => ({ appendAssistantTranscriptMessage: append }));
vi.mock("../session-utils.js", () => ({
  loadSessionEntry: () => ({ cfg: {}, storePath: undefined, entry: { sessionId: "s-1" } }),
}));

import { noteChatAccountRun, resetChatAccountRuns } from "../../governance/chat-account-runs.js";
import { persistAbortedPartials } from "./chat-abort-runtime.js";

const context = { logGateway: { warn: vi.fn() } } as never;
const snapshot = (runId: string) => ({
  runId,
  sessionId: "s-1",
  agentId: "zebra-quill",
  text: "Here is a new tale. She had noticed",
  abortOrigin: "rpc" as const,
});

afterEach(() => {
  append.mockClear();
  resetChatAccountRuns();
});

describe("Stop's saved copy of a cut-off reply", () => {
  it("is not written for a governance account's Chat conversation", async () => {
    const conversation = "agent:zebra-quill:chat-usertest";
    noteChatAccountRun("run-1", { name: "UserTest", role: "user" }, Date.now(), [conversation]);

    await persistAbortedPartials({
      context,
      sessionKey: conversation,
      snapshots: [snapshot("run-1")],
    });

    expect(append).not.toHaveBeenCalled();
  });

  it("nothing else changes: any other conversation keeps OpenClaw's copy", async () => {
    await persistAbortedPartials({
      context,
      sessionKey: "agent:zebra-quill:main",
      snapshots: [snapshot("run-2")],
    });

    expect(append).toHaveBeenCalledTimes(1);
    expect(append.mock.calls[0]![0]).toMatchObject({
      message: "Here is a new tale. She had noticed",
      idempotencyKey: "run-2:assistant",
      abortMeta: { aborted: true, origin: "rpc", runId: "run-2" },
    });
  });
});
