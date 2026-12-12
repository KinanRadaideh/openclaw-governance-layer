// OWASP SCP SM-6 (live QA of 2026-12-09): the forced password-change page hides the Identity panel,
// so it offers its own Sign out; the ordinary panel does not repeat the Identity panel's.
import { render } from "lit";
import { describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { enGovernance } from "../../i18n/locales/en-governance.ts";
import { renderAccountSecurity } from "./account-security.ts";

i18n.registerLocaleStrings("en", enGovernance);

async function mount(forced: boolean, onSignedOut?: () => void) {
  const host = document.createElement("div");
  document.body.append(host);
  const logout = vi.fn().mockResolvedValue({ ok: true });
  const mfaStatus = vi.fn().mockResolvedValue({ enabled: false });
  render(
    renderAccountSecurity(
      forced,
      () => ({ logout, mfaStatus }) as never,
      () => undefined,
      undefined,
      onSignedOut,
    ),
    host,
  );
  const panel = host.querySelector("openclaw-governance-account-security") as HTMLElement & {
    updateComplete: Promise<unknown>;
  };
  await panel.updateComplete;
  const signOut = [...host.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "Sign out",
  );
  return { host, logout, signOut };
}

describe("openclaw-governance-account-security Sign out", () => {
  it("on the forced page, signs out and tells the page", async () => {
    const onSignedOut = vi.fn();
    const { host, logout, signOut } = await mount(true, onSignedOut);
    expect(signOut).toBeDefined();
    signOut!.click();
    await vi.waitFor(() => expect(onSignedOut).toHaveBeenCalledTimes(1));
    expect(logout).toHaveBeenCalledTimes(1);
    host.remove();
  });

  it("is not shown on the ordinary panel, where the Identity panel has it", async () => {
    const { host, signOut } = await mount(false, vi.fn());
    expect(signOut).toBeUndefined();
    host.remove();
  });
});
