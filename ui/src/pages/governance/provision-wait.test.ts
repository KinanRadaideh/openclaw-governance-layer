/* @vitest-environment jsdom */

// Kinan, 2026-12-17: while an agent is being created, a please-wait window covers the page so the
// person can do nothing else, until the creation request returns or 20 seconds pass, whichever
// comes first. It cannot be dismissed. The request, and the notices the form shows, are unchanged.
import { render } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { enGovernance } from "../../i18n/locales/en-governance.ts";
import type { GovernanceIdentity } from "./api.ts";
import {
  emptyAgentRegistryDrafts,
  renderAgentRegistrySection,
} from "./panels/agent-registry-panels.ts";
import { PROVISION_WAIT_LIMIT_MS } from "./panels/provision-wait.ts";

type Created = { agent: { id: string }; warning?: string };

function words(node: Node | null): string {
  return (node?.textContent ?? "").replace(/\s+/g, " ").trim();
}

function waitWindow(): Element | null {
  return document.body.querySelector(".governance-provision-wait openclaw-modal-dialog");
}

function createButton(host: ParentNode): HTMLButtonElement | undefined {
  return [...host.querySelectorAll("button")].find((b) => words(b) === "Create agent");
}

/** The form with "Delta" typed, and a creation request the test settles by hand. */
function form() {
  let settle!: { resolve: (value: Created) => void; reject: (err: Error) => void };
  const provisionAgent = vi.fn(
    () =>
      new Promise<Created>((resolve, reject) => {
        settle = { resolve, reject };
      }),
  );
  const onDraft = vi.fn();
  const refresh = vi.fn(async () => {});
  let last: Promise<unknown> = Promise.resolve();
  const host = document.createElement("div");
  document.body.append(host);
  render(
    renderAgentRegistrySection({
      api: () => ({ provisionAgent }) as never,
      run: (action: () => Promise<unknown>) => {
        last = action().catch(() => undefined);
        return last.then(() => undefined);
      },
      confirmThen: async () => {},
      identity: {
        username: "bea",
        role: "administrator",
        assignedAgents: [],
      } as GovernanceIdentity,
      busy: false,
      agents: [],
      administrators: [],
      drafts: { ...emptyAgentRegistryDrafts(), provisionName: "Delta" },
      onDraft,
      refresh,
    } as never),
    host,
  );
  return {
    host,
    provisionAgent,
    onDraft,
    refresh,
    settle: () => settle,
    settled: () => last,
  };
}

beforeEach(() => {
  i18n.registerLocaleStrings("en", enGovernance);
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("the please-wait window while an agent is created", () => {
  it("is not there before Create agent is pressed", () => {
    form();
    expect(waitWindow()).toBeNull();
  });

  it("covers the page while the request runs and closes when the agent has been created", async () => {
    const view = form();
    createButton(view.host)?.click();

    expect(waitWindow()).not.toBeNull();
    expect(words(waitWindow())).toContain("Creating Delta…");
    expect(words(waitWindow())).toContain("or after 20 seconds, whichever comes first");
    expect(view.provisionAgent).toHaveBeenCalledTimes(1);

    view.settle().resolve({ agent: { id: "delta" } });
    await view.settled();
    expect(waitWindow()).toBeNull();
  });

  it("closes when the creation fails", async () => {
    const view = form();
    createButton(view.host)?.click();
    expect(waitWindow()).not.toBeNull();

    view.settle().reject(new Error("refused"));
    await view.settled();
    expect(waitWindow()).toBeNull();
    // The failure still clears the "Creating…" notice, as before.
    expect(view.onDraft).toHaveBeenLastCalledWith({ provisionNotice: "" });
  });

  it("closes after 20 seconds if the creation is still running, and the result still arrives", async () => {
    vi.useFakeTimers();
    const view = form();
    createButton(view.host)?.click();

    expect(PROVISION_WAIT_LIMIT_MS).toBe(20_000);
    vi.advanceTimersByTime(PROVISION_WAIT_LIMIT_MS - 1);
    expect(waitWindow()).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(waitWindow()).toBeNull();

    view.settle().resolve({ agent: { id: "delta" } });
    await view.settled();
    expect(view.onDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({
        provisionName: "",
        provisionNotice: expect.stringContaining("Created delta"),
      }),
    );
    expect(view.refresh).toHaveBeenCalledTimes(1);
    expect(waitWindow()).toBeNull();
  });

  it("cannot be dismissed with Escape or a click on the backdrop", () => {
    const view = form();
    createButton(view.host)?.click();

    // Both reach the shared modal as its cancel event; the window refuses it.
    const cancel = new CustomEvent("modal-cancel", { bubbles: true, cancelable: true });
    waitWindow()?.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(waitWindow()).not.toBeNull();
  });

  it("changes nothing else: the same request is sent and the same notices are set", async () => {
    const view = form();
    createButton(view.host)?.click();
    expect(view.provisionAgent).toHaveBeenCalledWith({ displayName: "Delta" });
    expect(view.onDraft).toHaveBeenNthCalledWith(1, {
      provisionNotice: "Creating Delta. This can take a minute or more.",
      provisionNoticeWarning: false,
    });

    view.settle().resolve({ agent: { id: "delta" } });
    await view.settled();
    expect(view.onDraft).toHaveBeenNthCalledWith(2, {
      provisionName: "",
      provisionId: "",
      provisionWorkspace: "",
      provisionModel: "",
      provisionAdminId: "",
      provisionNotice:
        "Created delta, and OpenClaw has picked it up. That id is what you use to talk to it, write rules for it, or stop it.",
      provisionNoticeWarning: false,
    });
    expect(view.refresh).toHaveBeenCalledTimes(1);
  });
});
