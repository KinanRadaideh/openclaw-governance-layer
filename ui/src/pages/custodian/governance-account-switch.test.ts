/* @vitest-environment jsdom */
// T47 6k.34 (2026-12-02): after ROOT signed out and UserTest signed in without a reload, Ask
// OpenClaw still showed ROOT's conversation, and "The Gateway connection changed. Retry"
// instead of UserTest's refusal. A Governance sign-in or sign-out is a different person, as a
// different Gateway credential already was: the conversation on screen is cleared and a new
// one starts under the new account.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayBrowserClient } from "../../api/gateway.ts";
import { announceGovernanceSessionChanged } from "../../lib/governance-session-signal.ts";
import { waitForFast } from "../../test-helpers/wait-for.ts";
import { createContext, mountPage } from "./custodian-page.test-harness.ts";

const SESSION = "control-ui-caretaker-00000000-0000-4000-8000-000000000001";
const REFUSAL =
  "Ask OpenClaw is for Root and Administrators. You are signed in to Governance as UserTest (user).";

describe("Ask OpenClaw when the Governance account changes", () => {
  beforeEach(() => {
    vi.spyOn(crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000001");
    window.history.replaceState({}, "", "/");
    localStorage.clear();
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("clears the previous account's conversation and shows the new account's answer", async () => {
    const rootRequest = vi
      .fn()
      .mockResolvedValueOnce({ sessionId: SESSION, reply: "Hi ROOT.", action: "none" })
      .mockResolvedValueOnce({
        sessionId: SESSION,
        reply: "ROOT's private answer.",
        action: "none",
      });
    const harness = createContext(rootRequest);
    const { page } = await mountPage(harness.context, { onboarding: false });
    await waitForFast(() => expect(page.textContent).toContain("Hi ROOT."));
    page.store.input = "what changed?";
    await page.store.send();
    await waitForFast(() => expect(page.textContent).toContain("ROOT's private answer."));

    // Sign out and in as another account: the app opens a fresh connection (gateway-store.ts).
    announceGovernanceSessionChanged();
    harness.setGatewaySnapshot({ phase: "reconnecting", client: null });
    const userTestRequest = vi.fn().mockRejectedValue(new Error(REFUSAL));
    harness.setGatewaySnapshot({
      phase: "connected",
      client: { request: userTestRequest } as unknown as GatewayBrowserClient,
    });

    await waitForFast(() => expect(userTestRequest).toHaveBeenCalled());
    await waitForFast(() => expect(page.textContent).toContain(REFUSAL));
    expect(page.textContent).not.toContain("ROOT's private answer.");
    expect(page.textContent).not.toContain("what changed?");
    expect(page.textContent).not.toContain("The Gateway connection changed");
  });

  it("keeps the conversation through an ordinary reconnect", async () => {
    const request = vi
      .fn()
      .mockResolvedValue({ sessionId: SESSION, reply: "Hi ROOT.", action: "none" });
    const harness = createContext(request);
    const { page } = await mountPage(harness.context, { onboarding: false });
    await waitForFast(() => expect(page.textContent).toContain("Hi ROOT."));

    harness.setGatewaySnapshot({ phase: "reconnecting", client: null });
    harness.setGatewaySnapshot({
      phase: "connected",
      client: { request } as unknown as GatewayBrowserClient,
    });

    await waitForFast(() => expect(request).toHaveBeenCalledTimes(2));
    expect(page.textContent).toContain("Hi ROOT.");
  });
});
