// A Chat-page turn's result and Stop are in the ledger as Talk records them (T47 6k,
// 2026-12-03, Mohammad: "everything that applies to the talk in the governance page should also
// apply to the chat page"). The reply's length is recorded, never its words.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_ACTIONS } from "./admin-audit.js";
import { resetAgentGroupCacheForTests } from "./agent-group.js";
import { tailLedger } from "./audit-ledger.js";
import { noteChatAccountRun, noteChatCancel, resetChatAccountRuns } from "./chat-account-runs.js";
import { observeChatEvent, resetChatTurnResultsForTests } from "./chat-turn-results.js";
import { recordHostPrompt, resetHostPromptDuplicateGuardForTests } from "./host-prompt-audit.js";
import { resetLedgerKeyCacheForTests } from "./ledger-key.js";
import { lockAgent } from "./policy-store.js";
import { seedGroupWithAgents } from "./test-group.js";

const AGENT = "zebra-quill";
const CONVERSATION = `agent:${AGENT}:chat-usertest:d53deb2d`;
const USER = { name: "UserTest", role: "user" } as const;
let dir: string;
let group: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-chat-results-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  resetLedgerKeyCacheForTests();
  resetAgentGroupCacheForTests();
  resetChatAccountRuns();
  resetChatTurnResultsForTests();
  resetHostPromptDuplicateGuardForTests();
  group = await seedGroupWithAgents([AGENT]);
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  resetLedgerKeyCacheForTests();
  resetAgentGroupCacheForTests();
  await rm(dir, { recursive: true, force: true });
});

const RESULT_ACTIONS = new Set<string>([
  ADMIN_ACTIONS.agentPromptResult,
  ADMIN_ACTIONS.agentPromptCancel,
]);

async function resultEntries(expected: number) {
  let entries: Awaited<ReturnType<typeof tailLedger>> = [];
  await vi.waitFor(async () => {
    entries = (await tailLedger(group, 50)).filter((entry) =>
      RESULT_ACTIONS.has(entry.toolName ?? ""),
    );
    expect(entries.length).toBe(expected);
  });
  return entries.map((entry) => [entry.toolName, entry.actor, entry.decision, entry.resource]);
}

const reply = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });

describe("a Chat turn's result in the ledger", () => {
  beforeEach(() => {
    noteChatAccountRun("msg-1", USER, Date.now(), [CONVERSATION]);
  });

  it("records a delivered reply by its length, under the sender", async () => {
    observeChatEvent({
      runId: "msg-1",
      sessionKey: CONVERSATION,
      state: "final",
      message: reply("a secret reply"),
    });
    // The same run ending twice is recorded once.
    observeChatEvent({ runId: "msg-1", sessionKey: CONVERSATION, state: "final" });
    expect(await resultEntries(1)).toEqual([
      [ADMIN_ACTIONS.agentPromptResult, "UserTest", "allow", "reply delivered (14 chars)"],
    ]);
    const ledger = JSON.stringify(await tailLedger(group, 50));
    expect(ledger).not.toContain("a secret reply");
  });

  it("records a failure with its reason", async () => {
    observeChatEvent({
      runId: "msg-1",
      sessionKey: CONVERSATION,
      state: "error",
      errorMessage: "provider unavailable",
    });
    expect(await resultEntries(1)).toEqual([
      [ADMIN_ACTIONS.agentPromptResult, "UserTest", "deny", "run failed: provider unavailable"],
    ]);
  });

  it("records who pressed Stop, then the stopped run", async () => {
    noteChatCancel(CONVERSATION, { name: "Admin1", role: "administrator" });
    observeChatEvent({
      runId: "msg-1",
      sessionKey: CONVERSATION,
      state: "aborted",
      message: reply("part"),
    });
    expect(await resultEntries(2)).toEqual([
      [ADMIN_ACTIONS.agentPromptCancel, "Admin1", "allow", "prompt cancelled"],
      [ADMIN_ACTIONS.agentPromptResult, "UserTest", "deny", "run cancelled after 4 chars"],
    ]);
  });

  it("records a run the kill switch stopped", async () => {
    await lockAgent(group, AGENT);
    observeChatEvent({ runId: "msg-1", sessionKey: CONVERSATION, state: "aborted" });
    expect(await resultEntries(1)).toEqual([
      [
        ADMIN_ACTIONS.agentPromptResult,
        "UserTest",
        "deny",
        "run stopped by the kill switch after 0 chars",
      ],
    ]);
  });

  it("records a run its time limit stopped as Talk does, not as a cancel (T47 6l.9)", async () => {
    observeChatEvent({
      runId: "msg-1",
      sessionKey: CONVERSATION,
      state: "aborted",
      stopReason: "timeout",
      message: reply("part"),
    });
    expect(await resultEntries(1)).toEqual([
      [ADMIN_ACTIONS.agentPromptResult, "UserTest", "deny", "run timeout after 4 chars"],
    ]);
  });

  it("records nothing for a conversation no governance account sent in, or a turn still running", async () => {
    observeChatEvent({ runId: "x", sessionKey: `agent:${AGENT}:main`, state: "final" });
    observeChatEvent({ runId: "y", sessionKey: CONVERSATION, state: "delta" });
    observeChatEvent({ runId: "msg-1", sessionKey: CONVERSATION, state: "final" });
    expect(await resultEntries(1)).toEqual([
      [ADMIN_ACTIONS.agentPromptResult, "UserTest", "allow", "reply delivered (0 chars)"],
    ]);
  });
});

