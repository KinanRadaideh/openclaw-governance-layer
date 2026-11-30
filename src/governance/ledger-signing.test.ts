// T89: signing periods on top of the HMAC chain, and the browser's anchor.
import { generateKeyPairSync } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  appendLedgerEntry,
  LEDGER_SIGNING_BREAK_ACTION,
  setLedgerRotateBytesForTests,
  resetLedgerCursorForTests,
  verifyLedgerChain,
  type LedgerEntry,
} from "./audit-ledger.js";
import {
  acknowledgeLedgerAlert,
  listLedgerIntegrityAlerts,
  resetLedgerAlertIndexForTests,
  unacknowledgedLedgerAlerts,
} from "./ledger-alerts.js";
import { resetLedgerKeyCacheForTests } from "./ledger-key.js";
import { lineageProblems, verifyLedgerSigning } from "./ledger-signing-verify.js";
import {
  parseSigningAnchor,
  witnessLedgerSigning,
  type LedgerSigningWitness,
  type SigningAnchorClaim,
} from "./ledger-signing-witness.js";
import {
  ensureLedgerSigning,
  headMessage,
  ledgerSigningPeriodMs,
  ledgerSigningLineagePath,
  lineageMessage,
  readClosingHeads,
  readSigningLineage,
  resetLedgerSigningForTests,
  rollLedgerSigningIfDue,
  setLedgerSigningPeriodMsForTests,
  signatureIsValid,
} from "./ledger-signing.js";
import {
  groupDir,
  INSTALLATION_LEDGER_GROUP,
  ledgerCheckpointFilePath,
  ledgerFilePath,
  ledgerKeyFilePath,
  ledgerSignedHeadsFilePath,
  ledgerSigningDir,
} from "./paths.js";
import { seedGroupWithOwner } from "./test-group.js";

let dir: string;
let GROUP: string;
const WHO = "rooty (root)";
/** Long enough that nothing rolls over unless a test ends the period itself. */
const LONG = 3_600_000;

function resetProcess(): void {
  resetLedgerKeyCacheForTests();
  resetLedgerCursorForTests();
  resetLedgerAlertIndexForTests();
  resetLedgerSigningForTests();
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-signing-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  // With its Administrator kept: a signing break is written to every organisation that has accounts.
  GROUP = (await seedGroupWithOwner(["agent-a"])).groupId;
  resetProcess();
  setLedgerSigningPeriodMsForTests(LONG);
});

afterEach(async () => {
  setLedgerSigningPeriodMsForTests(undefined);
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  resetProcess();
  await rm(dir, { recursive: true, force: true });
});

async function append(resource: string, groupId = GROUP): Promise<LedgerEntry> {
  return appendLedgerEntry(groupId, {
    agentId: "agent-a",
    toolName: "exec",
    resourceKind: "command",
    resource,
    ruleId: "default-deny",
    decision: "deny",
  });
}

