/* @vitest-environment jsdom */
// Mohammad, 2026-12-13: Ask OpenClaw is turned off on a governed installation, whose Gateway
// then does not offer it. "New agent" opens Ask OpenClaw, so it is left out there.
import { render } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderSidebarAgentMenu } from "./app-sidebar-agent-menu.ts";

function renderMenu(canCreateAgent: boolean): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  render(
    renderSidebarAgentMenu({
      position: { x: 0, top: 0 },
      basePath: "",
      activeId: "main",
      activeName: "Main",
      agents: [{ id: "main", name: "Main" }],
      identities: new Map(),
      filter: "",
      pinnedAgentIds: [],
      connected: true,
      canCreateAgent,
      agentUnreadCount: () => 0,
      agentApprovalCount: () => 0,
      onFilterChange: vi.fn(),
      onSwitchAgent: vi.fn(),
      onAskCapabilities: vi.fn(),
      onTabAway: vi.fn(),
      onClose: vi.fn(),
      onNavigate: vi.fn(),
    }),
    container,
  );
  return container;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("the sidebar agent menu", () => {
  it("offers New agent when the Gateway offers Ask OpenClaw", () => {
    const menu = renderMenu(true);
    expect(menu.querySelector('[value="command:new-agent"]')).not.toBeNull();
  });

  it("leaves New agent out when the Gateway does not, and keeps the other commands", () => {
    const menu = renderMenu(false);
    expect(menu.querySelector('[value="command:new-agent"]')).toBeNull();
    expect(menu.querySelector('[value="command:capabilities"]')).not.toBeNull();
  });
});
