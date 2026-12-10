// A cancelled dashboard task came back in the User's next message (QA of 2026-10-07).
//
// Upstream merges a transcript's trailing user turn into the next prompt
// (`mergeOrphanedTrailingUserPrompt`), and its own `chat.abort` closes an aborted turn
// only when some reply had streamed (`persistAbortedPartials`). A governance task
// stopped before any reply left the user turn as the leaf, so admin1's cancel was
// undone by user1's next, unrelated message. The stopped turn is now closed the way
// `chat.abort` closes one, so there is nothing for the next prompt to absorb.
import { describe, expect, it, vi } from "vitest";
import {
  closeStoppedGovernanceTurn,
  replayedMessageRole,
  type StoppedTurnDeps,
} from "./governance-stopped-turn.js";

function deps(newestRole: "user" | "assistant" | undefined): StoppedTurnDeps & {
  append: ReturnType<typeof vi.fn>;
} {
  const append = vi.fn(async () => ({ ok: true as const }));
  return {
    append,
    loadSession: () => ({
      cfg: {} as never,
      storePath: "/tmp/sessions.json",
      sessionId: "session-1",
    }),
    newestMessageRole: async () => newestRole,
    appendAssistant: append,
    sleep: async () => {},
  };
}

const stopped = {
  agentId: "main",
  sessionKey: "agent:main:governance:user1",
  runId: "run-1",
  replySoFar: "",
};

describe("a stopped governance task leaves no user turn for the next prompt to absorb", () => {
  it("closes a user turn the run never answered", async () => {
    const d = deps("user");

    await closeStoppedGovernanceTurn(stopped, d);

    expect(d.append).toHaveBeenCalledTimes(1);
    expect(d.append.mock.calls[0]![0]).toMatchObject({
      sessionKey: "agent:main:governance:user1",
      sessionId: "session-1",
      agentId: "main",
      message: "(This request was stopped before it finished.)",
      idempotencyKey: "run-1:assistant",
      abortMeta: { aborted: true, origin: "rpc", runId: "run-1" },
    });
  });

  it("keeps whatever reply had already streamed, as chat.abort does", async () => {
    const d = deps("user");

    await closeStoppedGovernanceTurn({ ...stopped, replySoFar: "Counting files: 12" }, d);

    expect(d.append.mock.calls[0]![0]).toMatchObject({ message: "Counting files: 12" });
  });

  it.each([["assistant" as const], [undefined]])(
    "writes nothing when the newest message is %s",
    async (role) => {
      // The runner already closed the turn, or there is no transcript: adding a second
      // assistant turn would put words in the agent's mouth for nothing.
      const d = deps(role);

      await closeStoppedGovernanceTurn(stopped, d);

      expect(d.append).not.toHaveBeenCalled();
    },
  );

  // T47 R4 after `b2d78af` (2026-12-08): the close copied the 1734 characters of a story the
  // lock cut mid-sentence; the model read a reply it still owed and answered "what is 4+4?"
  // with "8" and a new story, and the page showed the cut text twice.
  it("says the request was stopped, not a copy, when the cut-off reply is already saved", async () => {
    const d = { ...deps("user"), cutReplySaved: async () => true };

    await closeStoppedGovernanceTurn({ ...stopped, replySoFar: "Once upon a time, she had" }, d);

    expect(d.append.mock.calls[0]![0]).toMatchObject({
      message: "(This request was stopped before it finished.)",
      abortMeta: { aborted: true, origin: "rpc", runId: "run-1" },
    });
  });

  it("nothing else changes: with no cut-off reply saved, the streamed reply is kept", async () => {
    const d = { ...deps("user"), cutReplySaved: async () => false };

    await closeStoppedGovernanceTurn({ ...stopped, replySoFar: "Counting files: 12" }, d);

    expect(d.append.mock.calls[0]![0]).toMatchObject({ message: "Counting files: 12" });
  });

  // T47 R4 on `8a94c6b` (2026-12-09): the Chat turn settled before the runner saved its cut-off
  // reply, so the close found none, saved a copy one row after the runner's, and "what is 2+2?"
  // was answered "4" and then a new story.
  it("waits for the runner's save of the cut-off reply, then says the request was stopped", async () => {
    let looks = 0;
    const sleep = vi.fn(async () => {});
    const d = {
      ...deps("user"),
      sleep,
      cutReplySaved: async () => ++looks >= 4,
    };

    await closeStoppedGovernanceTurn({ ...stopped, replySoFar: "Here is a new tale. She had" }, d);

    expect(sleep).toHaveBeenCalledTimes(3);
    expect(d.append).toHaveBeenCalledTimes(1);
    expect(d.append.mock.calls[0]![0]).toMatchObject({
      message: "(This request was stopped before it finished.)",
    });
  });

  it("stops waiting after five seconds and keeps the streamed reply, as before", async () => {
    const sleep = vi.fn(async (_ms: number) => {});
    const d = { ...deps("user"), sleep, cutReplySaved: async () => false };

    await closeStoppedGovernanceTurn({ ...stopped, replySoFar: "Counting files: 12" }, d);

    const waitedMs = sleep.mock.calls.reduce((total, [ms]) => total + ms, 0);
    expect(waitedMs).toBe(5000);
    expect(d.append.mock.calls[0]![0]).toMatchObject({ message: "Counting files: 12" });
  });

  it("writes nothing when the runner finishes the reply while the close waits", async () => {
    let looks = 0;
    const d = {
      ...deps("user"),
      newestMessageRole: async () => (++looks > 2 ? ("assistant" as const) : ("user" as const)),
      cutReplySaved: async () => false,
    };

    await closeStoppedGovernanceTurn({ ...stopped, replySoFar: "Once upon a time" }, d);

    expect(d.append).not.toHaveBeenCalled();
  });

  it("does not wait when nothing had streamed", async () => {
    const sleep = vi.fn(async () => {});
    const cutReplySaved = vi.fn(async () => false);
    const d = { ...deps("user"), sleep, cutReplySaved };

    await closeStoppedGovernanceTurn(stopped, d);

    expect(cutReplySaved).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
    expect(d.append.mock.calls[0]![0]).toMatchObject({
      message: "(This request was stopped before it finished.)",
    });
  });

  it("never throws: the task is already stopped, and its result must still be reported", async () => {
    const d = deps("user");
    d.append.mockRejectedValueOnce(new Error("disk full"));

    await expect(closeStoppedGovernanceTurn(stopped, d)).resolves.toBe(false);
  });
});

