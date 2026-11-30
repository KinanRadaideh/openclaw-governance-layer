/* @vitest-environment node */
// T89: this browser's own check of the ledger's signing history.
//
// The lineage and heads are made here with Node's Ed25519, in the server's
// message format, so the check under test (noble, in the browser) is pinned
// against a second implementation and not against itself.
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import type {
  GovernanceSignedLedgerHead,
  GovernanceSigningAnchor,
  GovernanceSigningLineageRecord,
  GovernanceSigningWitness,
} from "./api.ledger.ts";
import { browserSignatureVerifier, checkSigningLineage } from "./signing-anchor.ts";

type Period = { record: GovernanceSigningLineageRecord; privateKey: KeyObject };

function hexOf(key: KeyObject): string {
  return key.export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
}

/** A lineage of `count` periods, each handed over by the one before, as the server writes it. */
function lineageOf(count: number): Period[] {
  const periods: Period[] = [];
  for (let period = 1; period <= count; period += 1) {
    const pair = generateKeyPairSync("ed25519");
    const record: GovernanceSigningLineageRecord = {
      period,
      publicKey: hexOf(pair.publicKey),
      startedAt: `2026-11-${String(period).padStart(2, "0")}T00:00:00.000Z`,
    };
    const previous = periods.at(-1);
    if (previous) {
      record.handover = sign(
        null,
        Buffer.from(
          `openclaw-ledger-lineage/v1\n${record.period}\n${record.publicKey}\n${record.startedAt}\n${previous.record.publicKey}`,
        ),
        previous.privateKey,
      ).toString("hex");
    }
    periods.push({ record, privateKey: pair.privateKey });
  }
  return periods;
}

function headBy(period: Period, seq = 7): GovernanceSignedLedgerHead {
  const head = {
    groupId: "group-1",
    period: period.record.period,
    seq,
    hash: "a".repeat(64),
    signedAt: "2026-11-12T10:00:00.000Z",
    kind: "interim" as const,
  };
  return {
    ...head,
    signature: sign(
      null,
      Buffer.from(
        `openclaw-ledger-head/v1\n${head.groupId}\n${head.period}\n${head.seq}\n${head.hash}\n${head.signedAt}\n${head.kind}`,
      ),
      period.privateKey,
    ).toString("hex"),
  };
}

function witnessOf(periods: Period[], from = 1): GovernanceSigningWitness {
  const current = periods.at(-1)!;
  return {
    period: current.record.period,
    publicKey: current.record.publicKey,
    startedAt: current.record.startedAt,
    keyReceipt: "c".repeat(64),
    head: headBy(current),
    lineage: periods.filter((p) => p.record.period >= from).map((p) => p.record),
    anchor: "consistent",
  };
}

function anchorAt(period: Period): GovernanceSigningAnchor {
  return {
    period: period.record.period,
    publicKey: period.record.publicKey,
    keyReceipt: "c".repeat(64),
    seenAt: "2026-11-01T09:00:00.000Z",
  };
}

