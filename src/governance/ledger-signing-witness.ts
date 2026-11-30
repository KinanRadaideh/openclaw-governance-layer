// Every dashboard remembers the ledger's signing key, and checks the next one itself (T89).
//
// **Why a browser, and why it must do the checking.** Forward-secure signing
// (`ledger-signing.ts`) stops a thief re-signing an ended period. It does not
// stop somebody who controls the server from discarding the whole lineage and
// making a new one, with new keys for every period and a history to match.
// Everything on the server would then agree with everything else. Only a copy
// of an earlier key held **somewhere else** can tell the two apart.
//
// The first design asked an operator to write the first public key down at
// install time. Kinan asked for one that needs nobody to do anything, so the
// anchor is *trust on first use*, as SSH's `known_hosts` is: the first time a
// browser sees this installation it keeps the running period's public key, and
// on every later visit the server must show an unbroken run of handovers from
// the key that browser remembers to today's. **The browser verifies those
// signatures itself**, with the public keys, so the answer does not depend on
// what the server says about its own history. A lineage rebuilt from nothing
// cannot link to a key a browser already holds.
//
// **What the server adds here.** Beside its own check the browser hands the
// remembered key back, with the receipt the installation gave for it: an HMAC
// under the ledger key over the period and the key, on the witness receipt's
// pattern (`ledger-witness.ts`). A receipt that verifies proves this
// installation once showed that key, so a lineage that names a different key
// for that period is written into the chain as a sealed alert for Root. A
// receipt that does not verify proves nothing to the server (the ledger key was
// replaced too, or the browser knew another installation), and no alert is
// written: a signed-in account must not be able to fabricate one. The browser
// still shows its own finding to whoever is looking.
//
// **What it cannot do.** A browser that first saw the installation after it was
// rebuilt trusts the rebuilt one. History older than the oldest key any browser
// remembers has no outside reference. Cleared site data starts again.
import { createHmac, timingSafeEqual } from "node:crypto";
import { appendIntegrityAlert, LEDGER_WITNESS_ACTION } from "./audit-ledger.js";
import { listLedgerIntegrityAlerts } from "./ledger-alerts.js";
import { loadLedgerKey, readLedgerKeyIfPresent } from "./ledger-key.js";
import {
  issueSignedLedgerHead,
  readSigningLineage,
  type SignedLedgerHead,
  type SigningLineageRecord,
} from "./ledger-signing.js";

/** What a browser keeps about the signing key and brings back. */
export type SigningAnchorClaim = { period: number; publicKey: string; keyReceipt: string };

export type SigningAnchorStatus =
  /** Nothing was brought back. */
  | "none"
  /** The lineage still names that key for that period. */
  | "consistent"
  /** The receipt is not one this installation's ledger key produces. */
  | "unverifiable"
  /** This installation showed that key, and its lineage now says otherwise; an alert is in the chain. */
  | "contradicted";

export type LedgerSigningWitness = {
  period: number;
  publicKey: string;
  startedAt: string;
  /** The installation's seal over the period and key, for the browser to bring back. */
  keyReceipt: string;
  /** The head as it is now, signed by the running period. `null` while the ledger is empty. */
  head: SignedLedgerHead | null;
  /**
   * The lineage from the period the browser remembers (inclusive) to the running
   * one, for the browser to verify. Only the running period when it remembers none.
   */
  lineage: SigningLineageRecord[];
  anchor: SigningAnchorStatus;
  alertSeq?: number;
};

const KEY_RECEIPT_LABEL = "openclaw-ledger-signing-key/v1";
const HEX_64 = /^[0-9a-f]{64}$/;

function keyReceiptFor(key: Buffer, period: number, publicKey: string): string {
  return createHmac("sha256", key)
    .update(`${KEY_RECEIPT_LABEL}\n${period}\n${publicKey}`)
    .digest("hex");
}

