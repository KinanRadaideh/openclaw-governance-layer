// T47-OWASP 3.6 on the VPS (2026-12-13): after SecTest1's session ended by itself (idle limit),
// the Chat page header still said "Governance: SecTest1 (user)" with Sign out. The chip read who
// was signed in only when shown and at a sign-in or sign-out, and a session that simply ends
// announces nothing. It now checks again once a minute while it shows an account.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GovernanceApiError } from "./api.errors.ts";
import { CHAT_ACCOUNT_RECHECK_MS } from "./chat-account-chip.ts";

type Chip = HTMLElement & { updateComplete: Promise<unknown> };

function mount(whoami: ReturnType<typeof vi.fn>): Chip {
  const chip = document.createElement("openclaw-governance-chat-account") as Chip;
  // No application context in a unit test: give the chip one, and its API client.
  Object.assign(chip, { context: {}, api: () => ({ whoami }) });
  document.body.append(chip);
  return chip;
}

function words(node: Node): string {
  return (node.textContent ?? "").replace(/\s+/g, " ").trim();
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  document.body.replaceChildren();
  setHidden(false);
  vi.useRealTimers();
});

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
}

// vi.waitFor gives up after 1 s by default; a loaded full UI run took longer for the first render.
const SETTLE = { timeout: 10_000 };

describe("the Chat page's Governance chip", () => {
  it("disappears within a minute once the session has ended by itself", async () => {
    const whoami = vi
      .fn()
      .mockResolvedValueOnce({ username: "SecTest1", role: "user" })
      .mockRejectedValue(new GovernanceApiError("Governance login required", 401));
    const chip = mount(whoami);
    await vi.waitFor(async () => {
      await chip.updateComplete;
      expect(words(chip)).toContain("SecTest1");
    }, SETTLE);
    await vi.advanceTimersByTimeAsync(CHAT_ACCOUNT_RECHECK_MS);
    await chip.updateComplete;
    expect(whoami).toHaveBeenCalledTimes(2);
    expect(words(chip)).toBe("");
  });

  // VPS retest of 2026-12-13: the session was ended from Edge, whose window covered this one, so
  // the page was hidden and the minute check skipped; back on the page the chip stayed until a
  // reload.
  it("checks again as soon as a hidden page is shown again", async () => {
    const whoami = vi
      .fn()
      .mockResolvedValueOnce({ username: "SecTest", role: "user" })
      .mockRejectedValue(new GovernanceApiError("Governance login required", 401));
    const chip = mount(whoami);
    await vi.waitFor(async () => {
      await chip.updateComplete;
      expect(words(chip)).toContain("SecTest");
    }, SETTLE);
    setHidden(true);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(CHAT_ACCOUNT_RECHECK_MS * 2);
    expect(whoami).toHaveBeenCalledTimes(1);
    setHidden(false);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(async () => {
      await chip.updateComplete;
      expect(whoami).toHaveBeenCalledTimes(2);
      expect(words(chip)).toBe("");
    }, SETTLE);
  });

  it("does not check again while nobody is shown, or after it is removed", async () => {
    const whoami = vi.fn().mockRejectedValue(new GovernanceApiError("login required", 401));
    const chip = mount(whoami);
    await vi.waitFor(() => expect(whoami).toHaveBeenCalledTimes(1), SETTLE);
    await vi.advanceTimersByTimeAsync(CHAT_ACCOUNT_RECHECK_MS * 3);
    expect(whoami).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event("visibilitychange"));
    chip.remove();
    await vi.advanceTimersByTimeAsync(CHAT_ACCOUNT_RECHECK_MS * 3);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(whoami).toHaveBeenCalledTimes(1);
  });
});
