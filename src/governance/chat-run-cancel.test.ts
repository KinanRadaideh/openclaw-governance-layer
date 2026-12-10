// Cancel for a Chat-page task (T47 finding X, 2026-12-10): the rules beyond the route's tests.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { noteChatAccountRun, resetChatAccountRuns, takeChatCancel } from "./chat-account-runs.js";
import {
  cancelChatRun,
  clearChatRunCanceller,
  registerChatRunCanceller,
} from "./chat-run-cancel.js";

const CONVERSATION = "agent:zebra-quill:chat-usertest:d53deb2d";
const ADMIN = { name: "Admin1", role: "administrator" } as const;
let stops = 0;
let stopWorks = true;

beforeEach(() => {
  stops = 0;
  stopWorks = true;
  resetChatAccountRuns();
  noteChatAccountRun("run-1", { name: "UserTest", role: "user" }, Date.now(), [CONVERSATION]);
  registerChatRunCanceller({
    find: async (runId) =>
      runId === "run-1" ? { agentId: "zebra-quill", sessionKey: CONVERSATION } : undefined,
    stop: async () => {
      stops += 1;
      return stopWorks;
    },
  });
});

afterEach(() => {
  clearChatRunCanceller();
  resetChatAccountRuns();
});

const ask = (overrides: Partial<Parameters<typeof cancelChatRun>[0]> = {}) =>
  cancelChatRun({
    runId: "run-1",
    by: ADMIN,
    mayCancelOthers: true,
    groupAgentIds: ["zebra-quill"],
    ...overrides,
  });

describe("cancelChatRun", () => {
  it("stops a governance account's Chat task and notes who pressed", async () => {
    expect(await ask()).toEqual({ cancelled: true, agentId: "zebra-quill" });
    expect(stops).toBe(1);
    expect(takeChatCancel(CONVERSATION)).toEqual(ADMIN);
  });

  it("finds nothing on another organisation's agent, or with no canceller", async () => {
    expect(await ask({ groupAgentIds: ["test1"] })).toEqual({
      cancelled: false,
      reason: "not-found",
    });
    clearChatRunCanceller();
    expect(await ask()).toEqual({ cancelled: false, reason: "not-found" });
    expect(stops).toBe(0);
  });

  it("finds nothing in a conversation no governance account sent in", async () => {
    resetChatAccountRuns();
    expect(await ask()).toEqual({ cancelled: false, reason: "not-found" });
    expect(stops).toBe(0);
  });

  it("matches the sender's name however it is cased, for a User", async () => {
    expect(
      await ask({ by: { name: "usertest", role: "user" }, mayCancelOthers: false }),
    ).toMatchObject({ cancelled: true });
  });

  it("forgets who pressed when the task had already ended", async () => {
    stopWorks = false;
    expect(await ask()).toEqual({ cancelled: false, reason: "not-found" });
    expect(takeChatCancel(CONVERSATION)).toBeUndefined();
  });
});
