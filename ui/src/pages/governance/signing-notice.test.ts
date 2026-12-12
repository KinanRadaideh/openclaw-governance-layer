/* @vitest-environment jsdom */
// T89 on the page: the browser remembers the signing key, keeps it when the
// history does not continue, and gives it up only on a confirmed, recorded act.
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { render, type ReactiveControllerHost } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { enGovernance } from "../../i18n/locales/en-governance.ts";
import {
  GovernanceApi,
  type GovernanceIdentity,
  type GovernanceLedgerVerification,
  type GovernanceSigningAnchor,
  type GovernanceSigningWitness,
  type GovernanceWitnessResult,
} from "./api.ts";
import { IntegrityController } from "./integrity-controller.ts";
import { renderIntegrityAlerts } from "./panels/integrity-panel.ts";
import { renderLedgerSection } from "./panels/oversight-panels.ts";
import { SIGNING_ANCHOR_STORAGE_KEY } from "./signing-anchor.ts";

const confirm = vi.hoisted(() => ({ answer: true, calls: [] as Array<{ message: string }> }));
vi.mock("../../components/confirm-dialog.ts", () => ({
  showConfirmDialog: async (options: { message: string }) => {
    confirm.calls.push(options);
    return confirm.answer;
  },
}));

// The UI tests share one module cache per worker (`isolate: false`), so when another file has
// already loaded the controller with the real dialog, the mock above never binds and the real
// dialog opens instead (found 2026-12-09: the governance UI folder failed here whenever one more
// file shifted the workers' order, even a one-line placeholder). This answers the real dialog the
// way the mock would, so the test means the same thing in either ordering.
let dialogAnswerer: MutationObserver | undefined;
function answerRealDialogs(): void {
  dialogAnswerer = new MutationObserver(() => {
    for (const modal of document.querySelectorAll<HTMLElement>("openclaw-modal-dialog")) {
      if (modal.dataset.answered) {
        continue;
      }
      const buttons = modal.querySelectorAll<HTMLButtonElement>(".exec-approval-actions button");
      if (buttons.length < 2) {
        continue;
      }
      modal.dataset.answered = "true";
      confirm.calls.push({ message: modal.getAttribute("description") ?? "" });
      buttons[confirm.answer ? 0 : 1]!.click();
    }
  });
  dialogAnswerer.observe(document.body, { childList: true, subtree: true });
}

// Real keys and a real handover, in the server's format: jsdom has SHA-512, so
// the controller verifies the signature and a made-up one would be refused.
function keyPair(): { publicKey: string; privateKey: KeyObject } {
  const pair = generateKeyPairSync("ed25519");
  return {
    publicKey: pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex"),
    privateKey: pair.privateKey,
  };
}
const FIRST = keyPair();
const SECOND = keyPair();
const KEY_1 = FIRST.publicKey;
const KEY_2 = SECOND.publicKey;
const OTHER = keyPair().publicKey;
const HANDOVER = sign(
  null,
  Buffer.from(`openclaw-ledger-lineage/v1
2
${KEY_2}
2026-11-12T00:00:00.000Z
${KEY_1}`),
  FIRST.privateKey,
).toString("hex");

/** A server in period 2 whose lineage runs 1 → 2. */
function signingAt(overrides: Partial<GovernanceSigningWitness> = {}): GovernanceSigningWitness {
  return {
    period: 2,
    publicKey: KEY_2,
    startedAt: "2026-11-12T00:00:00.000Z",
    keyReceipt: "c".repeat(64),
    head: null,
    lineage: [
      { period: 1, publicKey: KEY_1, startedAt: "2026-11-11T00:00:00.000Z" },
      {
        period: 2,
        publicKey: KEY_2,
        startedAt: "2026-11-12T00:00:00.000Z",
        handover: HANDOVER,
      },
    ],
    anchor: "consistent",
    ...overrides,
  };
}

const REMEMBERED: GovernanceSigningAnchor = {
  period: 1,
  publicKey: KEY_1,
  keyReceipt: "b".repeat(64),
  seenAt: "2026-11-11T08:00:00.000Z",
};

function stored(): GovernanceSigningAnchor | null {
  return JSON.parse(window.localStorage.getItem(SIGNING_ANCHOR_STORAGE_KEY) ?? "null");
}

