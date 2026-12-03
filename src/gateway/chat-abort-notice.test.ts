// The notice a stop carries to the Chat page: the kill switch and the governed time limit
// say why the reply stopped (T47 6l.8, 6l.9); a plain Stop says nothing more.
import { describe, expect, it, vi } from "vitest";
import { abortChatRunById, type ChatAbortOps } from "./chat-abort.js";
import { createChatRunState } from "./server-chat-state.js";

function createOps(runId: string, sessionKey: string, buffer?: string) {
  const broadcast = vi.fn();
  const chatRunState = createChatRunState();
  if (buffer !== undefined) {
    Object.assign(chatRunState.getOrCreate(runId), { buffer, deltaLastBroadcastText: buffer });
  }
  const now = Date.now();
  const entry = {
    controller: new AbortController(),
    sessionId: "sess-1",
    sessionKey,
    startedAtMs: now,
    expiresAtMs: now + 10_000,
  };
  const ops: ChatAbortOps = {
    chatAbortControllers: new Map([[runId, entry]]),
    chatRunState,
    removeChatRun: vi.fn(),
    agentRunSeq: new Map(),
    broadcast,
    nodeSendToSession: vi.fn(),
  };
  return { ops, broadcast };
}

describe("abortChatRunById notice", () => {
  it("says why the run stopped when the caller gives a notice (T47 6l.8)", () => {
    const runId = "run-kill-switch";
    const sessionKey = "agent:zebra-quill:chat-usertest";
    const { ops, broadcast } = createOps(runId, sessionKey, "Once upon");

    abortChatRunById(ops, {
      runId,
      sessionKey,
      stopReason: "governance-kill-switch",
      notice: "⚠️ The agent was stopped by the emergency kill switch.",
    });

    expect(broadcast.mock.calls[0]?.[1]).toMatchObject({
      state: "aborted",
      stopReason: "governance-kill-switch",
      errorMessage: "⚠️ The agent was stopped by the emergency kill switch.",
      message: { content: [{ type: "text", text: "Once upon" }] },
    });
  });

  it("adds no notice to a plain stop", () => {
    const { ops, broadcast } = createOps("run-plain-stop", "main");

    abortChatRunById(ops, { runId: "run-plain-stop", sessionKey: "main", stopReason: "user" });

    expect(broadcast).toHaveBeenCalled();
    expect(broadcast.mock.calls[0]?.[1]).not.toHaveProperty("errorMessage");
  });
});