describe("the browser's own check of the signing history", () => {
  it("has a signature verifier in a context with SHA-512", () => {
    expect(browserSignatureVerifier()).toBeTypeOf("function");
  });

  it("trusts on first use", async () => {
    expect(await checkSigningLineage(undefined, witnessOf(lineageOf(2)))).toEqual({
      status: "first",
    });
  });

  it("accepts an unbroken run of handovers from the key it remembers", async () => {
    const periods = lineageOf(4);
    expect(await checkSigningLineage(anchorAt(periods[0]!), witnessOf(periods))).toEqual({
      status: "continues",
      checked: "signatures",
    });
    // Remembering a later period needs only the handovers after it.
    expect(await checkSigningLineage(anchorAt(periods[2]!), witnessOf(periods, 3))).toEqual({
      status: "continues",
      checked: "signatures",
    });
    // The same period still running: nothing to hand over.
    expect(await checkSigningLineage(anchorAt(periods[3]!), witnessOf(periods, 4))).toEqual({
      status: "continues",
      checked: "signatures",
    });
  });

  it("refuses a history rebuilt from nothing", async () => {
    const original = lineageOf(2);
    const rebuilt = lineageOf(3);
    expect(await checkSigningLineage(anchorAt(original[0]!), witnessOf(rebuilt))).toEqual({
      status: "broken",
      reason: "different-key",
      period: 1,
    });
  });

  it("refuses a rebuilt history that copies the remembered public key in", async () => {
    // Public keys are public: the attacker keeps period 1's record and forges the rest.
    const original = lineageOf(3);
    const forged = lineageOf(3);
    const spliced = [original[0]!, forged[1]!, forged[2]!];
    expect(await checkSigningLineage(anchorAt(original[0]!), witnessOf(spliced))).toEqual({
      status: "broken",
      reason: "handover",
      period: 2,
    });
  });

  it("refuses a handover signed for a different key", async () => {
    const periods = lineageOf(3);
    const other = lineageOf(1)[0]!;
    const witness = witnessOf(periods);
    // Period 2's key swapped under period 1's genuine signature.
    witness.lineage[1] = { ...witness.lineage[1]!, publicKey: other.record.publicKey };
    expect(await checkSigningLineage(anchorAt(periods[0]!), witness)).toMatchObject({
      status: "broken",
      reason: "handover",
      period: 2,
    });
  });

  it("refuses a history with a period missing, repeated, or begun with no handover", async () => {
    const periods = lineageOf(4);
    const anchor = anchorAt(periods[0]!);
    const missing = witnessOf(periods);
    missing.lineage.splice(2, 1);
    expect(await checkSigningLineage(anchor, missing)).toMatchObject({
      reason: "handover",
      period: 3,
    });

    const repeated = witnessOf(periods);
    repeated.lineage.push({ ...repeated.lineage[1]! });
    expect(await checkSigningLineage(anchor, repeated)).toMatchObject({
      reason: "handover",
      period: 2,
    });

    const unsigned = witnessOf(periods);
    delete unsigned.lineage[2]!.handover;
    expect(await checkSigningLineage(anchor, unsigned)).toMatchObject({
      reason: "handover",
      period: 3,
    });
  });

  it("refuses a history that ends earlier than the period it remembers", async () => {
    const periods = lineageOf(3);
    expect(
      await checkSigningLineage(anchorAt(periods[2]!), witnessOf(periods.slice(0, 2))),
    ).toEqual({ status: "broken", reason: "rolled-back", period: 3 });
  });

  it("refuses a server that names a current key the history does not end at", async () => {
    const periods = lineageOf(2);
    const witness = witnessOf(periods);
    witness.publicKey = lineageOf(1)[0]!.record.publicKey;
    expect(await checkSigningLineage(anchorAt(periods[0]!), witness)).toMatchObject({
      status: "broken",
      reason: "not-current",
    });
  });

  it("refuses a server that cannot sign with the key its history ends at", async () => {
    const periods = lineageOf(2);
    const witness = witnessOf(periods);
    // A copy of the genuine public records, held by somebody without the private key.
    witness.head = headBy(lineageOf(2)[1]!);
    expect(await checkSigningLineage(anchorAt(periods[0]!), witness)).toEqual({
      status: "broken",
      reason: "head",
      period: 2,
    });
    witness.head = { ...headBy(periods[1]!), seq: 8 };
    expect(await checkSigningLineage(anchorAt(periods[0]!), witness)).toMatchObject({
      reason: "head",
    });
    // An empty ledger has no head to sign; the handovers are still checked.
    witness.head = null;
    expect(await checkSigningLineage(anchorAt(periods[0]!), witness)).toMatchObject({
      status: "continues",
    });
  });

  it("without SHA-512 it still compares keys, and says that is all it did", async () => {
    const periods = lineageOf(3);
    expect(await checkSigningLineage(anchorAt(periods[0]!), witnessOf(periods), null)).toEqual({
      status: "continues",
      checked: "keys-only",
    });
    expect(
      await checkSigningLineage(anchorAt(lineageOf(1)[0]!), witnessOf(periods), null),
    ).toMatchObject({ status: "broken", reason: "different-key" });
  });
});
