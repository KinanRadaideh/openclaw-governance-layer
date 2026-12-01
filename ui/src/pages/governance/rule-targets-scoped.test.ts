/* @vitest-environment jsdom */
// T47 4.2 (2026-11-24): a Viewer with no agent assigned pressed "Who does this affect?" on a
// global rule and read "No agents known yet. (narrowed to the agents you manage)" on an
// installation with five registered agents. The 2.4.6 fix made the server list the registry; the
// list a scoped reader receives is then narrowed to their own agents, and when that is empty the
// sentence must say so rather than claim nothing is known.
import { render } from "lit";
import { beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { enGovernance } from "../../i18n/locales/en-governance.ts";
import { renderRuleTargets } from "./panels/agent-policy-lookup.ts";
import type { PolicyPanelProps } from "./panels/policy-panels.ts";

beforeEach(() => {
  i18n.registerLocaleStrings("en", enGovernance);
});

function sentence(targets: {
  scope: "agent" | "global";
  agentIds: string[];
  scopedToAssignment?: boolean;
}): string {
  const host = document.createElement("div");
  render(
    renderRuleTargets("r1", { ruleTargets: { r1: targets } } as unknown as PolicyPanelProps),
    host,
  );
  return (host.textContent ?? "").replace(/\s+/g, " ").trim();
}

describe("who a global rule binds, for a reader narrowed to their own agents", () => {
  it("says none of the reader's agents rather than that no agents are known", () => {
    const text = sentence({ scope: "global", agentIds: [], scopedToAssignment: true });
    expect(text).toContain("Global. Binds every agent, including ones not created yet.");
    expect(text).not.toContain("No agents known yet");
    expect(text).toContain("You have no agents assigned");
  });

  it("still narrows a non-empty list and says so", () => {
    const text = sentence({ scope: "global", agentIds: ["scout"], scopedToAssignment: true });
    expect(text).toContain("Currently known: scout.");
    expect(text).toContain("(narrowed to the agents you manage)");
  });

  it("keeps 'No agents known yet' for an unscoped reader on an installation with none", () => {
    const text = sentence({ scope: "global", agentIds: [], scopedToAssignment: false });
    expect(text).toContain("No agents known yet.");
    expect(text).not.toContain("narrowed");
  });
});