function harness(role: GovernanceIdentity["role"] = "viewer") {
  let identity: GovernanceIdentity | null = { username: "vera", role };
  const api = new GovernanceApi("", null);
  let witness: GovernanceWitnessResult = { status: "none", head: null, signing: signingAt() };
  const witnessLedger = vi.spyOn(api, "witnessLedger").mockImplementation(async () => witness);
  vi.spyOn(api, "integrityAlerts").mockImplementation(async () => ({ alerts: [] }));
  const accept = vi
    .spyOn(api, "acceptSigningHistory")
    .mockImplementation(async () => ({ ok: true }));
  const host = Object.assign(document.createElement("div"), {
    addController: vi.fn(),
    removeController: vi.fn(),
    requestUpdate: vi.fn(),
    updateComplete: Promise.resolve(true),
  }) as unknown as ReactiveControllerHost & HTMLDivElement & { updateComplete: Promise<unknown> };
  document.body.append(host);
  const controller = new IntegrityController(host, {
    api: () => api,
    identity: () => identity,
    onSessionLost: vi.fn(),
  });
  return {
    controller,
    host,
    witnessLedger,
    accept,
    draw: () => render(renderIntegrityAlerts(controller.slice()), host),
    notice: () => host.querySelector("#governance-signing-notice"),
    setSigning: (signing: GovernanceSigningWitness | null) => {
      witness = { status: "none", head: null, signing };
    },
    signOutAndIn: () => {
      identity = null;
      controller.forget();
      identity = { username: "vera", role };
    },
  };
}

beforeEach(() => {
  i18n.registerLocaleStrings("en", enGovernance);
  window.localStorage.clear();
  confirm.answer = true;
  confirm.calls.length = 0;
  answerRealDialogs();
});

