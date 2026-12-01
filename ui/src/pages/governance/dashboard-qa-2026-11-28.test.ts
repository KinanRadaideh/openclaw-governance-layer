/* @vitest-environment jsdom */

// Small wording repairs from the T47 VPS testing of 2026-11-27 and 28, each seen on screen.
import { html, render } from "lit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { enGovernance } from "../../i18n/locales/en-governance.ts";
import { agentLabel } from "./agent-directory.ts";
import type { GovernancePolicyRule } from "./api.ts";
import "./governance-page.ts";
import { turnText } from "./panels/conversation-text.ts";
import { accessSuffix, ruleSubject } from "./panels/format.ts";
import { renderConflictNotice } from "./panels/policy-panels.ts";

afterEach(() => {
  document.body.replaceChildren();
});

beforeEach(() => {
  i18n.registerLocaleStrings("en", enGovernance);
});

describe("the Remove question names a rule with one mark between its parts (6c.3)", () => {
  it("does not print '.:' when the description ends its sentence", () => {
    // Seen: "…against path "/etc/hostname" (read).: path ^/etc/hostname$".
    expect(
      ruleSubject(
        'Requested by deltest, answering an escalation: Agent "test1" asked to run "read" against path "/etc/hostname" (read).',
        "path",
        "^/etc/hostname$",
      ),
    ).toBe(
      'Requested by deltest, answering an escalation: Agent "test1" asked to run "read" against path "/etc/hostname" (read): path ^/etc/hostname$',
    );
  });

  it("leaves a description with no closing mark as it was", () => {
    expect(ruleSubject("Lets the agent list files", "command", "^ls$")).toBe(
      "Lets the agent list files: command ^ls$",
    );
  });
});

describe("a path names its direction, both included (3.5.2)", () => {
  it("says read + write for a path that names neither", () => {
    expect(accessSuffix("path", undefined)).toBe(" (read + write)");
    expect(accessSuffix("path", "read")).toBe(" (read)");
    expect(accessSuffix("path", "write")).toBe(" (write)");
  });

  it("gives other kinds no direction", () => {
    expect(accessSuffix("command", undefined)).toBe("");
    expect(accessSuffix("network", undefined)).toBe("");
  });
});

describe("an operator's rule names who added it (6b.3)", () => {
  // Seen: the rule Admin1 approved read "added by an operator" while the ledger entry for
  // the same moment named Admin1; the rule carries the name (`createdBy`) already.
  function rule(createdBy?: string): GovernancePolicyRule {
    return {
      id: "path-1",
      effect: "allow",
      resourceKind: "path",
      pattern: "^/etc/hostname$",
      access: "read",
      tier: "admin",
      agentId: "test1",
      description: "Requested by deltest, answering an escalation.",
      createdAt: "2026-11-27T21:22:57.000Z",
      ...(createdBy ? { createdBy } : {}),
    } as GovernancePolicyRule;
  }

  async function policyText(rules: GovernancePolicyRule[]): Promise<string> {
    const page = document.createElement("openclaw-governance-page") as HTMLElement & {
      updateComplete: Promise<unknown>;
      requestUpdate(): void;
    };
    document.body.replaceChildren(page);
    await page.updateComplete;
    Object.assign(page, {
      loading: false,
      users: [],
      identity: { username: "root", role: "root", assignedAgents: [] },
      policy: {
        version: 5,
        mode: "enforce",
        ask: "on-miss",
        agentMode: {},
        agentAsk: {},
        userAsk: {},
        hitlTimeoutSeconds: 30,
        rules,
        lockedAgents: [],
      },
    });
    page.requestUpdate();
    await page.updateComplete;
    await page.updateComplete;
    return (page.textContent ?? "").replace(/\s+/g, " ");
  }

  it("says the account's name", async () => {
    expect(await policyText([rule("Admin1")])).toContain("added by Admin1");
  });

  it("keeps the general wording when no name was recorded", async () => {
    expect(await policyText([rule()])).toContain("added by an operator");
  });
});