async function entries(): Promise<LedgerEntry[]> {
  return (await readFile(ledgerFilePath(GROUP), "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as LedgerEntry);
}

/**
 * Ends the running period now: the period length drops to nothing, the rollover
 * runs, and the length goes back so the new period stays open.
 */
async function endPeriod(): Promise<void> {
  setLedgerSigningPeriodMsForTests(0);
  resetLedgerSigningForTests();
  await ensureLedgerSigning();
  setLedgerSigningPeriodMsForTests(LONG);
  resetLedgerSigningForTests();
}

/** What a thief holding the ledger key does: cut the ledger, rewind the checkpoint to match. */
async function cutAndCoverTracks(keep: number): Promise<void> {
  const kept = (await entries()).slice(0, keep);
  await writeFile(ledgerFilePath(GROUP), kept.map((e) => `${JSON.stringify(e)}\n`).join(""));
  const file = JSON.parse(await readFile(ledgerCheckpointFilePath(), "utf8"));
  const last = kept.at(-1) as LedgerEntry;
  file[GROUP] = { seq: last.seq, hash: last.hash, updatedAt: new Date().toISOString() };
  await writeFile(ledgerCheckpointFilePath(), JSON.stringify(file));
  resetLedgerCursorForTests();
  resetLedgerAlertIndexForTests();
}

function anchorOf(witness: LedgerSigningWitness): SigningAnchorClaim {
  return { period: witness.period, publicKey: witness.publicKey, keyReceipt: witness.keyReceipt };
}

describe("signing periods", () => {
  it("an installation that only appends never begins signing", async () => {
    await append("one");
    await append("two");
    await rollLedgerSigningIfDue();
    expect(existsSync(ledgerSigningDir())).toBe(false);
    expect(await verifyLedgerSigning(GROUP)).toEqual({
      established: false,
      ok: true,
      periodsChecked: 0,
      breaks: [],
      problems: [],
    });
  });

  it("the first dashboard begins period 1, with nothing to hand over", async () => {
    await append("one");
    const witness = await witnessLedgerSigning(GROUP, undefined, WHO);
    expect(witness.period).toBe(1);
    expect(witness.anchor).toBe("none");
    expect(witness.lineage).toEqual([
      { period: 1, publicKey: witness.publicKey, startedAt: witness.startedAt },
    ]);
    expect((await readSigningLineage()).records).toEqual(witness.lineage);
    // The head it hands over is the ledger's, signed by the key it names.
    expect(witness.head).toMatchObject({ groupId: GROUP, period: 1, seq: 1, kind: "interim" });
    const { signature, ...statement } = witness.head!;
    expect(signatureIsValid(headMessage(statement), signature, witness.publicKey)).toBe(true);
    expect(
      signatureIsValid(headMessage({ ...statement, seq: 2 }), signature, witness.publicKey),
    ).toBe(false);
  });

  it("ending a period signs every group's head, hands over, and destroys the key", async () => {
    await append("one");
    await append("two");
    await append("unregistered", INSTALLATION_LEDGER_GROUP);
    const first = await ensureLedgerSigning();
    const keyFile = join(ledgerSigningDir(), "current.json");
    const firstPrivate = JSON.parse(await readFile(keyFile, "utf8")).privateKey as string;

    await endPeriod();

    const lineage = (await readSigningLineage()).records;
    expect(lineage.map((record) => record.period)).toEqual([1, 2]);
    expect(lineage[0]?.publicKey).toBe(first.publicKey);
    expect(
      signatureIsValid(
        lineageMessage(lineage[1]!, first.publicKey),
        lineage[1]!.handover!,
        first.publicKey,
      ),
    ).toBe(true);
    expect(lineageProblems(lineage)).toEqual([]);

    const head = (await entries()).at(-1)!;
    const closing = (await readClosingHeads(GROUP)).heads;
    expect(closing).toHaveLength(1);
    expect(closing[0]).toMatchObject({
      period: 1,
      seq: head.seq,
      hash: head.hash,
      kind: "closing",
    });
    const { signature, ...statement } = closing[0]!;
    expect(signatureIsValid(headMessage(statement), signature, first.publicKey)).toBe(true);
    // The installation's own chain is closed too.
    expect((await readClosingHeads(INSTALLATION_LEDGER_GROUP)).heads).toHaveLength(1);

    // The old private key is in no file under the signing directory.
    const stored = JSON.parse(await readFile(keyFile, "utf8"));
    expect(stored.period).toBe(2);
    expect(stored.privateKey).not.toBe(firstPrivate);
    expect(existsSync(join(ledgerSigningDir(), "next.json"))).toBe(false);
    expect(await readFile(ledgerSigningLineagePath(), "utf8")).not.toContain(firstPrivate);
  });

  it("an append closes a period that is due, with no dashboard open", async () => {
    await append("one");
    await ensureLedgerSigning();
    setLedgerSigningPeriodMsForTests(0);
    resetLedgerSigningForTests();
    await append("two");
    setLedgerSigningPeriodMsForTests(LONG);
    expect((await readSigningLineage()).records).toHaveLength(2);
    // Closed before the entry that triggered it went in.
    expect((await readClosingHeads(GROUP)).heads[0]).toMatchObject({ period: 1, seq: 1 });
    expect((await verifyLedgerChain(GROUP)).ok).toBe(true);
  });

  it("an empty ledger is closed as empty", async () => {
    await ensureLedgerSigning();
    await endPeriod();
    expect((await readClosingHeads(GROUP)).heads[0]).toMatchObject({
      period: 1,
      seq: 0,
      hash: "0".repeat(64),
    });
    expect((await verifyLedgerSigning(GROUP)).ok).toBe(true);
  });

  it("a rollover that died after naming the next key is finished, not repeated", async () => {
    await append("one");
    await ensureLedgerSigning();
    const keyFile = join(ledgerSigningDir(), "current.json");
    const oldKey = await readFile(keyFile, "utf8");
    await endPeriod();
    // As it was the instant before the old key was destroyed.
    await rename(keyFile, join(ledgerSigningDir(), "next.json"));
    await writeFile(keyFile, oldKey);
    resetLedgerSigningForTests();

    expect((await ensureLedgerSigning()).period).toBe(2);
    expect((await readSigningLineage()).records).toHaveLength(2);
    expect(await readFile(keyFile, "utf8")).not.toBe(oldKey);
    expect(existsSync(join(ledgerSigningDir(), "next.json"))).toBe(false);
    expect((await verifyLedgerSigning(GROUP)).ok).toBe(true);
  });

  it("a lost signing key begins a new period with no handover, and leaves a sealed alert", async () => {
    await append("one");
    await ensureLedgerSigning();
    await endPeriod();
    // What a restore from a backup that leaves the private key out looks like.
    await rm(join(ledgerSigningDir(), "current.json"));
    resetLedgerSigningForTests();

    // Nothing stops: the ledger is still written.
    await append("two");
    expect((await ensureLedgerSigning()).period).toBe(3);
    const lineage = (await readSigningLineage()).records;
    expect(lineage[2]?.handover).toBeUndefined();

    // Stated beside the verdict, not as a failure of it: the break has its own alert.
    const verdict = await verifyLedgerSigning(GROUP);
    expect(verdict.breaks).toEqual([3]);
    expect(verdict.problems).toEqual([]);
    expect(verdict.ok).toBe(true);

    const alerts = await unacknowledgedLedgerAlerts(GROUP);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.action).toBe(LEDGER_SIGNING_BREAK_ACTION);
    expect(alerts[0]?.subject).toBe("signing-break:3");
    expect(alerts[0]?.summary).toContain("the ledger signing key of period 2 could not be used");
    // The chain itself is intact, and its verifier does not count this alert against it.
    const chain = await verifyLedgerChain(GROUP);
    expect(chain.ok).toBe(true);
    expect(chain.alerts ?? []).toEqual([]);

    // Root's acknowledgement, with the reason, is the recorded procedure.
    await acknowledgeLedgerAlert(GROUP, {
      seq: alerts[0]!.seq,
      reason: "restored from the 11 November backup, which leaves the signing key out",
      actor: { name: "rooty", role: "root" },
    });
    expect(await unacknowledgedLedgerAlerts(GROUP)).toEqual([]);

    // The periods after the break are checked as before.
    await endPeriod();
    const later = await verifyLedgerSigning(GROUP);
    expect(later).toMatchObject({ ok: true, breaks: [3], currentPeriod: 4 });
    expect((await readClosingHeads(GROUP)).heads.map((head) => head.period)).toEqual([1, 3]);
  });

  it("a signing key file that is not the key the history names is treated as lost", async () => {
    await append("one");
    await ensureLedgerSigning();
    const keyFile = join(ledgerSigningDir(), "current.json");
    const stored = JSON.parse(await readFile(keyFile, "utf8"));
    await endPeriod();
    // Period 1's key put back where period 2's should be.
    await writeFile(keyFile, JSON.stringify(stored));
    resetLedgerSigningForTests();
    expect((await ensureLedgerSigning()).period).toBe(3);
    expect((await verifyLedgerSigning(GROUP)).breaks).toEqual([3]);
    // And one overwritten with something that is not a key at all.
    await writeFile(keyFile, "not a key");
    resetLedgerSigningForTests();
    expect((await ensureLedgerSigning()).period).toBe(4);
    expect((await verifyLedgerSigning(GROUP)).breaks).toEqual([3, 4]);
  });
});

describe("the ledger against what ended periods signed", () => {
  async function threePeriods(): Promise<void> {
    await append("one");
    await append("two");
    await ensureLedgerSigning();
    await endPeriod(); // period 1 signed #2
    await append("three");
    await append("four");
    await endPeriod(); // period 2 signed #4
    await append("five");
  }

  it("an untouched ledger agrees, and reports how far the signed history reaches", async () => {
    await threePeriods();
    expect(await verifyLedgerSigning(GROUP)).toMatchObject({
      established: true,
      ok: true,
      currentPeriod: 3,
      periodsChecked: 2,
      signedThroughSeq: 4,
      problems: [],
    });
  });

  it("a history rewritten with the ledger key verifies as a chain and fails here", async () => {
    await threePeriods();
    // The thief holds the HMAC key: cut back into period 1 and write a different history on.
    await cutAndCoverTracks(1);
    await append("forged two");
    await append("forged three");
    await append("forged four");
    expect((await verifyLedgerChain(GROUP)).ok).toBe(true);

    const verdict = await verifyLedgerSigning(GROUP);
    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toHaveLength(2);
    expect(verdict.problems[0]).toContain("period 1 signed that entry #2");
    expect(verdict.problems[0]).toContain("rewritten after that period ended");
    expect(verdict.problems[1]).toContain("period 2 signed that entry #4");
  });

  it("a history cut short of a signed entry fails here", async () => {
    await threePeriods();
    await cutAndCoverTracks(3);
    expect((await verifyLedgerChain(GROUP)).ok).toBe(true);
    const verdict = await verifyLedgerSigning(GROUP);
    expect(verdict.ok).toBe(false);
    expect(verdict.signedThroughSeq).toBe(2);
    expect(verdict.problems).toEqual([
      "period 2 signed entry #4, and the ledger no longer holds it: the history was shortened after that period ended",
    ]);
  });

  it("a cut the ledger already recorded as a gap is not reported twice", async () => {
    await threePeriods();
    // Cut without rewinding the checkpoint: the next append writes the sealed gap line.
    const kept = (await entries()).slice(0, 3);
    await writeFile(ledgerFilePath(GROUP), kept.map((e) => `${JSON.stringify(e)}\n`).join(""));
    resetLedgerCursorForTests();
    await append("after the cut");
    expect((await listLedgerIntegrityAlerts(GROUP)).length).toBe(1);
    expect((await verifyLedgerSigning(GROUP)).problems).toEqual([]);
  });

  it("removing the signed statements is itself reported", async () => {
    await threePeriods();
    const path = ledgerSignedHeadsFilePath(GROUP);
    const first = (await readFile(path, "utf8")).split("\n").find((line) => line.trim());
    await writeFile(path, `${first}\n`);
    expect((await verifyLedgerSigning(GROUP)).problems).toEqual([
      "the statement closing period 2 is missing",
    ]);
    await rm(path);
    expect((await verifyLedgerSigning(GROUP)).problems).toEqual([
      "the signing history has ended periods, and this ledger has no signed statement from any of them",
    ]);
  });

  it("a statement altered or signed by another key is refused", async () => {
    await threePeriods();
    const path = ledgerSignedHeadsFilePath(GROUP);
    const lines = (await readFile(path, "utf8")).split("\n").filter(Boolean);
    const forged = { ...JSON.parse(lines[0]!), seq: 1, hash: (await entries())[0]!.hash };
    await writeFile(path, `${JSON.stringify(forged)}\n${lines[1]}\n`);
    expect((await verifyLedgerSigning(GROUP)).problems).toContain(
      "the statement closing period 1 is not signed by that period's key",
    );
  });

  it("a handover that the earlier key did not sign is refused", async () => {
    await threePeriods();
    const lines = (await readFile(ledgerSigningLineagePath(), "utf8")).split("\n").filter(Boolean);
    const second = JSON.parse(lines[1]!);
    const third = JSON.parse(lines[2]!);
    // Period 2 replaced by a key of the attacker's own, keeping the old signature.
    await writeFile(
      ledgerSigningLineagePath(),
      `${lines[0]}\n${JSON.stringify({ ...second, publicKey: third.publicKey })}\n${lines[2]}\n`,
    );
    const problems = (await verifyLedgerSigning(GROUP)).problems.join(" | ");
    expect(problems).toContain("the handover to period 2 is not signed by period 1's key");
    expect(problems).toContain("the handover to period 3 is not signed by period 2's key");
  });

  it("an organisation created after signing began is held only to the periods it lived through", async () => {
    await ensureLedgerSigning();
    await endPeriod();
    await endPeriod();
    await append("first ever");
    // Two ended periods, and this ledger began in the third: nothing is missing.
    expect((await verifyLedgerSigning(GROUP)).problems).toEqual([]);
  });
});

describe("the browser's anchor, checked by the server", () => {
  it("hands back the lineage from the remembered period to the running one", async () => {
    await append("one");
    const first = await witnessLedgerSigning(GROUP, undefined, WHO);
    await endPeriod();
    await endPeriod();
    const later = await witnessLedgerSigning(GROUP, anchorOf(first), WHO);
    expect(later.anchor).toBe("consistent");
    expect(later.period).toBe(3);
    expect(later.lineage.map((record) => record.period)).toEqual([1, 2, 3]);
    expect(later.lineage[0]?.publicKey).toBe(first.publicKey);
    expect(later.lineage.at(-1)?.publicKey).toBe(later.publicKey);
    expect(lineageProblems(later.lineage)).toEqual([]);
    // A browser that remembers the second period is sent no more than it needs.
    const second = (await readSigningLineage()).records[1]!;
    const mid = await witnessLedgerSigning(
      GROUP,
      { ...anchorOf(later), period: 2, publicKey: second.publicKey },
      WHO,
    );
    expect(mid.lineage.map((record) => record.period)).toEqual([2, 3]);
  });

  it("a lineage rebuilt under the same ledger key is recorded as a sealed alert, once", async () => {
    await append("one");
    const first = await witnessLedgerSigning(GROUP, undefined, WHO);
    // Whoever controls the server discards the signing history and starts another.
    await rm(ledgerSigningDir(), { recursive: true });
    await rm(ledgerSignedHeadsFilePath(GROUP), { force: true });
    resetLedgerSigningForTests();

    const after = await witnessLedgerSigning(GROUP, anchorOf(first), WHO);
    expect(after.anchor).toBe("contradicted");
    expect(after.publicKey).not.toBe(first.publicKey);
    const alerts = await listLedgerIntegrityAlerts(GROUP);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.seq).toBe(after.alertSeq);
    expect(alerts[0]?.subject).toBe(`signing-key:1:${first.publicKey}`);
    expect(alerts[0]?.summary).toContain("the dashboard of rooty (root)");
    expect(alerts[0]?.summary).toContain("The signing history was rebuilt or rolled back");

    const again = await witnessLedgerSigning(GROUP, anchorOf(first), "viewy (viewer)");
    expect(again.anchor).toBe("contradicted");
    expect(again.alertSeq).toBe(after.alertSeq);
    expect(await listLedgerIntegrityAlerts(GROUP)).toHaveLength(1);
  });

  it("a signing history restored from an earlier copy is recorded too", async () => {
    await append("one");
    await ensureLedgerSigning();
    // The copy: the signing directory as it was during period 1, private key included.
    const keyFile = join(ledgerSigningDir(), "current.json");
    const copy = {
      key: await readFile(keyFile, "utf8"),
      lineage: await readFile(ledgerSigningLineagePath(), "utf8"),
    };
    await endPeriod();
    const second = await witnessLedgerSigning(GROUP, undefined, WHO);
    expect(second.period).toBe(2);

    await writeFile(keyFile, copy.key);
    await writeFile(ledgerSigningLineagePath(), copy.lineage);
    resetLedgerSigningForTests();

    const after = await witnessLedgerSigning(GROUP, anchorOf(second), WHO);
    expect(after.period).toBe(1);
    expect(after.anchor).toBe("contradicted");
    // Nothing for the browser to verify: the period it remembers is not there.
    expect(after.lineage.map((record) => record.period)).toEqual([1]);
    const alerts = await listLedgerIntegrityAlerts(GROUP);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.summary).toContain("the signing history no longer has period 2");
  });

  it("a receipt the ledger key does not produce raises nothing", async () => {
    await append("one");
    const first = await witnessLedgerSigning(GROUP, undefined, WHO);
    // A signed-in account inventing a key it says it remembers.
    const invented = { period: 1, publicKey: "ab".repeat(32), keyReceipt: "cd".repeat(32) };
    expect((await witnessLedgerSigning(GROUP, invented, WHO)).anchor).toBe("unverifiable");
    // A true key with a receipt for a different period.
    expect((await witnessLedgerSigning(GROUP, { ...anchorOf(first), period: 2 }, WHO)).anchor).toBe(
      "unverifiable",
    );
    // The installation rebuilt with a new ledger key as well: the server cannot
    // prove what it once showed, and must not take the browser's word for it.
    await rm(ledgerSigningDir(), { recursive: true });
    await rm(ledgerKeyFilePath());
    await rm(ledgerFilePath(GROUP));
    await rm(ledgerCheckpointFilePath(), { force: true });
    resetProcess();
    await append("a new history");
    expect((await witnessLedgerSigning(GROUP, anchorOf(first), WHO)).anchor).toBe("unverifiable");
    expect(await listLedgerIntegrityAlerts(GROUP)).toEqual([]);
  });

  it("ignores a stored value that is not an anchor", () => {
    expect(parseSigningAnchor(undefined)).toBeUndefined();
    expect(parseSigningAnchor("x")).toBeUndefined();
    expect(
      parseSigningAnchor({ period: 0, publicKey: "a".repeat(64), keyReceipt: "b".repeat(64) }),
    ).toBeUndefined();
    expect(
      parseSigningAnchor({ period: 1, publicKey: "zz", keyReceipt: "b".repeat(64) }),
    ).toBeUndefined();
    expect(
      parseSigningAnchor({
        period: 3,
        publicKey: "a".repeat(64),
        keyReceipt: "b".repeat(64),
        extra: 1,
      }),
    ).toEqual({ period: 3, publicKey: "a".repeat(64), keyReceipt: "b".repeat(64) });
  });
});