/** A browser's stored anchor, if its shape is one; anything else is ignored, as a receipt is. */
export function parseSigningAnchor(value: unknown): SigningAnchorClaim | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const { period, publicKey, keyReceipt } = value as Record<string, unknown>;
  if (
    typeof period !== "number" ||
    !Number.isInteger(period) ||
    period < 1 ||
    typeof publicKey !== "string" ||
    !HEX_64.test(publicKey) ||
    typeof keyReceipt !== "string" ||
    !HEX_64.test(keyReceipt)
  ) {
    return undefined;
  }
  return { period, publicKey, keyReceipt };
}

/** Concurrent reports of the same contradiction, in this process: one alert is the record. */
const inFlight = new Set<string>();

async function checkAnchor(
  groupId: string,
  claim: SigningAnchorClaim,
  lineage: readonly SigningLineageRecord[],
  reportedBy: string,
): Promise<{ status: SigningAnchorStatus; alertSeq?: number }> {
  const key = await readLedgerKeyIfPresent();
  if (!key) {
    return { status: "unverifiable" };
  }
  const expected = Buffer.from(keyReceiptFor(key, claim.period, claim.publicKey), "hex");
  if (!timingSafeEqual(expected, Buffer.from(claim.keyReceipt, "hex"))) {
    return { status: "unverifiable" };
  }
  const named = lineage.filter((record) => record.period === claim.period);
  if (named.length === 1 && named[0]?.publicKey === claim.publicKey) {
    return { status: "consistent" };
  }
  const subject = `signing-key:${claim.period}:${claim.publicKey}`;
  const already = (await listLedgerIntegrityAlerts(groupId)).find(
    (alert) => alert.subject === subject,
  );
  if (already || inFlight.has(subject)) {
    return { status: "contradicted", ...(already ? { alertSeq: already.seq } : {}) };
  }
  inFlight.add(subject);
  try {
    const found =
      named.length === 0
        ? `the signing history no longer has period ${claim.period}`
        : `the signing history now names key ${named[0]?.publicKey.slice(0, 16)} for that period`;
    const alert = await appendIntegrityAlert(groupId, {
      toolName: LEDGER_WITNESS_ACTION,
      ruleId: subject,
      resource:
        `Integrity alert: the dashboard of ${reportedBy} held this installation's receipt for the ` +
        `ledger signing key of period ${claim.period} (key ${claim.publicKey.slice(0, 16)}), but ${found}. ` +
        "The signing history was rebuilt or rolled back after that dashboard last saw it, so the " +
        "signed statements about the ledger are not the ones this installation first made. Root " +
        "must review and acknowledge it on the dashboard.",
    });
    return { status: "contradicted", alertSeq: alert.seq };
  } finally {
    inFlight.delete(subject);
  }
}

/**
 * The signing half of a witness exchange: checks the anchor a browser brought
 * back, and hands over what it needs to check the lineage itself and to keep.
 */
export async function witnessLedgerSigning(
  groupId: string,
  claim: SigningAnchorClaim | undefined,
  reportedBy: string,
): Promise<LedgerSigningWitness> {
  const { current, head } = await issueSignedLedgerHead(groupId);
  // Read after the head was signed, and cut at the period that signed it: a
  // rollover between the two would otherwise hand the browser a lineage that
  // ends one key past the one it is told is current.
  const records = (await readSigningLineage()).records.filter(
    (record) => record.period <= current.period,
  );
  const checked = claim
    ? await checkAnchor(groupId, claim, records, reportedBy)
    : { status: "none" as const };
  const from = claim && claim.period <= current.period ? claim.period : current.period;
  return {
    ...current,
    keyReceipt: keyReceiptFor(await loadLedgerKey(), current.period, current.publicKey),
    head: head ?? null,
    lineage: records.filter((record) => record.period >= from),
    anchor: checked.status,
    ...(checked.alertSeq !== undefined ? { alertSeq: checked.alertSeq } : {}),
  };
}