describe("an agent whose name is its id is named once (6c.7)", () => {
  // Seen: the kill-switch notice read "test1, test1 · Locked down." The same doubling
  // was fixed in the agent list on 2026-11-28 (`nameIsId`); this is the shared label.
  it("prints the id alone when the name only repeats it, in any case", () => {
    expect(
      agentLabel([{ agentId: "test1", displayName: "test1", registered: true }], "test1"),
    ).toBe("test1");
    expect(
      agentLabel([{ agentId: "test1", displayName: " Test1 ", registered: true }], "test1"),
    ).toBe("test1");
  });

  it("keeps both when the name says something the id does not", () => {
    expect(
      agentLabel(
        [{ agentId: "zebra-quill", displayName: "Research", registered: true }],
        "zebra-quill",
      ),
    ).toBe("zebra-quill, Research");
    expect(agentLabel([{ agentId: "test1", registered: true }], "test1")).toBe("test1");
  });
});

describe("the added-rule notice separates an earlier rule from what it says (6d.1)", () => {
  // Seen: "^uptime$ (Test 6d.1)-An identical rule already allows this…", a bare hyphen
  // joining a title to a sentence. The "Check this rule" box already writes ": ".
  it("puts a colon and a space between them", () => {
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    render(
      renderConflictNotice({
        conflictNotice: {
          pattern: "^uptime$",
          conflicts: [
            {
              kind: "extends-time-limited",
              existingRuleId: "temp-1",
              existingPattern: "^uptime$",
              message: "An identical rule already allows this until 28 Nov 2026, 14:47 UTC.",
            },
          ],
        },
        policy: { rules: [{ id: "temp-1", description: "Test 6d.1" }] },
        onDismissConflict: () => {},
      } as unknown as Parameters<typeof renderConflictNotice>[0]),
      host,
    );
    const text = (host.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("^uptime$ (Test 6d.1): An identical rule");
    expect(text).not.toContain(")-An");
  });
});

describe("a stopped turn keeps the text it had written (6c.6)", () => {
  // Seen: a cancelled story was saved with its 16,000 streamed characters (finding 460),
  // but the conversation showed only "The run did not complete: The prompt was cancelled."
  function shown(turn: Parameters<typeof turnText>[0]): string {
    const host = document.createElement("div");
    document.body.replaceChildren(host);
    render(html`<div>${turnText(turn)}</div>`, host);
    return host.textContent ?? "";
  }

  it("shows the saved text, then why the run ended", () => {
    const text = shown({
      role: "agent",
      body: "Chapter One. The lighthouse keeper",
      at: "2026-11-28T15:03:45.000Z",
      error: "The prompt was cancelled.",
    } as Parameters<typeof turnText>[0]);
    expect(text).toContain("Chapter One. The lighthouse keeper");
    expect(text).toContain("The run did not complete: The prompt was cancelled.");
    expect(text.indexOf("Chapter One")).toBeLessThan(text.indexOf("did not complete"));
  });

  it("changes nothing else: a finished reply is its text alone, a reason appears once", () => {
    const reply = {
      role: "agent",
      body: "/etc/issue says: Ubuntu",
      at: "2026-11-28T16:34:31.000Z",
    };
    // Since 2026-12-01 an agent's reply is drawn as Markdown (T47 2.2.10); its text is unchanged.
    expect(shown(reply as Parameters<typeof turnText>[0]).trim()).toBe("/etc/issue says: Ubuntu");
    const text = shown({
      role: "agent",
      body: "Chapter One.",
      at: "2026-11-28T15:03:45.000Z",
      error: "The prompt was cancelled.",
    } as Parameters<typeof turnText>[0]);
    // The reply is drawn as Markdown and the reason is its own block (2026-12-01): the words
    // are unchanged, and the spacing comes from the blocks.
    expect(text.replace(/\s+/g, " ").trim()).toBe(
      "Chapter One. The run did not complete: The prompt was cancelled.",
    );
    expect(text.split("The prompt was cancelled.")).toHaveLength(2);
  });

  it("still shows only the reason when nothing was written", () => {
    const text = shown({
      role: "agent",
      body: "",
      at: "2026-11-28T15:48:36.000Z",
      error: "The agent was stopped by the emergency kill switch.",
    } as Parameters<typeof turnText>[0]);
    expect(text.trim()).toBe(
      "The run did not complete: The agent was stopped by the emergency kill switch.",
    );
  });
});
