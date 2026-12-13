// @vitest-environment node
// T47-OWASP finding AE (VPS, 2026-12-13): Root assigned test1 to an account that had no agents.
// At the account's next sign-in the agent list was read again, main was no longer in it, and the
// picker moved to test1, but `/chat/main` stayed open, so "hi" went to main and was refused. When
// the picker moves off an agent the list no longer offers, an open chat on that agent now moves
// with it; any other page stays where it is, and a chat on another agent is left alone.
import { describe, expect, it, vi } from "vitest";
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

  it("leaves a chat on another agent alone", async () => {
    const { owner, host } = stubHost({ routeId: "chat", activeSessionKey: "agent:test1:main" });
    await owner.refreshAgentRoster();
    expect(host.selectChatSession).not.toHaveBeenCalled();
    owner.dispose();
  });
});