// Added after the first mutation sweep: M6 and M13 survived it, so each gets the
// test that kills it.
describe("gaps the first sweep found", () => {
  it("M6: a hole between two closing statements is reported as the missing one", async () => {
    await append("one");
    await ensureLedgerSigning();
    await endPeriod(); // period 1 closed
    await append("two");
    await endPeriod(); // period 2 closed
    await append("three");
    await endPeriod(); // period 3 closed; period 4 running
    const path = ledgerSignedHeadsFilePath(GROUP);
    const lines = (await readFile(path, "utf8")).split("\n").filter(Boolean);
    expect(lines).toHaveLength(3);
    // The middle statement removed: periods 1 and 3 still close, 2 does not.
    await writeFile(path, `${lines[0]}\n${lines[2]}\n`);
    const verdict = await verifyLedgerSigning(GROUP);
    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toEqual(["the statement closing period 2 is missing"]);
  });

  it("M13: a key file swapped for another key of the same period is treated as lost", async () => {
    await append("one");
    const first = await ensureLedgerSigning();
    // The attacker's own pair, claiming to be the running period.
    const pair = generateKeyPairSync("ed25519");
    await writeFile(
      join(ledgerSigningDir(), "current.json"),
      JSON.stringify({
        period: first.period,
        publicKey: pair.publicKey
          .export({ format: "der", type: "spki" })
          .subarray(-32)
          .toString("hex"),
        startedAt: first.startedAt,
        privateKey: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
      }),
    );
    resetLedgerSigningForTests();
    // The lineage still names the genuine key, so the swapped file must not be
    // used to sign anything: a new period begins, with the break on the record.
    const begun = await ensureLedgerSigning();
    expect(begun.period).toBe(first.period + 1);
    expect((await verifyLedgerSigning(GROUP)).breaks).toEqual([first.period + 1]);
    const lineage = (await readSigningLineage()).records;
    expect(lineage[0]?.publicKey).toBe(first.publicKey);
  });
});

