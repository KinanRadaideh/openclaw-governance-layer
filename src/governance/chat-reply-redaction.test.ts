// A governance account's Chat conversation is shown with secrets hidden, as Talk shows it
// (T47 6k, 2026-12-03); every other conversation is unchanged.
import { beforeEach, describe, expect, it } from "vitest";
import { noteChatAccountRun, resetChatAccountRuns } from "./chat-account-runs.js";
import { redactChatHistoryResult, redactGovernedChatEvent } from "./chat-reply-redaction.js";

const MINE = "agent:zebra-quill:chat-usertest:d53deb2d";
const SECRET = "password=hunter2secret";
const text = (value: string) => ({ role: "assistant", content: [{ type: "text", text: value }] });

beforeEach(() => {
  resetChatAccountRuns();
  noteChatAccountRun("msg-1", { name: "UserTest", role: "user" }, Date.now(), [MINE]);
});

describe("live replies", () => {
  it("hides a secret in the whole reply so far, and has the page replace what it shows", () => {
    expect(
      redactGovernedChatEvent({
        runId: "msg-1",
        sessionKey: MINE,
        state: "delta",
        deltaText: "secret",
        message: text(`here: ${SECRET}`),
      }),
    ).toEqual({
      runId: "msg-1",
      sessionKey: MINE,
      state: "delta",
      deltaText: "here: password=***",
      replace: true,
      message: text("here: password=***"),
    });
    expect(
      redactGovernedChatEvent({ sessionKey: MINE, state: "final", message: text(SECRET) }),
    ).toEqual({ sessionKey: MINE, state: "final", message: text("password=***") });
  });

  it("leaves other conversations and events without a message as they are", () => {
    const other = { sessionKey: "agent:main:main", state: "final", message: text(SECRET) };
    expect(redactGovernedChatEvent(other)).toBe(other);
    const error = { sessionKey: MINE, state: "error", errorMessage: "boom" };
    expect(redactGovernedChatEvent(error)).toBe(error);
  });
});

describe("an opened conversation", () => {
  it("hides secrets in every message and in the answer still being written", () => {
    expect(
      redactChatHistoryResult({
        sessionKey: MINE,
        messages: [
          { role: "user", content: SECRET },
          text(`ok ${SECRET}`),
          { role: "tool", content: [{ type: "image", data: "abc" }] },
        ],
        inFlightRun: { runId: "msg-2", text: SECRET },
      }),
    ).toEqual({
      sessionKey: MINE,
      messages: [
        { role: "user", content: "password=***" },
        text("ok password=***"),
        { role: "tool", content: [{ type: "image", data: "abc" }] },
      ],
      inFlightRun: { runId: "msg-2", text: "password=***" },
    });
  });
});
