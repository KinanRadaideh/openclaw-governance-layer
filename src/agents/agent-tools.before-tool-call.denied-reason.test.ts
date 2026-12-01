import { describe, expect, it } from "vitest";
import { GOVERNANCE_APPROVAL_PLUGIN_ID } from "../governance/approval-origin.js";
import { deniedByUserReason } from "./agent-tools.before-tool-call.approval.js";

describe("what the agent is told when an approval is denied (T47 6i.19)", () => {
  it("says the governance dashboard denied it and rules out permission advice", () => {
    const reason = deniedByUserReason({ pluginId: GOVERNANCE_APPROVAL_PLUGIN_ID });
    expect(reason).toContain("governance dashboard");
    expect(reason).toContain("not a file-permission problem");
    expect(reason).toContain("chmod");
  });

  // T47 6g.4 (2026-11-29): a User pressed Deny on their own agent's question and the agent told
  // them "an Administrator denied" it. The decision does not say who answered (a User, an
  // Administrator or Root may), so the sentence must not name a tier.
  it("names no tier, since a User, an Administrator or Root may have answered", () => {
    const reason = deniedByUserReason({ pluginId: GOVERNANCE_APPROVAL_PLUGIN_ID });
    expect(reason).not.toMatch(/Administrator|Root\b/);
  });

  it("keeps the plain wording for every other plugin", () => {
    expect(deniedByUserReason({ pluginId: "some-other-plugin" })).toBe("Denied by user");
    expect(deniedByUserReason({})).toBe("Denied by user");
  });
});
