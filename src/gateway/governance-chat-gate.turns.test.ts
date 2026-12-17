// Every Chat-page request that runs an agent turn is judged as a message (QA 2026-12-17, finding
// 464). Three more requests than `chat.send`, `sessions.send`, `agent` and a new chat's first
// message run a turn through the `chat.send` handler: `sessions.steer` (the Chat page's own
// `/redirect`), an accepted suggestion (`session.suggestions.resolve` with `send` or `queue`),
// and a voice consult (`talk.client.toolCall`). Before the fix the Chat gate did not count them
// as turns, so they skipped the locked-agent refusal, the prompt limits, the account note, the
// attachment type check and the activity time. Kept apart from `governance-chat-gate.test.ts`,
// which sits at the test-file line limit.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { resetChatAccountRuns, takeChatAccountRun } from "../governance/chat-account-runs.js";
import { lockedPromptRefusal } from "../governance/lockdown-wording.js";
import { lockAgent } from "../governance/policy-store.js";
import { issueSession } from "../governance/session-tokens.js";
import { seedGroupWithAgents } from "../governance/test-group.js";
import { type GovernedChatClient, governChatRequest } from "./governance-chat-gate.js";

const cfg = {} as OpenClawConfig;
let dir: string;
let groupId: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-chat-gate-turns-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  groupId = await seedGroupWithAgents(["agent-a", "agent-b"]);
  resetChatAccountRuns();
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  await rm(dir, { recursive: true, force: true });
});

async function signedInUser(): Promise<string> {
  const session = await issueSession({
    id: "user-user",
    username: "UserTest",
    role: "user",
    assignedAgents: ["agent-a"],
    groupId,
  });
  return session.token;
}

function browser(token: string): GovernedChatClient {
  return { connect: { client: { id: "openclaw-control-ui" } }, governanceSessionToken: token };
}

const own = (agentId: string) => `agent:${agentId}:chat-usertest`;
const send = (sessionKey: string, runId: string) => ({
  sessionKey,
  message: "hello",
  idempotencyKey: runId,
});

async function refusalOf(method: string, params: unknown, token: string) {
  const outcome = await governChatRequest({
    method,
    params,
    client: browser(token),
    getConfig: () => cfg,
  });
  return outcome && "error" in outcome ? outcome.error.message : undefined;
}

describe("the other requests that run a turn (finding 464)", () => {
  it("refuses a redirect, an accepted suggestion and a voice consult to a locked agent", async () => {
    await lockAgent(groupId, "agent-a");
    const token = await signedInUser();
    const key = own("agent-a");
    for (const [method, params] of [
      ["sessions.steer", send(key, "run-steer")],
      ["session.suggestions.resolve", { sessionKey: key, id: "s1", resolution: "send" }],
      ["session.suggestions.resolve", { sessionKey: key, id: "s2", resolution: "queue" }],
      ["talk.client.toolCall", { sessionKey: key, callId: "c1", name: "consult", args: {} }],
    ] as const) {
      expect([method, await refusalOf(method, params, token)]).toEqual([
        method,
        lockedPromptRefusal("agent-a"),
      ]);
    }
    // Nothing else changes: dismissing a suggestion runs nothing, and is not refused.
    expect(
      await refusalOf(
        "session.suggestions.resolve",
        { sessionKey: key, id: "s3", resolution: "dismiss" },
        token,
      ),
    ).toBeUndefined();
  });

  it("notes a redirect under the account, as any other message", async () => {
    const token = await signedInUser();
    expect(
      await governChatRequest({
        method: "sessions.steer",
        params: send(own("agent-a"), "run-steer-2"),
        client: browser(token),
        getConfig: () => cfg,
      }),
    ).toBeUndefined();
    expect(takeChatAccountRun("run-steer-2")).toEqual({ name: "UserTest", role: "user" });
  });
});
