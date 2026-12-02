/* @vitest-environment jsdom */
// T47 (Mohammad, 2026-12-02): Ask OpenClaw's greeting shows once, then only when needed, and
// the choice is remembered in this browser.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitForFast } from "../../test-helpers/wait-for.ts";
import { createContext, mountPage } from "./custodian-page.test-harness.ts";
import {
  GREETING_QUICK_ACTIONS_ID,
  rememberGreetingChoice,
  shouldShowGreeting,
} from "./greeting-memory.ts";
import type { CustodianStructuredQuestion } from "./structured-question.ts";

function card(options: CustodianStructuredQuestion["options"]): CustodianStructuredQuestion {
  return {
    id: GREETING_QUICK_ACTIONS_ID,
    header: "Quick actions",
    question: "What would you like me to do?",
    options,
    isOther: false,
  };
}

const ALL_WELL = card([
  { label: "Talk to my agent", reply: "talk to agent", recommended: true },
  { label: "Show recent changes", reply: "audit" },
]);
const CHANNELS = card([
  { label: "Check channel health", reply: "health" },
  { label: "Talk to my agent", reply: "talk to agent" },
  { label: "Show recent changes", reply: "audit" },
]);
const UPDATE = card([
  { label: "Show update", reply: "status" },
  { label: "Talk to my agent", reply: "talk to agent" },
  { label: "Show recent changes", reply: "audit" },
]);
const EXTERNAL_EDIT = card([
  { label: "Talk to my agent", reply: "talk to agent" },
  { label: "Review recent changes", reply: "audit" },
]);

describe("when Ask OpenClaw's greeting shows", () => {
  beforeEach(() => localStorage.clear());

  it("shows the first time, and not again once a choice was made while all is well", () => {
    expect(shouldShowGreeting(ALL_WELL)).toBe(true);
    rememberGreetingChoice(ALL_WELL);
    expect(shouldShowGreeting(ALL_WELL)).toBe(false);
  });

  it("shows again when something new needs attention, once", () => {
    rememberGreetingChoice(ALL_WELL);
    expect(shouldShowGreeting(CHANNELS)).toBe(true);
    rememberGreetingChoice(CHANNELS);
    expect(shouldShowGreeting(CHANNELS)).toBe(false);
    expect(shouldShowGreeting(UPDATE)).toBe(true);
    expect(shouldShowGreeting(ALL_WELL)).toBe(false);
  });

  it("always shows the one-time notice that the config was edited outside OpenClaw", () => {
    rememberGreetingChoice(ALL_WELL);
    expect(shouldShowGreeting(EXTERNAL_EDIT)).toBe(true);
    rememberGreetingChoice(EXTERNAL_EDIT);
    expect(shouldShowGreeting(EXTERNAL_EDIT)).toBe(true);
    expect(shouldShowGreeting(ALL_WELL)).toBe(false);
  });
});

describe("Ask OpenClaw remembers the greeting choice", () => {
  beforeEach(() => {
    vi.spyOn(crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000001");
    window.history.replaceState({}, "", "/");
    localStorage.clear();
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  function welcome(question = ALL_WELL) {
    return {
      sessionId: "control-ui-caretaker-00000000-0000-4000-8000-000000000001",
      reply: "Hi, I'm OpenClaw. All systems nominal.",
      action: "none",
      question,
    };
  }

  it("hides the greeting on the next visit after Skip for now", async () => {
    const request = vi.fn().mockResolvedValueOnce(welcome()).mockResolvedValueOnce({
      sessionId: "control-ui-caretaker-00000000-0000-4000-8000-000000000001",
      reply: "Okay.",
      action: "none",
    });
    const first = await mountPage(createContext(request).context, { onboarding: false });
    await waitForFast(() => expect(first.page.textContent).toContain("All systems nominal."));
    await first.page.updateComplete;
    const skip = [...first.page.querySelectorAll<HTMLElement>("button, a")].find((element) =>
      element.textContent?.includes("Skip for now"),
    );
    expect(skip).toBeDefined();
    skip!.click();
    await waitForFast(() => expect(request).toHaveBeenCalledTimes(2));
    document.body.replaceChildren();

    const again = vi.fn().mockResolvedValue(welcome());
    const second = await mountPage(createContext(again).context, { onboarding: false });
    await waitForFast(() => expect(again).toHaveBeenCalledOnce());
    await second.page.updateComplete;
    expect(second.page.textContent).not.toContain("All systems nominal.");
    expect(second.page.querySelector("openclaw-option-card")).toBeNull();
  });

  it("hides it after a quick action was chosen, and shows it when a channel needs attention", async () => {
    const request = vi.fn().mockResolvedValueOnce(welcome()).mockResolvedValueOnce({
      sessionId: "control-ui-caretaker-00000000-0000-4000-8000-000000000001",
      reply: "Here's the audit state.",
      action: "none",
    });
    const first = await mountPage(createContext(request).context, { onboarding: false });
    await waitForFast(() => expect(request).toHaveBeenCalledOnce());
    await first.page.updateComplete;
    first.page
      .querySelector<HTMLButtonElement>('[data-option-value="Show recent changes"]')!
      .click();
    await waitForFast(() => expect(request).toHaveBeenCalledTimes(2));
    document.body.replaceChildren();

    const routine = vi.fn().mockResolvedValue(welcome());
    const second = await mountPage(createContext(routine).context, { onboarding: false });
    await waitForFast(() => expect(routine).toHaveBeenCalledOnce());
    await second.page.updateComplete;
    expect(second.page.textContent).not.toContain("All systems nominal.");
    document.body.replaceChildren();

    const broken = vi.fn().mockResolvedValue(welcome(CHANNELS));
    const third = await mountPage(createContext(broken).context, { onboarding: false });
    await waitForFast(() => expect(third.page.textContent).toContain("All systems nominal."));
  });

  it("still shows the greeting the first time", async () => {
    const request = vi.fn().mockResolvedValue(welcome());
    const { page } = await mountPage(createContext(request).context, { onboarding: false });
    await waitForFast(() => expect(page.textContent).toContain("All systems nominal."));
  });
});
