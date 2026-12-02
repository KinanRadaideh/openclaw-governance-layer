// @vitest-environment node
// T47 6k.3 (2026-12-02): after a Governance sign-in or sign-out the page reads its agent list
// again, once the fresh connection is up, because the list is otherwise read only when the page
// has none, and a different account may reach different agents.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GatewayBrowserClient } from "../api/gateway.ts";
import { announceGovernanceSessionChanged } from "../lib/governance-session-signal.ts";
import { ShellGatewayOwner } from "./app-shell-gateway.ts";

type Phase = "connecting" | "connected" | "reconnecting";

function stubHost() {
  const refreshList = vi.fn(async () => null);
  const snapshot = {
    client: null as GatewayBrowserClient | null,
    phase: "connecting" as Phase,
    sessionKey: "agent:main:main",
  };
  const host = {
    context: {
      gateway: { snapshot },
      agents: { state: { agentsList: { agents: [] } }, refreshList },
      agentSelection: { state: { selectedId: null } },
    },
    routeState: { routeId: "chat" },
    syncSidebarWorkboard: () => {},
    outboxStoreImport: { load: async () => undefined },
    agentRosterRefreshTimer: null,
  };
  const owner = new ShellGatewayOwner(host as any);
  const sync = (client: object | null, phase: Phase) => {
    snapshot.client = client as GatewayBrowserClient | null;
    snapshot.phase = phase;
    owner.synchronizeGateway(snapshot as any);
  };
  return { owner, sync, refreshList };
}

describe("the agent list after a Governance sign-in or sign-out", () => {
  let dispose: (() => void) | null = null;

  afterEach(() => {
    dispose?.();
    dispose = null;
  });

  it("is read again once the fresh connection is up", () => {
    const { owner, sync, refreshList } = stubHost();
    dispose = () => owner.dispose();
    const first = {};
    sync(first, "connected");

    announceGovernanceSessionChanged();
    sync(first, "connected");
    expect(refreshList).not.toHaveBeenCalled();
    const second = {};
    sync(second, "reconnecting");
    expect(refreshList).not.toHaveBeenCalled();
    sync(second, "connected");
    expect(refreshList).toHaveBeenCalledTimes(1);

    sync(second, "connected");
    expect(refreshList).toHaveBeenCalledTimes(1);
  });

  it("is not read again by an ordinary reconnect", () => {
    const { owner, sync, refreshList } = stubHost();
    dispose = () => owner.dispose();
    sync({}, "connected");
    sync({}, "reconnecting");
    sync({}, "connected");
    expect(refreshList).not.toHaveBeenCalled();
  });

  it("stops listening once the shell is disposed", () => {
    const { owner, sync, refreshList } = stubHost();
    sync({}, "connected");
    owner.dispose();
    announceGovernanceSessionChanged();
    sync({}, "connected");
    expect(refreshList).not.toHaveBeenCalled();
  });
});
