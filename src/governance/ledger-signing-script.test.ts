// T89: `scripts/verify-ledger.mjs` checks the signed history with public keys,
// and keeps its own memory of the signing key and of each ledger's head.
//
// The script re-implements the check on purpose, so these tests pin it against
// `verifyLedgerSigning` on the same directories: where the production verifier
// finds a problem, the script must print the same sentence and exit 1.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendLedgerEntry, resetLedgerCursorForTests, type LedgerEntry } from "./audit-ledger.js";
import { resetLedgerAlertIndexForTests } from "./ledger-alerts.js";
import { resetLedgerKeyCacheForTests } from "./ledger-key.js";
import { verifyLedgerSigning } from "./ledger-signing-verify.js";
import {
  ensureLedgerSigning,
  ledgerSigningLineagePath,
  resetLedgerSigningForTests,
  setLedgerSigningPeriodMsForTests,
} from "./ledger-signing.js";
import {
  ledgerCheckpointFilePath,
  ledgerFilePath,
  ledgerSignedHeadsFilePath,
  ledgerSigningDir,
} from "./paths.js";
import { seedGroupWithOwner } from "./test-group.js";

const run = promisify(execFile);
const LONG = 3_600_000;

let dir: string;
let elsewhere: string;
let anchorFile: string;
let GROUP: string;

function resetProcess(): void {
  resetLedgerKeyCacheForTests();
  resetLedgerCursorForTests();
  resetLedgerAlertIndexForTests();
  resetLedgerSigningForTests();
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "signing-script-"));
  // The checker's own memory, kept outside the governance directory as it would be off the server.
  elsewhere = await mkdtemp(join(tmpdir(), "signing-script-anchor-"));
  anchorFile = join(elsewhere, "anchor.json");
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  resetProcess();
  GROUP = (await seedGroupWithOwner(["agent-a"])).groupId;
  setLedgerSigningPeriodMsForTests(LONG);
});

afterEach(async () => {
  setLedgerSigningPeriodMsForTests(undefined);
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  resetProcess();
  await rm(dir, { recursive: true, force: true });
  await rm(elsewhere, { recursive: true, force: true });
});

async function script(...extra: string[]): Promise<{ code: number; stdout: string }> {
  try {
    const { stdout } = await run(
      process.execPath,
      [
        "scripts/verify-ledger.mjs",
        "--dir",
        dir,
        "--group",
        GROUP,
        "--anchor",
        anchorFile,
        ...extra,
      ],
      { encoding: "utf8" },
    );
    return { code: 0, stdout };
  } catch (err: unknown) {
    const failure = err as { code?: number; stdout?: string };
    return {
      code: typeof failure.code === "number" ? failure.code : 1,
      stdout: failure.stdout ?? "",
    };
  }
}