// A second round, at Kinan's "do more testing" (2026-11-13): the edges around
// the first round — rotation, foreign statements, a damaged clock, the env
// knob, and what an organisation's deletion keeps.
describe("edges of the signed history", () => {
  it("a closing statement whose entry has been archived by rotation still verifies", async () => {
    setLedgerRotateBytesForTests(600);
    try {
      await append("one");
      await ensureLedgerSigning();
      // From the returned entry: the active file may already have rotated away.
      const signedSeq = (await append("two")).seq;
      await endPeriod();
      // Push the active file past the limit so the signed entry rotates out.
      for (let i = 0; i < 6; i += 1) {
        await append(`after the rollover ${i} ${"x".repeat(120)}`);
      }
      const segments = (
        await import("./audit-ledger.js").then((m) => m.listLedgerSegments(GROUP))
      ).filter((segment) => existsSync(segment));
      expect(segments.length).toBeGreaterThan(1);
      expect(await verifyLedgerSigning(GROUP)).toMatchObject({
        ok: true,
        signedThroughSeq: signedSeq,
      });
    } finally {
      setLedgerRotateBytesForTests(undefined);
    }
  });

  it("another ledger's closing statement in this ledger's file is reported, not believed", async () => {
    await append("one");
    await ensureLedgerSigning();
    await endPeriod();
    const other = await seedGroupWithOwner(["agent-b"]);
    // The genuine statement of GROUP copied into the other organisation's file.
    const line = (await readFile(ledgerSignedHeadsFilePath(GROUP), "utf8")).trim();
    await writeFile(ledgerSignedHeadsFilePath(other.groupId), `${line}\n`);
    const verdict = await verifyLedgerSigning(other.groupId);
    expect(verdict.ok).toBe(false);
    expect(verdict.periodsChecked).toBe(0);
    expect(verdict.problems.join(" ")).toContain("cannot be read");
  });

  it("a stored key whose start time cannot be read is rolled over, with a handover", async () => {
    await append("one");
    const first = await ensureLedgerSigning();
    const keyFile = join(ledgerSigningDir(), "current.json");
    const stored = JSON.parse(await readFile(keyFile, "utf8"));
    await writeFile(keyFile, JSON.stringify({ ...stored, startedAt: "not a date" }));
    resetLedgerSigningForTests();
    // A period nobody can date must end; its key is intact, so it hands over.
    const begun = await ensureLedgerSigning();
    expect(begun.period).toBe(first.period + 1);
    const lineage = (await readSigningLineage()).records;
    expect(lineage.at(-1)?.handover).toBeDefined();
    expect((await verifyLedgerSigning(GROUP)).breaks).toEqual([]);
  });

  it("the period length comes from the environment, with a floor and a default", async () => {
    setLedgerSigningPeriodMsForTests(undefined);
    const saved = process.env.OPENCLAW_GOVERNANCE_LEDGER_SIGNING_PERIOD_MINUTES;
    try {
      process.env.OPENCLAW_GOVERNANCE_LEDGER_SIGNING_PERIOD_MINUTES = "10";
      expect(ledgerSigningPeriodMs()).toBe(600_000);
      for (const bad of ["0", "-5", "0.4", "abc", ""]) {
        process.env.OPENCLAW_GOVERNANCE_LEDGER_SIGNING_PERIOD_MINUTES = bad;
        expect(ledgerSigningPeriodMs()).toBe(24 * 60 * 60_000);
      }
    } finally {
      if (saved === undefined) {
        delete process.env.OPENCLAW_GOVERNANCE_LEDGER_SIGNING_PERIOD_MINUTES;
      } else {
        process.env.OPENCLAW_GOVERNANCE_LEDGER_SIGNING_PERIOD_MINUTES = saved;
      }
      setLedgerSigningPeriodMsForTests(LONG);
    }
  });

  it("an organisation's deletion keeps its closing statements with its ledger", async () => {
    // The retention contract: deletion keeps every file beginning with the
    // ledger's own name (`organisation-deletion.ts`), and the statements file is
    // named under it on purpose (`paths.ts`). Checked here at the name level so a
    // rename of either side fails a test rather than silently losing evidence.
    const path = ledgerSignedHeadsFilePath(GROUP);
    const groupFolder = groupDir(GROUP);
    const base = path.slice(groupFolder.length + 1);
    expect(base.startsWith("audit-ledger.jsonl")).toBe(true);
    // And the ledger itself never mistakes it for an archive segment: the
    // suffix is not a number.
    expect(Number.isInteger(Number.parseInt(base.slice("audit-ledger.jsonl.".length), 10))).toBe(
      false,
    );
  });

  it("two organisations are closed independently and verified independently", async () => {
    await append("one");
    const other = await seedGroupWithOwner(["agent-c"]);
    await append("theirs", other.groupId);
    await ensureLedgerSigning();
    await endPeriod();
    const mine = await verifyLedgerSigning(GROUP);
    const theirs = await verifyLedgerSigning(other.groupId);
    expect(mine).toMatchObject({ ok: true, periodsChecked: 1 });
    expect(theirs).toMatchObject({ ok: true, periodsChecked: 1 });
    // Cutting theirs does not touch mine.
    await rm(ledgerSignedHeadsFilePath(other.groupId));
    expect((await verifyLedgerSigning(other.groupId)).ok).toBe(false);
    expect((await verifyLedgerSigning(GROUP)).ok).toBe(true);
  });
});