// T47 retest of finding B (2026-12-08): a lock-down cut a story at 2389 characters, and
// "run hostname" then ran the command and wrote a new story. The runner had saved the
// cut-off reply with stopReason "aborted", so the newest message was an assistant turn
// and nothing was closed; but the replay drops that turn, and the request was the last
// thing the model read before "run hostname".
describe("which messages close a request when the model reads the transcript back", () => {
  const event = (message: Record<string, unknown>) => ({ message });

  it.each([["aborted"], ["error"]])(
    "a reply saved with stopReason %s is not read back, so it closes nothing",
    (stopReason) => {
      expect(
        replayedMessageRole(event({ role: "assistant", stopReason, content: "Once upon" })),
      ).toBeUndefined();
    },
  );

  it("a tool result is skipped, so the assistant turn it answers decides", () => {
    expect(replayedMessageRole(event({ role: "toolResult", toolCallId: "t1" }))).toBeUndefined();
  });

  it.each([
    [{ role: "assistant", stopReason: "stop" }, "assistant"],
    [{ role: "assistant", stopReason: "toolUse" }, "assistant"],
    [{ role: "assistant" }, "assistant"],
    [{ role: "user", content: "write a story" }, "user"],
  ])("nothing else changes: %o reads as %s", (message, role) => {
    expect(replayedMessageRole(event(message))).toBe(role);
  });

  it("a row that is not a message has no role", () => {
    expect(replayedMessageRole({ type: "model_change" })).toBeUndefined();
  });
});
