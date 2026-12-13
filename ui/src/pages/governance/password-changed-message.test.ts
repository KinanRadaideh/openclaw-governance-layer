/* @vitest-environment jsdom */

// OWASP row 1.2 on the VPS (2026-12-13): an ordinary password change succeeded (the ledger
// recorded it) but no "Password changed." showed. The page answered the change with its full
// identity reload, which puts "Loading" in place of the whole page; the password panel was
// rebuilt and its message lost. An ordinary change now refreshes quietly, and the forced
// change (a temporary password) still reloads the identity to give the whole page back.
import { afterEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { enGovernance } from "../../i18n/locales/en-governance.ts";
import type { GovernanceIdentity } from "./api.ts";
import "./governance-page.ts";

i18n.registerLocaleStrings("en", enGovernance);

type PageState = {
  identity: GovernanceIdentity | null;
  loading: boolean;
  updateComplete: Promise<unknown>;
  requestUpdate(): void;
} & HTMLElement;

const USER: GovernanceIdentity = { username: "SecTest1", role: "user", assignedAgents: [] };

function fakeApi(identity: GovernanceIdentity) {
  const pending = () => new Promise<never>(() => {});
  const api = new Proxy(
    {
      changePassword: vi.fn(async () => ({ ok: true, endedSessions: 0 })),
      whoami: vi.fn(async () => identity),
      mfaStatus: vi.fn(async () => ({ enabled: false })),
    } as Record<string, unknown>,
    // Every other read the page makes stays pending: the test is about the password panel.
    { get: (target, key: string) => target[key] ?? pending },
  );
  return api as Record<string, ReturnType<typeof vi.fn>>;
}

async function mount(identity: GovernanceIdentity) {
  const page = document.createElement("openclaw-governance-page") as PageState;
  const api = fakeApi(identity);
  Object.assign(page, { api: () => api });
  document.body.replaceChildren(page);
  await page.updateComplete;
  Object.assign(page, { loading: false, users: [], identity });
  page.requestUpdate();
  await page.updateComplete;
  const panel = page.querySelector("openclaw-governance-account-security") as HTMLElement & {
    updateComplete: Promise<unknown>;
  };
  await panel.updateComplete;
  return { page, api, panel };
}

function type(root: ParentNode, id: string, value: string) {
  const input = root.querySelector(`#${id}`) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function words(node: Node | null): string {
  return (node?.textContent ?? "").replace(/\s+/g, " ");
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("Password changed. stays on screen after an ordinary change", () => {
  it("shows the message, and the page never went to Loading", async () => {
    const { page, api, panel } = await mount(USER);
    type(panel, "governance-current-password", "Old-Kettle-4821");
    type(panel, "governance-new-password", "Green-Ladder-7395");
    type(panel, "governance-confirm-new-password", "Green-Ladder-7395");
    await (panel as unknown as { updateComplete: Promise<unknown> }).updateComplete;
    const button = [...panel.querySelectorAll("button")].find(
      (b) => words(b).trim() === "Change password",
    );
    button!.click();
    await vi.waitFor(() => expect(api.changePassword).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () => {
      await page.updateComplete;
      expect(words(page)).toContain("Password changed.");
    });
    expect(page.loading).toBe(false);
    // The same panel element, not a rebuilt one.
    expect(page.querySelector("openclaw-governance-account-security")).toBe(panel);
  });
});