afterEach(() => {
  dialogAnswerer?.disconnect();
  dialogAnswerer = undefined;
  document.body.replaceChildren();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("the browser's memory of the signing key", () => {
  it("keeps the running key on first sight, and brings it back on the next sign-in", async () => {
    const page = harness();
    await page.controller.refresh();
    expect(page.witnessLedger).toHaveBeenCalledWith(undefined, undefined);
    expect(stored()).toMatchObject({ period: 2, publicKey: KEY_2, keyReceipt: "c".repeat(64) });
    page.draw();
    expect(page.notice()).toBeNull();

    page.signOutAndIn();
    await page.controller.refresh();
    expect(page.witnessLedger.mock.lastCall?.[1]).toMatchObject({ period: 2, publicKey: KEY_2 });
  });

  it("moves on to the new key when the history continues from the one it remembers", async () => {
    window.localStorage.setItem(SIGNING_ANCHOR_STORAGE_KEY, JSON.stringify(REMEMBERED));
    const page = harness();
    await page.controller.refresh();
    expect(stored()).toMatchObject({ period: 2, publicKey: KEY_2 });
    page.draw();
    expect(page.notice()).toBeNull();
  });

  it("keeps the remembered key and tells every tier when the history does not continue", async () => {
    window.localStorage.setItem(SIGNING_ANCHOR_STORAGE_KEY, JSON.stringify(REMEMBERED));
    const page = harness("viewer");
    // A history rebuilt from nothing: a different key for period 1.
    page.setSigning(
      signingAt({
        anchor: "unverifiable",
        lineage: [
          { period: 1, publicKey: OTHER, startedAt: "2026-11-11T00:00:00.000Z" },
          {
            period: 2,
            publicKey: KEY_2,
            startedAt: "2026-11-12T00:00:00.000Z",
            handover: HANDOVER,
          },
        ],
      }),
    );
    await page.controller.refresh();
    page.draw();
    const notice = page.notice();
    expect(notice?.getAttribute("role")).toBe("alert");
    expect(notice?.textContent).toContain("signing period 1");
    expect(notice?.textContent).toContain("names a different key for that period");
    expect(notice?.textContent).toContain("Tell Root");
    // The server could not prove it, so nothing claims a record was made.
    expect(notice?.textContent).not.toContain("recorded in the ledger");
    // The memory is not overwritten by the history it does not trust.
    expect(stored()).toEqual(REMEMBERED);

    // And it is there again on the next sign-in.
    page.signOutAndIn();
    page.draw();
    expect(page.notice()).toBeNull();
    await page.controller.refresh();
    page.draw();
    expect(page.notice()).not.toBeNull();
    expect(stored()).toEqual(REMEMBERED);
  });

  it("says so when the server proved it too and recorded an alert", async () => {
    window.localStorage.setItem(SIGNING_ANCHOR_STORAGE_KEY, JSON.stringify(REMEMBERED));
    const page = harness();
    page.setSigning(
      signingAt({
        period: 1,
        publicKey: OTHER,
        anchor: "contradicted",
        alertSeq: 12,
        lineage: [{ period: 1, publicKey: OTHER, startedAt: "2026-11-11T00:00:00.000Z" }],
      }),
    );
    await page.controller.refresh();
    page.draw();
    expect(page.notice()?.textContent).toContain("recorded in the ledger as an integrity alert");
  });

  it("names the period a broken handover stops at", async () => {
    window.localStorage.setItem(SIGNING_ANCHOR_STORAGE_KEY, JSON.stringify(REMEMBERED));
    const page = harness();
    const signing = signingAt();
    delete signing.lineage[1]!.handover;
    page.setSigning(signing);
    await page.controller.refresh();
    page.draw();
    expect(page.notice()?.textContent).toContain("period 2 was not signed over");
  });

  it("gives the remembered key up only when confirmed, and only after it is recorded", async () => {
    window.localStorage.setItem(SIGNING_ANCHOR_STORAGE_KEY, JSON.stringify(REMEMBERED));
    const page = harness();
    page.setSigning(signingAt({ period: 1, publicKey: OTHER, lineage: [] }));
    await page.controller.refresh();
    page.draw();
    const button = () => page.notice()?.querySelector("button") as HTMLButtonElement;

    // Declined: nothing is recorded and nothing is forgotten.
    confirm.answer = false;
    button().click();
    await vi.waitFor(() => expect(confirm.calls).toHaveLength(1));
    expect(confirm.calls[0]?.message).toContain("recorded in the audit ledger under your name");
    expect(page.accept).not.toHaveBeenCalled();
    expect(stored()).toEqual(REMEMBERED);

    // Confirmed, but the record cannot be written: the key stays, and the reason is shown.
    confirm.answer = true;
    page.accept.mockRejectedValueOnce(new Error("The ledger could not be written."));
    button().click();
    await vi.waitFor(() => {
      page.draw();
      expect(page.notice()?.textContent).toContain("The ledger could not be written.");
    });
    expect(stored()).toEqual(REMEMBERED);

    // Confirmed and recorded: the key the browser gave up is the one named to the server.
    button().click();
    await vi.waitFor(() => expect(stored()).toMatchObject({ period: 1, publicKey: OTHER }));
    expect(page.accept).toHaveBeenLastCalledWith(1, KEY_1);
    page.draw();
    expect(page.notice()).toBeNull();
  });

  it("a server that sends no signing half changes nothing", async () => {
    window.localStorage.setItem(SIGNING_ANCHOR_STORAGE_KEY, JSON.stringify(REMEMBERED));
    const page = harness();
    page.setSigning(null);
    await page.controller.refresh();
    page.draw();
    expect(page.notice()).toBeNull();
    expect(stored()).toEqual(REMEMBERED);
  });

  it("ignores a stored value that is not an anchor", async () => {
    window.localStorage.setItem(SIGNING_ANCHOR_STORAGE_KEY, "{not json");
    const page = harness();
    await page.controller.refresh();
    expect(page.witnessLedger).toHaveBeenCalledWith(undefined, undefined);
    expect(stored()).toMatchObject({ period: 2 });
  });
});

describe("the signed-history verdict in the ledger section", () => {
  const CHAIN: GovernanceLedgerVerification = { ok: true, entriesChecked: 9 };

  function drawLedger(verification: GovernanceLedgerVerification): HTMLElement {
    const host = document.createElement("div");
    document.body.append(host);
    render(
      renderLedgerSection({
        ledger: [],
        verification,
        onVerify: () => {},
        ledgerFilter: "all",
        onFilter: () => {},
      } as unknown as Parameters<typeof renderLedgerSection>[0]),
      host,
    );
    return host;
  }

  it("states how far the signed history reaches", () => {
    const text = drawLedger({
      ...CHAIN,
      signing: {
        established: true,
        ok: true,
        currentPeriod: 3,
        currentStartedAt: "2026-11-12T00:00:00.000Z",
        periodsChecked: 2,
        signedThroughSeq: 7,
        breaks: [],
        problems: [],
      },
    }).textContent;
    expect(text).toContain("Signed history");
    expect(text).toContain("Agrees (2)");
    expect(text).toContain("Agrees with what 2 ended periods signed, through entry #7");
    expect(text).toContain("until period 3 ends");
  });

  it("does not call a history with nothing signed yet verified", () => {
    const text = drawLedger({
      ...CHAIN,
      signing: {
        established: true,
        ok: true,
        currentPeriod: 1,
        currentStartedAt: "2026-11-12T00:00:00.000Z",
        periodsChecked: 0,
        breaks: [],
        problems: [],
      },
    }).textContent;
    expect(text).toContain("Nothing signed yet");
    expect(text).toContain("protected by the ledger's key alone");
    expect(text).not.toContain("Agrees (");
  });

  it("lists what does not agree, and states breaks beside the verdict", () => {
    const text = drawLedger({
      ...CHAIN,
      signing: {
        established: true,
        ok: false,
        currentPeriod: 4,
        periodsChecked: 2,
        breaks: [3],
        problems: [
          "period 1 signed that entry #2 had fingerprint aaaa, and the ledger's entry #2 now has bbbb",
        ],
      },
    }).textContent;
    expect(text).toContain("Does not agree");
    // Found live: the "Agrees with what … signed" evidence line under a
    // "Does not agree" badge read as the row contradicting itself.
    expect(text).not.toContain("Agrees with what");
    expect(text).toContain("period 1 signed that entry #2");
    expect(text).toContain("Signing period(s) 3 began with no handover");
  });

  it("draws nothing for a server that has not begun signing", () => {
    const text = drawLedger({
      ...CHAIN,
      signing: { established: false, ok: true, periodsChecked: 0, breaks: [], problems: [] },
    }).textContent;
    expect(text).not.toContain("Signed history");
  });
});

// Added after the first mutation sweep: M27 survived it.
describe("the server's proven contradiction, when this browser's own check passes", () => {
  it("shows the notice and keeps the memory on the server's verdict alone", async () => {
    // The browser's own check of this lineage passes (a genuine handover), but
    // the server proved the remembered key contradicts its signing history and
    // wrote the alert. Defence in depth: the notice must not depend on the two
    // agreeing, so the server's proof alone raises it.
    window.localStorage.setItem(SIGNING_ANCHOR_STORAGE_KEY, JSON.stringify(REMEMBERED));
    const page = harness();
    page.setSigning(signingAt({ anchor: "contradicted", alertSeq: 7 }));
    await page.controller.refresh();
    page.draw();
    expect(page.notice()).not.toBeNull();
    expect(page.notice()?.textContent).toContain("recorded in the ledger as an integrity alert");
    expect(stored()).toEqual(REMEMBERED);
  });
});

// Second round (2026-11-13): the installation chain's own signed-history row.
describe("the installation chain's signed history", () => {
  it("draws its own row beside the installation verdict, and speaks both", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const signing = {
      established: true,
      ok: true,
      currentPeriod: 2,
      currentStartedAt: "2026-11-13T00:00:00.000Z",
      periodsChecked: 1,
      signedThroughSeq: 6,
      breaks: [],
      problems: [],
    };
    render(
      renderLedgerSection({
        ledger: [],
        verification: {
          ok: true,
          entriesChecked: 9,
          signing,
          installation: { ok: true, entriesChecked: 6, signing },
        },
        onVerify: () => {},
        ledgerFilter: "all",
        onFilter: () => {},
      } as unknown as Parameters<typeof renderLedgerSection>[0]),
      host,
    );
    const text = host.textContent ?? "";
    expect(text).toContain("Installation ledger signed history");
    // Two rows, one per chain, each with its own verdict.
    expect(text.split("Agrees with what 1 ended period signed").length - 1).toBe(2);
    // The spoken verdict names the signed history beside the chains'.
    expect(text).toContain("Signed history: Agrees (1)");
  });
});
