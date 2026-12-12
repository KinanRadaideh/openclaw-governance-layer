// OWASP SCP AM-34 (2026-12-09): the two-factor panel loads its status once its API client is set,
// however late the parent sets it.
import { render, html } from "lit";
import { describe, expect, it, vi } from "vitest";
import "./mfa-panel.ts";
import type { GovernanceMfaPanel } from "./mfa-panel.ts";

describe("openclaw-governance-mfa", () => {
  it("reads the status when the client is set after connection", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    render(html`<openclaw-governance-mfa></openclaw-governance-mfa>`, host);
    const panel = host.querySelector("openclaw-governance-mfa") as GovernanceMfaPanel;
    const mfaStatus = vi.fn().mockResolvedValue({ enabled: true });
    panel.api = () => ({ mfaStatus }) as never;
    await panel.updateComplete;
    await vi.waitFor(() => expect(mfaStatus).toHaveBeenCalledTimes(1));
    await panel.updateComplete;
    expect(panel.textContent).toMatch(/On: signing in asks for a code|governance\.security\.mfaOn/);
    host.remove();
  });
});