// T47 6i.2 (2026-12-10, finding W): Admin1 locked zebra-quill within 5 s of UserTest's
// "write a long story, 5000 words. take your time"; the ledger had #2990 "run stopped by the
// kill switch after 0 chars" and no prompt entry, because a Chat prompt is recorded when its
// turn starts and the lock stopped the run before that.
describe("a Chat prompt stopped before its turn started", () => {
  const STORY = "write a long story, 5000 words. take your time";
  const TRAIL = new Set<string>([ADMIN_ACTIONS.agentPrompt, ADMIN_ACTIONS.agentPromptResult]);

  async function trail(expected: number) {
    let entries: Awaited<ReturnType<typeof tailLedger>> = [];
    await vi.waitFor(async () => {
      entries = (await tailLedger(group, 50)).filter((entry) => TRAIL.has(entry.toolName ?? ""));
      expect(entries.length).toBe(expected);
    });
    return entries.map((entry) => [entry.toolName, entry.actor, entry.resource]);
  }

  it("records what was asked, then that the kill switch stopped it", async () => {
    noteChatAccountRun("msg-w", USER, Date.now(), [CONVERSATION], [], STORY);
    await lockAgent(group, AGENT);
    observeChatEvent({ runId: "msg-w", sessionKey: CONVERSATION, state: "aborted" });
    expect(await trail(2)).toEqual([
      [ADMIN_ACTIONS.agentPrompt, "UserTest", `prompt via webchat: ${STORY}`],
      [ADMIN_ACTIONS.agentPromptResult, "UserTest", "run stopped by the kill switch after 0 chars"],
    ]);
  });

  it("writes no second prompt entry for a turn that recorded its own", async () => {
    noteChatAccountRun("msg-w", USER, Date.now(), [CONVERSATION], [], STORY);
    // The turn starts and records the prompt, reading the gate's note.
    await recordHostPrompt({
      agentId: AGENT,
      message: STORY,
      channel: "webchat",
      runId: "msg-w",
      sessionKey: CONVERSATION,
    });
    observeChatEvent({
      runId: "msg-w",
      sessionKey: CONVERSATION,
      state: "final",
      message: reply("a story"),
    });
    expect(await trail(2)).toEqual([
      [ADMIN_ACTIONS.agentPrompt, "UserTest", `prompt via webchat: ${STORY}`],
      [ADMIN_ACTIONS.agentPromptResult, "UserTest", "reply delivered (7 chars)"],
    ]);
  });

  it("changes nothing when the gate noted no message text", async () => {
    noteChatAccountRun("msg-n", USER, Date.now(), [CONVERSATION]);
    observeChatEvent({ runId: "msg-n", sessionKey: CONVERSATION, state: "aborted" });
    expect(await trail(1)).toEqual([
      [ADMIN_ACTIONS.agentPromptResult, "UserTest", "run cancelled after 0 chars"],
    ]);
  });
});