async function append(resource: string): Promise<LedgerEntry> {
  return appendLedgerEntry(GROUP, {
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
}

/** Two ended periods (which signed the head each left) and a third running. */
async function threePeriods(): Promise<{ first: number; second: number }> {
  await append("one");
  await ensureLedgerSigning();
  const first = (await entries()).at(-1)!.seq;
  await endPeriod();
  await append("two");
  await append("three");
  const second = (await entries()).at(-1)!.seq;
  await endPeriod();
  await append("four");
  return { first, second };
}

describe("the offline checker and the signed history", () => {
  it("says so when signing has not begun, and remembers nothing", async () => {
    await append("one");
    const result = await script();
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("signed history: none");
    expect(existsSync(anchorFile)).toBe(false);
  });

  it("agrees with the production verifier on an untouched ledger, and remembers the key", async () => {
    const { second } = await threePeriods();
    expect(await verifyLedgerSigning(GROUP)).toMatchObject({
      ok: true,
      periodsChecked: 2,
      signedThroughSeq: second,
    });

    const first = await script();
    expect(first.code).toBe(0);
    expect(first.stdout).toContain("signed history: 3 periods; period 3 is running");
    expect(first.stdout).toContain(
      `signed history: agrees with what 2 ended periods signed, through entry #${second}`,
    );
    expect(first.stdout).toContain("remembered key: none yet. This run remembers period 3");
    const remembered = JSON.parse(await readFile(anchorFile, "utf8")).installation;
    expect(remembered.period).toBe(3);
    expect(remembered.heads[GROUP].seq).toBe((await entries()).at(-1)!.seq);

    // Two periods on: the lineage continues from the remembered key by two handovers.
    await endPeriod();
    await endPeriod();
    const later = await script();
    expect(later.code).toBe(0);
    expect(later.stdout).toContain("remembered key: period 3");
    expect(later.stdout).toContain("the signing history continues from it");
    expect(JSON.parse(await readFile(anchorFile, "utf8")).installation.period).toBe(5);
  });

  it("prints the production verifier's own findings for a history rewritten with the ledger key", async () => {
    await threePeriods();
    expect((await script()).code).toBe(0);
    await cutAndCoverTracks(1);
    await append("forged two");
    await append("forged three");
    await append("forged four");

    const production = await verifyLedgerSigning(GROUP);
    expect(production.ok).toBe(false);
    expect(production.problems.length).toBeGreaterThan(0);

    const result = await script();
    expect(result.code).toBe(1);
    // The chain itself reseals perfectly; the signed history is what catches it.
    expect(result.stdout).toContain("INTACT");
    for (const problem of production.problems) {
      expect(result.stdout).toContain(`SIGNED HISTORY BROKEN: ${problem}`);
    }
    expect(result.stdout).toContain("The signed history is BROKEN");
  });

  it("prints the production verifier's own findings for removed and altered statements", async () => {
    await threePeriods();
    const path = ledgerSignedHeadsFilePath(GROUP);
    const lines = (await readFile(path, "utf8")).split("\n").filter(Boolean);

    await writeFile(path, `${lines[0]}\n`);
    for (const problem of (await verifyLedgerSigning(GROUP)).problems) {
      expect((await script("--no-anchor")).stdout).toContain(`SIGNED HISTORY BROKEN: ${problem}`);
    }

    await writeFile(
      path,
      `${JSON.stringify({ ...JSON.parse(lines[0]!), seq: 99 })}\n${lines[1]}\n`,
    );
    const altered = await verifyLedgerSigning(GROUP);
    expect(altered.problems).toContain(
      "the statement closing period 1 is not signed by that period's key",
    );
    const result = await script("--no-anchor");
    expect(result.code).toBe(1);
    for (const problem of altered.problems) {
      expect(result.stdout).toContain(`SIGNED HISTORY BROKEN: ${problem}`);
    }

    // And a handover the earlier key did not sign.
    await writeFile(path, `${lines.join("\n")}\n`);
    const lineage = (await readFile(ledgerSigningLineagePath(), "utf8"))
      .split("\n")
      .filter(Boolean);
    const second = JSON.parse(lineage[1]!);
    const third = JSON.parse(lineage[2]!);
    await writeFile(
      ledgerSigningLineagePath(),
      `${lineage[0]}\n${JSON.stringify({ ...second, publicKey: third.publicKey })}\n${lineage[2]}\n`,
    );
    const forged = await verifyLedgerSigning(GROUP);
    const forgedRun = await script("--no-anchor");
    expect(forgedRun.code).toBe(1);
    expect(forged.problems.length).toBeGreaterThan(0);
    for (const problem of forged.problems) {
      expect(forgedRun.stdout).toContain(`SIGNED HISTORY BROKEN: ${problem}`);
    }
  });

  it("refuses a signing history rebuilt from nothing, which is consistent with itself", async () => {
    await threePeriods();
    expect((await script()).code).toBe(0);
    const before = await readFile(anchorFile, "utf8");

    // Whoever controls the server discards the signing history and makes another.
    await rm(ledgerSigningDir(), { recursive: true });
    await rm(ledgerSignedHeadsFilePath(GROUP));
    resetLedgerSigningForTests();
    await ensureLedgerSigning();
    // Everything on the server now agrees with everything else.
    expect(await verifyLedgerSigning(GROUP)).toMatchObject({ ok: true, problems: [] });
    expect((await script("--no-anchor")).code).toBe(0);

    const result = await script();
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("this checker remembers the signing key of period 3");
    expect(result.stdout).toContain("rolled back or rebuilt");
    // The memory is not moved onto the history it refused.
    expect(await readFile(anchorFile, "utf8")).toBe(before);
    expect((await script()).code).toBe(1);

    // The deliberate act, and only that, moves it.
    const accepted = await script("--accept-signing-history");
    expect(accepted.code).toBe(0);
    expect(accepted.stdout).toContain("ACCEPTED (--accept-signing-history)");
    expect(JSON.parse(await readFile(anchorFile, "utf8")).installation.period).toBe(1);
    expect((await script()).code).toBe(0);
  });

  // T89 2.5 and 2.6 (VPS, 2026-12-10): with the signing folder gone, the checker said BROKEN, as
  // it should; but `--accept-signing-history` was ignored there (still BROKEN, exit 1) and nothing
  // said the flag exists.
  it("lets a person accept a signing history that is gone entirely, and says how", async () => {
    await threePeriods();
    expect((await script()).code).toBe(0);
    const before = await readFile(anchorFile, "utf8");

    await rm(ledgerSigningDir(), { recursive: true });
    resetLedgerSigningForTests();

    const refused = await script();
    expect(refused.code).toBe(1);
    expect(refused.stdout).toContain("the installation now has no signing history at all");
    expect(refused.stdout).toContain("run again with --accept-signing-history");
    expect(await readFile(anchorFile, "utf8")).toBe(before);

    const accepted = await script("--accept-signing-history");
    expect(accepted.code).toBe(0);
    expect(accepted.stdout).toContain("ACCEPTED (--accept-signing-history)");
    expect(JSON.parse(await readFile(anchorFile, "utf8")).installation).toBeUndefined();

    // The dashboard signs again; the checker remembers that history from its first period. (The
    // statements the lost periods signed still cannot be vouched for, which the verifier reports
    // as it always has: their keys went with the folder.)
    await ensureLedgerSigning();
    const next = await script();
    expect(next.stdout).toContain("This run remembers period 1");
    expect(next.stdout).not.toContain("no signing history at all");
    expect(JSON.parse(await readFile(anchorFile, "utf8")).installation.period).toBe(1);
  });

  it("refuses a rebuilt history that copies the remembered period's key in", async () => {
    await append("one");
    await ensureLedgerSigning();
    expect((await script()).code).toBe(0); // remembers period 1
    const original = (await readFile(ledgerSigningLineagePath(), "utf8")).trim();

    await rm(ledgerSigningDir(), { recursive: true });
    resetLedgerSigningForTests();
    await ensureLedgerSigning();
    await endPeriod();
    // Period 1's genuine public record put back over the attacker's own.
    const rebuilt = (await readFile(ledgerSigningLineagePath(), "utf8"))
      .split("\n")
      .filter(Boolean);
    await writeFile(ledgerSigningLineagePath(), `${original}\n${rebuilt[1]}\n`);

    const result = await script();
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("the handover to period 2 is not signed by period 1's key");
  });

  it("remembers each ledger's head, so a cut inside the running period is caught too", async () => {
    await threePeriods();
    await append("five");
    await append("six");
    expect((await script()).code).toBe(0);
    const seen = (await entries()).at(-1)!.seq;

    // Inside the running period no signature covers these entries: only the
    // ledger key does, and the thief holds it.
    await cutAndCoverTracks((await entries()).length - 2);
    expect((await verifyLedgerSigning(GROUP)).ok).toBe(true);

    const result = await script();
    expect(result.code).toBe(1);
    expect(result.stdout).toContain(`this checker saw the ledger reach entry #${seen}`);
    expect(result.stdout).toContain("the history was shortened");

    // Rewritten in place instead: the number is there, the fingerprint is not.
    await append("forged five");
    await append("forged six");
    const rewritten = await script();
    expect(rewritten.code).toBe(1);
    expect(rewritten.stdout).toContain(`this checker saw entry #${seen} with fingerprint`);
    expect(rewritten.stdout).toContain("the history was rewritten");
  });

  it("states a lost signing key as a break, and holds its memory to it", async () => {
    await threePeriods();
    expect((await script()).code).toBe(0);
    await rm(join(ledgerSigningDir(), "current.json"));
    resetLedgerSigningForTests();
    await ensureLedgerSigning();

    // With no memory the break is stated and is not, by itself, a failure.
    const fresh = await script("--no-anchor");
    expect(fresh.code).toBe(0);
    expect(fresh.stdout).toContain("BREAK: period 4 began with no handover from period 3");

    // A checker that remembers period 3 cannot follow the lineage across it.
    const result = await script();
    expect(result.code).toBe(1);
    expect(result.stdout).toContain(
      "the signing history does not continue from the key this checker remembers (period 3): period 4 began with no handover",
    );
    expect((await script("--accept-signing-history")).code).toBe(0);
    expect((await script()).code).toBe(0);
  });
});

// Added after the first mutation sweep: M15 survived it.
describe("gaps the first sweep found", () => {
  it("M15: a rebuilt history with the same period count but another key is refused", async () => {
    await append("one");
    await ensureLedgerSigning();
    expect((await script()).code).toBe(0); // remembers period 1

    // Rebuilt from nothing: period 1 again, a different key, the ledger untouched.
    await rm(ledgerSigningDir(), { recursive: true });
    resetLedgerSigningForTests();
    await ensureLedgerSigning();

    const result = await script();
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("this checker remembers key");
    expect(result.stdout).toContain("the signing history now names");
    expect(result.stdout).toContain("it was rebuilt");
  });
});
