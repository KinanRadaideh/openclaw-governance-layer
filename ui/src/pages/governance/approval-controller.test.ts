/* @vitest-environment jsdom */
// T68: escalations from dashboard prompts reach the governance page, for the accounts
// that manage the agent, as the Control UI's own card drawn inline.
import { render, type ReactiveControllerHost } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { enGovernance } from "../../i18n/locales/en-governance.ts";
import {
  GovernanceApi,
  GovernanceApiError,
  type GovernanceApproval,
  type GovernanceApprovalsView,
  type GovernanceIdentity,
} from "./api.ts";
import { ApprovalController } from "./approval-controller.ts";
import { renderWaitingApprovals } from "./panels/approval-panel.ts";

function approval(id = "plugin:1"): GovernanceApproval {
  return {
    id,
    agentId: "scout",
    sessionKey: "agent:scout:governance:lina",
    title: "Governance: unlisted path",
    description: 'Agent "scout" wants to run "read" against path "/srv/report.csv".',
    detail: null,
    severity: "warning",
    allowedDecisions: ["allow-once", "allow-always", "deny"],
    createdAtMs: Date.now(),
    expiresAtMs: Date.now() + 60_000,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function harness(role: GovernanceIdentity["role"] = "user") {
  let identity: GovernanceIdentity | null = { username: "lina", role, assignedAgents: ["scout"] };
  const api = new GovernanceApi("", null);
  let view: GovernanceApprovalsView = { approvals: [approval()], notices: [] };
  const list = vi.spyOn(api, "listApprovals").mockImplementation(async () => view);
  const decide = vi.spyOn(api, "decideApproval").mockResolvedValue({ answered: true });
  const requestUpdate = vi.fn();
  const host = Object.assign(document.createElement("div"), {
    addController: vi.fn(),
    removeController: vi.fn(),
    requestUpdate,
    updateComplete: Promise.resolve(true),
  }) as unknown as ReactiveControllerHost & HTMLDivElement & { updateComplete: Promise<unknown> };
  document.body.append(host);
  const onSessionLost = vi.fn();
  const controller = new ApprovalController(host, {
    api: () => api,
    identity: () => identity,
    onSessionLost,
  });
  return {
    requestUpdate,
    controller,
    list,
    decide,
    host,
    onSessionLost,
    draw: () => render(renderWaitingApprovals(controller.slice()), host),
    setView: (next: GovernanceApprovalsView) => {
      view = next;
    },
    signOut: () => {
      identity = null;
      controller.forget();
    },
    setRole: (next: GovernanceIdentity["role"]) => {
      identity = { username: "lina", role: next, assignedAgents: ["scout"] };
    },
  };
}

beforeEach(() => {
  i18n.registerLocaleStrings("en", enGovernance);
  Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
});

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("waiting approvals on the governance page", () => {
  it("draws a waiting escalation as the inline approval card and sends the answer", async () => {
    const page = harness();
    await page.controller.refresh();
    page.draw();
    const card = page.host.querySelector(
      '.exec-approval-card--inline[data-approval-id="plugin:1"]',
    );
    expect(card?.textContent).toContain("Governance: unlisted path");

    page.setView({ approvals: [], notices: [] });
    page.host.querySelector<HTMLButtonElement>(".exec-approval-actions button")?.click();
    // No lifetime goes with "Allow once": only "Always allow" files a rule (T86 D5).
    await vi.waitFor(() =>
      expect(page.decide).toHaveBeenCalledWith("plugin:1", "allow-once", undefined),
    );
    await vi.waitFor(() => expect(page.controller.slice().approvals).toEqual([]));
  });

  it("never asks the server when the account manages no agent", async () => {
    const page = harness("viewer");
    await page.controller.refresh();
    expect(page.list).not.toHaveBeenCalled();
  });

  it("writes nothing back from a read that was still in the air when the account signed out", async () => {
    const page = harness();
    const late = deferred<GovernanceApprovalsView>();
    page.list.mockImplementationOnce(() => late.promise);
    const reading = page.controller.refresh();
    page.signOut();
    late.resolve({ approvals: [approval()], notices: [] });
    await reading;
    expect(page.controller.slice().approvals).toEqual([]);
  });

  it("keeps a refusal on its card until the escalation is gone", async () => {
    const page = harness();
    await page.controller.refresh();
    page.decide.mockRejectedValueOnce(
      new GovernanceApiError("That approval is no longer waiting.", 404),
    );
    page.controller.slice().decide("plugin:1", "deny");
    await vi.waitFor(() =>
      expect(page.controller.slice().errors.get("plugin:1")).toBe(
        "That approval is no longer waiting.",
      ),
    );

    page.setView({ approvals: [], notices: [] });
    await page.controller.refresh();
    expect(page.controller.slice().errors.size).toBe(0);
  });

  // Finding 386. Two accounts answered one escalation; the second press arrived after
  // the first and was refused with 404, and the read that followed removed the card and
  // the refusal with it, so the operator who pressed Allow never learned the answer used
  // was somebody else's Deny.
  it("says an answer was not used after its card has gone, until dismissed", async () => {
    const page = harness();
    await page.controller.refresh();
    page.decide.mockRejectedValueOnce(
      new GovernanceApiError("That approval is no longer waiting.", 404),
    );
    page.setView({ approvals: [], notices: [] });
    page.controller.slice().decide("plugin:1", "allow-once");
    await vi.waitFor(() => expect(page.decide).toHaveBeenCalled());
    await page.controller.refresh();

    const notices = page.controller.slice().notices;
    expect(page.controller.slice().approvals).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.message).toContain("Governance: unlisted path");
    expect(notices[0]?.message).toContain("not used");

    // T47 6g.6c: says which cause, where the page can know it. The card had not expired.
    expect(notices[0]?.message).toContain("someone else answered it first, or it was cancelled");
    expect(notices[0]?.message).not.toContain("expired");

    page.controller.slice().dismissNotice(notices[0]!.id);
    await page.controller.refresh();
    expect(page.controller.slice().notices).toEqual([]);
  });

  it("says the question had expired when the answer arrived after its card's expiry (T47 6g.6c)", async () => {
    const page = harness();
    await page.controller.refresh();
    page.decide.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 120_000);
      throw new GovernanceApiError("That approval is no longer waiting.", 404);
    });
    page.controller.slice().decide("plugin:1", "allow-once");
    try {
      await vi.waitFor(() => expect(page.controller.slice().notices).toHaveLength(1));
      expect(page.controller.slice().notices[0]?.message).toContain(
        "the question had expired before your answer arrived",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  // Finding 427 (live, 2026-10-11): the page re-reads approvals every two seconds, so a read
  // that lands while an answer is in flight removes the card; the notices then looked the card
  // up afterwards, found nothing, and named the question by its internal id.
  it("names the question in the notice even when a read removed its card mid-answer", async () => {
    const page = harness();
    await page.controller.refresh();
    page.decide.mockImplementationOnce(async () => {
      page.setView({ approvals: [], notices: [] });
      await page.controller.refresh();
      return { answered: true };
    });
    page.controller.slice().decide("plugin:1", "allow-always");
    await vi.waitFor(() => expect(page.controller.slice().notices).toHaveLength(1));
    expect(page.controller.slice().notices[0]?.message).toContain("Governance: unlisted path");
    expect(page.controller.slice().notices[0]?.message).not.toContain("plugin:1");
  });

  it("names the question when a late answer's card was removed mid-answer", async () => {
    const page = harness();
    await page.controller.refresh();
    page.decide.mockImplementationOnce(async () => {
      page.setView({ approvals: [], notices: [] });
      await page.controller.refresh();
      throw new GovernanceApiError("That approval is no longer waiting.", 404);
    });
    page.controller.slice().decide("plugin:1", "allow-once");
    await vi.waitFor(() => expect(page.controller.slice().notices).toHaveLength(1));
    expect(page.controller.slice().notices[0]?.message).toContain("Governance: unlisted path");
    expect(page.controller.slice().notices[0]?.agentId).toBe("scout");
  });

  it("keeps a dismissed follow-up dismissed across reads", async () => {
    const page = harness();
    const notice = {
      id: "plugin:1",
      agentId: "scout",
      message: "Allowed this action once. The permission request queue is full.",
      severity: "warning" as const,
      at: Date.now(),
    };
    page.setView({ approvals: [], notices: [notice] });
    await page.controller.refresh();
    page.draw();
    expect(page.host.querySelector('[role="status"]')?.textContent).toContain("queue is full");

    page.controller.slice().dismissNotice("plugin:1");
    await page.controller.refresh();
    page.draw();
    expect(page.host.querySelector('[role="status"]')).toBeNull();
  });

  it("takes the cards away when the account is demoted to a tier that manages no agent", async () => {
    const page = harness();
    await page.controller.refresh();
    expect(page.controller.slice().approvals).toHaveLength(1);
    page.setRole("viewer");
    await page.controller.refresh();
    expect(page.controller.slice().approvals).toEqual([]);
  });

  it("takes the cards away when the server refuses this account's read", async () => {
    const page = harness();
    await page.controller.refresh();
    page.list.mockRejectedValueOnce(new GovernanceApiError("Requires the user role", 403));
    await page.controller.refresh();
    expect(page.controller.slice().approvals).toEqual([]);
    expect(page.onSessionLost).not.toHaveBeenCalled();
  });

  it("ends the session when a read says the sign-in is gone", async () => {
    const page = harness();
    page.list.mockRejectedValueOnce(new GovernanceApiError("Governance login required", 401));
    await page.controller.refresh();
    expect(page.onSessionLost).toHaveBeenCalledOnce();
  });
});

// T47 (2026-12-08): with the approval timeout at 30 s, a card showed "37 s", counted down in
// jumps of 1 to 3 s, and vanished at "9 s left": the countdown read the viewer's clock, about
// 7 s slow, and was redrawn only on each two-second read.
describe("a card's countdown runs on the server's clock, each second", () => {
  it("counts down against the server's clock, not the browser's", async () => {
    const page = harness();
    const serverNow = Date.now() + 7_000;
    page.setView({
      approvals: [{ ...approval(), createdAtMs: serverNow, expiresAtMs: serverNow + 30_000 }],
      notices: [],
      nowMs: serverNow,
    });
    await page.controller.refresh();
    page.draw();

    const shown = page.host.querySelector(".exec-approval-countdown")?.textContent ?? "";
    expect(shown).toMatch(/0:(29|30)/);
  });

  it("nothing else changes: an older Gateway without a clock is read as before", async () => {
    const page = harness();
    const now = Date.now();
    page.setView({
      approvals: [{ ...approval(), createdAtMs: now, expiresAtMs: now + 30_000 }],
      notices: [],
    });
    await page.controller.refresh();
    expect(Math.abs(page.controller.slice().nowMs - Date.now())).toBeLessThan(50);
  });

  it("redraws every second while a card is up, and not when none is", async () => {
    vi.useFakeTimers();
    try {
      const page = harness();
      page.controller.hostConnected();
      await page.controller.refresh();
      const update = page.requestUpdate;
      update.mockClear();
      vi.advanceTimersByTime(1_000);
      expect(update.mock.calls.length).toBeGreaterThanOrEqual(1);

      page.setView({ approvals: [], notices: [] });
      await page.controller.refresh();
      update.mockClear();
      vi.advanceTimersByTime(1_000);
      expect(update).not.toHaveBeenCalled();
      page.controller.hostDisconnected();
    } finally {
      vi.useRealTimers();
    }
  });
});
