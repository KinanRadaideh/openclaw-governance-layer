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
//
// Retest on 655ad47 (2026-12-14): the picker moved to Zebra Quill but `/chat/test1` stayed open.
// The real picker reconciles itself to the default the moment the new list is published, so the
// shell's "is the picker still on the removed agent" check was already false. The first version
// of these tests used a stand-in picker that does not reconcile; they now use the real one.
import { describe, expect, it, vi } from "vitest";
import type { AgentsListResult } from "../api/types.ts";
import {
  GOVERNANCE_AGENT_NOT_ASSIGNED,
  noteGatewayRequestError,
} from "../lib/governance-agent-signal.ts";
import { createAgentSelectionCapability } from "./agent-selection.ts";
import { ShellGatewayOwner } from "./app-shell-gateway.ts";

function list(defaultId: string, ids: string[]): AgentsListResult {
  return {
    defaultId,
    mainKey: "main",
    scope: "per-sender",
    agents: ids.map((id) => ({ id })),
  } as unknown as AgentsListResult;
}

function stubHost(opts: {
  routeId: string;
  activeSessionKey: string;
  before: AgentsListResult;
  after: AgentsListResult;
  assistantAgentId?: string;
  selected?: string;
}) {
  const listeners = new Set<() => void>();
  const agents = {
    state: { agentsList: opts.before as AgentsListResult | null },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // As the real agents capability does: publish the new list, then return it.
    refreshList: vi.fn(async () => {
      agents.state.agentsList = opts.after;
      for (const listener of listeners) {
        listener();
      }
      return opts.after;
    }),
    invalidateFiles: vi.fn(),
  };
  const gateway = {
    snapshot: { assistantAgentId: opts.assistantAgentId ?? opts.before.defaultId },
    subscribe: () => () => undefined,
  };
  const selection = createAgentSelectionCapability(gateway, agents);
  if (opts.selected) {
    selection.set(opts.selected);
  }
  const host = {
    context: {
      gateway: { snapshot: { hello: null } },
      agents,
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

const signIn = {
  before: list("main", ["main"]),
  after: list("test1", ["test1"]),
};

describe("the open chat follows the picker off an agent the list no longer offers (AE)", () => {
  it("opens the new agent's conversation when the open chat was on the removed agent", async () => {
    const { owner, host, selection } = stubHost({
      routeId: "chat",
      activeSessionKey: "agent:main:chat-sectest1",
      ...signIn,
    });
    await owner.refreshAgentRoster();
    expect(selection.state.selectedId).toBe("test1");
    expect(host.selectChatSession).toHaveBeenCalledWith("agent:test1:main", "test1");
    owner.dispose();
  });

  it("moves the chat when Root takes the open chat's agent away (AH, the 655ad47 retest)", async () => {
    const { owner, host, selection } = stubHost({
      routeId: "chat",
      activeSessionKey: "agent:test1:main",
      before: list("test1", ["test1", "zebra-quill"]),
      after: list("zebra-quill", ["zebra-quill"]),
      selected: "test1",
    });
    await owner.refreshAgentRoster();
    expect(selection.state.selectedId).toBe("zebra-quill");
    expect(host.selectChatSession).toHaveBeenCalledWith("agent:zebra-quill:main", "zebra-quill");
    owner.dispose();
  });

  it("leaves any other page where it is", async () => {
    const { owner, host, selection } = stubHost({
      routeId: "governance",
      activeSessionKey: "agent:main:chat-sectest1",
      ...signIn,
    });
    await owner.refreshAgentRoster();
    expect(selection.state.selectedId).toBe("test1");
    expect(host.selectChatSession).not.toHaveBeenCalled();
    owner.dispose();
  });

  it("reads the list again when the Gateway refuses the open chat's agent, and moves the chat", async () => {
    vi.useFakeTimers();
    try {
      const { owner, host, selection } = stubHost({
        routeId: "chat",
        activeSessionKey: "agent:main:chat-sectest1",
        ...signIn,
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
      expect(selection.state.selectedId).toBe("test1");
      expect(host.selectChatSession).toHaveBeenCalledWith("agent:test1:main", "test1");
      owner.dispose();
      noteGatewayRequestError({ details: { reason: GOVERNANCE_AGENT_NOT_ASSIGNED } });
      await vi.advanceTimersByTimeAsync(500);
      expect(host.context.agents.refreshList).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves a chat on an agent the list still offers alone", async () => {
    const { owner, host } = stubHost({
      routeId: "chat",
      activeSessionKey: "agent:test1:main",
      ...signIn,
    });
    await owner.refreshAgentRoster();
    expect(host.selectChatSession).not.toHaveBeenCalled();
    owner.dispose();
  });

  it("leaves the chat alone when nothing was removed", async () => {
    const { owner, host, selection } = stubHost({
      routeId: "chat",
      activeSessionKey: "agent:test1:main",
      before: list("test1", ["test1", "zebra-quill"]),
      after: list("test1", ["test1", "zebra-quill"]),
      selected: "test1",
    });
    await owner.refreshAgentRoster();
    expect(selection.state.selectedId).toBe("test1");
    expect(host.selectChatSession).not.toHaveBeenCalled();
    owner.dispose();
  });
});
