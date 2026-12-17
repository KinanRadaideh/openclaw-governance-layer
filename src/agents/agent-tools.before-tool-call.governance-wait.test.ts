// L41: OpenClaw's Chat page cannot be sent a channel notice, so a governance escalation
// tells the pages watching the run where its question waits, through the lifecycle events
// OpenClaw's own exec approvals already use ("waiting-approval", "approval-resolved").
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GOVERNANCE_APPROVAL_PLUGIN_ID } from "../governance/approval-origin.js";
import { governanceApprovalWaitNotice } from "../governance/approval-wait-notice.js";
import { onAgentEvent } from "../infra/agent-events.js";
import { resolveBeforeToolCallApprovalOutcome } from "./agent-tools.before-tool-call.approval.js";
import { callGatewayTool } from "./tools/gateway.js";

vi.mock("./tools/gateway.js", () => ({ callGatewayTool: vi.fn() }));

const mockCallGateway = vi.mocked(callGatewayTool);
const RUN_ID = "run-l41";

// A Chat page turn: the Control UI's own channel, which answers approvals itself.
const chatPageRun = {
  agentId: "main",
  runId: RUN_ID,
  sessionKey: "agent:main:chat-usertest",
  sessionId: "session-l41",
  trigger: "user",
  turnSourceChannel: "webchat",
};

let seen: Array<Record<string, unknown>>;
let stopListening: () => void;

beforeEach(() => {
  mockCallGateway.mockReset();
  seen = [];
  stopListening = onAgentEvent((evt) => {
    if (evt.runId === RUN_ID && evt.stream === "lifecycle") {
      seen.push(evt.data);
    }
  });
});

afterEach(() => {
  stopListening();
});

async function escalate(pluginId: string, wait: () => Promise<unknown>) {
  mockCallGateway.mockResolvedValueOnce({ id: "approval-l41", status: "accepted" });
  mockCallGateway.mockImplementationOnce(wait as never);
  return await resolveBeforeToolCallApprovalOutcome({
    result: {
      requireApproval: {
        pluginId,
        title: "Governance: unlisted path",
        description: "Agent wants to read /etc/hostname",
        timeoutMs: 5 * 60_000,
      },
    },
    toolName: "read",
    toolCallId: "call-l41",
    ctx: chatPageRun,
    baseParams: { path: "/etc/hostname" },
  });
}

describe("a governance escalation's wait, on the run's Chat page (L41)", () => {
  it("says where the question waits while it waits, and that the wait ended after", async () => {
    let seenWhileWaiting: Array<Record<string, unknown>> = [];
    const outcome = await escalate(GOVERNANCE_APPROVAL_PLUGIN_ID, async () => {
      seenWhileWaiting = [...seen];
      return { id: "approval-l41", decision: "deny" };
    });
    const waiting = {
      phase: "waiting-approval",
      approvalId: "approval-l41",
      toolCallId: "call-l41",
      notice: governanceApprovalWaitNotice(5 * 60_000),
    };
    expect(seenWhileWaiting).toEqual([waiting]);
    expect(seen).toEqual([
      waiting,
      { phase: "approval-resolved", approvalId: "approval-l41", toolCallId: "call-l41" },
    ]);
    expect(outcome).toMatchObject({ blocked: true, deniedReason: "plugin-approval" });
  });

  it("names the dashboard, who answers, and when it is refused", () => {
    expect(governanceApprovalWaitNotice(5 * 60_000)).toBe(
      "Waiting for approval on the governance dashboard. An administrator or a user the agent " +
        "is assigned to answers it there. If nobody answers within about 5 minutes, it is refused.",
    );
    expect(governanceApprovalWaitNotice(30_000)).toContain("within about 1 minute,");
  });

  it("ends the wait on the page when the wait itself fails", async () => {
    const outcome = await escalate(GOVERNANCE_APPROVAL_PLUGIN_ID, async () => {
      throw new Error("gateway closed");
    });
    expect(seen.map((data) => data.phase)).toEqual(["waiting-approval", "approval-resolved"]);
    expect(outcome).toMatchObject({ blocked: true });
  });

  it("lets an allowed escalation run exactly as before", async () => {
    const outcome = await escalate(GOVERNANCE_APPROVAL_PLUGIN_ID, async () => ({
      id: "approval-l41",
      decision: "allow-once",
    }));
    expect(outcome).toMatchObject({ blocked: false, params: { path: "/etc/hostname" } });
  });

  it("sends nothing for another plugin's approval (nothing else changes)", async () => {
    const outcome = await escalate("some-other-plugin", async () => ({
      id: "approval-l41",
      decision: "deny",
    }));
    expect(seen).toEqual([]);
    expect(outcome).toMatchObject({ blocked: true, deniedReason: "plugin-approval" });
    expect(mockCallGateway.mock.calls.map(([method]) => method)).toEqual([
      "plugin.approval.request",
      "plugin.approval.waitDecision",
    ]);
  });

  it("sends nothing when the call has no run to attach it to", async () => {
    mockCallGateway.mockResolvedValueOnce({ id: "approval-l41", status: "accepted" });
    mockCallGateway.mockResolvedValueOnce({ id: "approval-l41", decision: "deny" });
    const events: unknown[] = [];
    const stop = onAgentEvent((evt) => events.push(evt));
    try {
      await resolveBeforeToolCallApprovalOutcome({
        result: {
          requireApproval: {
            pluginId: GOVERNANCE_APPROVAL_PLUGIN_ID,
            title: "t",
            description: "d",
          },
        },
        toolName: "read",
        ctx: { ...chatPageRun, runId: undefined },
        baseParams: {},
      });
    } finally {
      stop();
    }
    expect(events).toEqual([]);
  });
});
