/* @vitest-environment jsdom */

// T47 6g.11: the green "Created ..." notice under Create agent outlived the registry it
// described. Deleting an agent cleared it (2.2.15), but removing an agent from governance and
// registering one did not, so after unregister and register it still read as fresh news.
import { render } from "lit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { enGovernance } from "../../i18n/locales/en-governance.ts";
import type { GovernanceIdentity } from "./api.ts";
import {
  emptyAgentRegistryDrafts,
  renderAgentRegistrySection,
} from "./panels/agent-registry-panels.ts";

function words(node: Node | null): string {
  return (node?.textContent ?? "").replace(/\s+/g, " ");
}

function buttonIn(root: ParentNode, label: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll("button")].find((button) => words(button).trim() === label);
}

function mount(registered: boolean) {
  const container = document.createElement("div");
  document.body.append(container);
  const unregisterAgent = vi.fn(async () => ({}));
  const registerAgent = vi.fn(async () => ({ inheritedPolicy: undefined }));
  const onDraft = vi.fn();
  let last: Promise<unknown> = Promise.resolve();
  render(
    renderAgentRegistrySection({
      api: () => ({ unregisterAgent, registerAgent }) as never,
      run: (action) => {
        last = action();
        return last.then(() => undefined);
      },
      confirmThen: async (_options, action) => {
        last = action();
        await last;
      },
      identity: {
        username: "ada",
        role: "administrator",
        assignedAgents: [],
      } as GovernanceIdentity,
      busy: false,
      agents: [
        {
          agentId: "agent-a",
          displayName: "Support triage",
          adminId: "admin-1",
          adminUsername: "ada",
          registered,
        },
      ],
      administrators: [],
      drafts: {
        ...emptyAgentRegistryDrafts(),
        removeChoiceFor: registered ? "agent-a" : "",
        provisionNotice: "Created agent-a, and OpenClaw has picked it up.",
      },
      onDraft,
      refresh: async () => {},
    }),
    container,
  );
  return { container, unregisterAgent, registerAgent, onDraft, settled: () => last };
}

beforeEach(() => {
  i18n.registerLocaleStrings("en", enGovernance);
  document.body.replaceChildren();
});

describe("the Created notice (T47 6g.11)", () => {
  it("is cleared when an agent is removed from governance", async () => {
    const view = mount(true);
    buttonIn(view.container, "Remove from governance")?.click();
    await vi.waitFor(() => expect(view.unregisterAgent).toHaveBeenCalledWith("agent-a"));
    await view.settled();
    expect(view.onDraft).toHaveBeenCalledWith(
      expect.objectContaining({ removeChoiceFor: "", provisionNotice: "" }),
    );
  });

  it("is cleared when an agent is registered", async () => {
    const view = mount(false);
    buttonIn(view.container, "Register")?.click();
    await vi.waitFor(() => expect(view.registerAgent).toHaveBeenCalled());
    await view.settled();
    expect(view.onDraft).toHaveBeenCalledWith(expect.objectContaining({ provisionNotice: "" }));
  });
});
