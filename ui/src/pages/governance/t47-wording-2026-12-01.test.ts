/* @vitest-environment jsdom */

// T47 wording fixes of 2026-12-01: a control a reader cannot use, or a detail they cannot see,
// now says why and who can, in the operator's words.
import { render } from "lit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n, t } from "../../i18n/index.ts";
import { enGovernance } from "../../i18n/locales/en-governance.ts";
import type { GovernanceLedgerEntry } from "./api.ledger.ts";
import type { GovernanceIdentity } from "./api.ts";
import { REDACTED_FOR_VIEWER, renderLedgerSection } from "./panels/oversight-panels.ts";
import { adminOnly, renderAuthoringWithheldNote } from "./panels/policy-reading-notes.ts";

beforeEach(() => {
  i18n.registerLocaleStrings("en", enGovernance);
});

afterEach(() => {
  document.body.replaceChildren();
});

function textOf(template: unknown): string {
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  render(template, host);
  return host.textContent?.replace(/\s+/g, " ") ?? "";
}

describe("the Posture and unlisted-action switches (T47 4.2, 3.4.7)", () => {
  it("say who can change them to a reader who cannot", () => {
    expect(adminOnly("Enforce blocks.", false)).toBe(
      "Enforce blocks. Only an Administrator or Root can change this.",
    );
  });

  it("say nothing extra to an Administrator", () => {
    expect(adminOnly("Enforce blocks.", true)).toBe("Enforce blocks.");
  });
});

describe("Policy with rule editing withheld (T47 5.3)", () => {
  const user = (canAuthorPolicy: boolean) =>
    ({ username: "u", role: "user", assignedAgents: ["a"], canAuthorPolicy }) as GovernanceIdentity;

  it("says, where the forms were, that Root withheld them and how to change a rule", () => {
    const text = textOf(renderAuthoringWithheldNote(user(false)));
    expect(text).toContain("Root has withheld rule editing from your account");
    expect(text).toContain("request it under Rule requests");
  });

  it("says nothing to a User who may write rules, or to an Administrator", () => {
    expect(textOf(renderAuthoringWithheldNote(user(true)))).toBe("");
    expect(
      textOf(
        renderAuthoringWithheldNote({
          username: "a",
          role: "administrator",
          assignedAgents: [],
        } as GovernanceIdentity),
      ),
    ).toBe("");
  });
});

describe("the audit ledger for a Viewer (T47 4.3)", () => {
  function ledger(resource: string): string {
    return textOf(
      renderLedgerSection({
        ledger: [
          {
            seq: 9,
            timestamp: new Date().toISOString(),
            agentId: "main",
            sessionKey: "s",
            toolName: "governance.policy.rule.add",
            resourceKind: "command",
            resource,
            ruleId: "admin",
            decision: "allow",
            prevHash: "",
            hash: "",
          } as GovernanceLedgerEntry,
        ],
        ledgerFilter: "all",
        verification: null,
        busy: false,
        onFilter: () => {},
        onVerify: () => {},
      }),
    );
  }

  it("says why entries are masked when any is", () => {
    const text = ledger(REDACTED_FOR_VIEWER);
    expect(text).toContain(t("governance.ledger.redactedTitle"));
    expect(text).toContain("Users and Administrators see the details");
  });

  it("says nothing about masking when nothing is masked", () => {
    expect(ledger("^ls$")).not.toContain(t("governance.ledger.redactedTitle"));
  });
});
