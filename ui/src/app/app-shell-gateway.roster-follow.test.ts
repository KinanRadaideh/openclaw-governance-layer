// @vitest-environment node
// T47-OWASP finding AE (VPS, 2026-12-13): Root assigned test1 to an account that had no agents.
// At the account's next sign-in the agent list was read again, main was no longer in it, and the
// picker moved to test1, but `/chat/main` stayed open, so "hi" went to main and was refused. When
// the picker moves off an agent the list no longer offers, an open chat on that agent now moves
// with it; any other page stays where it is, and a chat on another agent is left alone.
//
// Retest of 2026-12-13 (AE again, and AH): the list is not read again when Root takes an agent
// away from an account with the page open, nor when an old address such as `/chat/test1` is
// opened after a sign-in. In both the Gateway refuses the agent; that refusal now has the list
// read again, so the same move happens.
import { describe, expect, it, vi } from "vitest";
import {
  GOVERNANCE_AGENT_NOT_ASSIGNED,
  noteGatewayRequestError,
} from "../lib/governance-agent-signal.ts";
import { ShellGatewayOwner } from "./app-shell-gateway.ts";

function stubHost(opts: { routeId: string; activeSessionKey: string }) {
  const selection = {
    state: { selectedId: "main" as string | null },
    set: vi.fn((id: string) => {
      selection.state.selectedId = id;
    }),
  };
  const roster = { defaultId: "test1", mainKey: "main", agents: [{ id: "test1" }] };
  const host = {
    context: {
      gateway: { snapshot: { hello: null } },
      agents: {
        state: { agentsList: { defaultId: "main", agents: [{ id: "main" }] } },
        refreshList: vi.fn(async () => roster),
        invalidateFiles: vi.fn(),
      },
      agentIdentity: { invalidate: vi.fn(), ensure: vi.fn(async () => undefined) },
      agentSelection: selection,
    },
    routeState: { routeId: opts.routeId },
    activeSessionKey: opts.activeSessionKey,
    selectChatSession: vi.fn(),
    agentRosterRefreshTimer: null,
  };
  return { owner: new ShellGatewayOwner(host as never), host, selection };
}

describe("the open chat follows the picker off an agent the list no longer offers (AE)", () => {
  it("opens the new agent's conversation when the open chat was on the removed agent", async () => {
    const { owner, host, selection } = stubHost({
      routeId: "chat",
      activeSessionKey: "agent:main:chat-sectest1",
    });
    await owner.refreshAgentRoster();
    expect(selection.set).toHaveBeenCalledWith("test1");
    expect(host.selectChatSession).toHaveBeenCalledWith("agent:test1:main", "test1");
    owner.dispose();
  });

  it("leaves any other page where it is", async () => {
    const { owner, host, selection } = stubHost({
      routeId: "governance",
      activeSessionKey: "agent:main:chat-sectest1",
    });
    await owner.refreshAgentRoster();
    expect(selection.set).toHaveBeenCalledWith("test1");
    expect(host.selectChatSession).not.toHaveBeenCalled();
    owner.dispose();
  });

  it("reads the list again when the Gateway refuses the open chat's agent, and moves the chat", async () => {
    vi.useFakeTimers();
    try {
      const { owner, host, selection } = stubHost({
        routeId: "chat",
        activeSessionKey: "agent:main:chat-sectest1",
      });
      Object.assign(host, { syncSidebarWorkboard: vi.fn(), previousGatewayPhase: null });
      owner.synchronizeGateway({ phase: "disconnected", client: null, sessionKey: "" } as never);
      noteGatewayRequestError(new Error("anything else"));
      noteGatewayRequestError({ details: { reason: "something else" } });
      await vi.advanceTimersByTimeAsync(500);
      expect(host.context.agents.refreshList).not.toHaveBeenCalled();
      noteGatewayRequestError({ details: { reason: GOVERNANCE_AGENT_NOT_ASSIGNED } });
      await vi.advanceTimersByTimeAsync(500);
      expect(host.context.agents.refreshList).toHaveBeenCalledTimes(1);
      expect(selection.set).toHaveBeenCalledWith("test1");
      expect(host.selectChatSession).toHaveBeenCalledWith("agent:test1:main", "test1");
      owner.dispose();
      noteGatewayRequestError({ details: { reason: GOVERNANCE_AGENT_NOT_ASSIGNED } });
      await vi.advanceTimersByTimeAsync(500);
      expect(host.context.agents.refreshList).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves a chat on another agent alone", async () => {
    const { owner, host } = stubHost({ routeId: "chat", activeSessionKey: "agent:test1:main" });
    await owner.refreshAgentRoster();
    expect(host.selectChatSession).not.toHaveBeenCalled();
    owner.dispose();
  });
});
