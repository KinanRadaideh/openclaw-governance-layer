// Checking the signed history against the ledger, with public keys only (T89).
//
// `verifyLedgerChain` answers "does every seal match the key". An attacker who
// holds the key makes that answer yes for any history. This answers a different
// question, which the key does not help with: **does the ledger still say what
// each ended period signed that it said?**
//
// Nothing here reads the ledger key or a private key. The inputs are the public
// lineage, the closing heads and the ledger's own `seq` and `hash` columns, so
// the same check can be run by anybody holding a copy of those files.
import { readFile } from "node:fs/promises";
import { isLedgerIntegrityAlert, listLedgerSegments, type LedgerEntry } from "./audit-ledger.js";
import {
  EMPTY_LEDGER_HASH,
  headMessage,
  ledgerSigningPeriodMs,
  lineageMessage,
  readClosingHeads,
  readSigningLineage,
  signatureIsValid,
  type SigningLineageRecord,
} from "./ledger-signing.js";

export type LedgerSigningVerification = {
  /** False until a dashboard has begun the first period; then nothing below applies. */
  established: boolean;
  ok: boolean;
  /** The period now running. */
  currentPeriod?: number;
  currentStartedAt?: string;
  /** Ended periods whose closing head for this group was checked. */
  periodsChecked: number;
  /** The newest entry an ended period signed. After it, only the HMAC protects the history. */
  signedThroughSeq?: number;
  /**
   * Periods that began with no handover: the signing key before each was lost or
   * replaced. Each left a sealed alert for Root (`recordSigningBreak`), so they
   * are stated beside the verdict, as the chain's own alerts are, and do not by
   * themselves make it fail. Signatures made before a break cannot vouch for
   * the keys after it.
   */
  breaks: number[];
  problems: string[];
};

/**
 * The lineage's own consistency: numbered 1, 2, 3 with no hole, each period
 * handed over by the one before.
 *
 * A period with no handover (other than the first) is a break, collected into
 * `breaks`: it is what a lost or replaced signing key leaves
 * (`beginWithoutHandover`), and also what a lineage rebuilt from that point
 * would look like.
 */
export function lineageProblems(
  records: readonly SigningLineageRecord[],
  breaks: number[] = [],
): string[] {
  const problems: string[] = [];
  let previous: SigningLineageRecord | undefined;
  for (const record of records) {
    const expected = (previous?.period ?? 0) + 1;
    if (record.period !== expected) {
      problems.push(
        `the signing history names period ${record.period} where period ${expected} should be`,
      );
    } else if (previous) {
      if (!record.handover) {
        breaks.push(record.period);
      } else if (
        !signatureIsValid(
          lineageMessage(record, previous.publicKey),
          record.handover,
          previous.publicKey,
        )
      ) {
        problems.push(
          `the handover to period ${record.period} is not signed by period ${previous.period}'s key`,
        );
      }
    }
    previous = record;
  }
  return problems;
}

type LedgerColumns = {
  hashes: Map<number, string>;
  /** `[after, before]`: numbers a sealed gap line declared missing. */
  gaps: Array<[number, number]>;
  firstTimestamp?: string;
};

/** The ledger's `seq` and `hash` columns, and the jumps its own gap lines declared. */
async function readLedgerColumns(groupId: string): Promise<LedgerColumns> {
  const columns: LedgerColumns = { hashes: new Map(), gaps: [] };
  let previousSeq = 0;
  for (const segment of await listLedgerSegments(groupId)) {
    let raw: string;
    try {
      raw = await readFile(segment, "utf8");
    } catch {
      continue;
    }
    for (const line of raw.split("\n")) {
      if (!line.trim()) {
        continue;
      }
      let entry: LedgerEntry;
      try {
        entry = JSON.parse(line) as LedgerEntry;
      } catch {
        // A malformed line is the chain verifier's to report.
        continue;
      }
      if (typeof entry?.seq !== "number" || typeof entry.hash !== "string") {
        continue;
      }
      columns.firstTimestamp ??= entry.timestamp;
      if (entry.seq > previousSeq + 1 && isLedgerIntegrityAlert(entry)) {
        columns.gaps.push([previousSeq, entry.seq]);
      }
      columns.hashes.set(entry.seq, entry.hash);
      previousSeq = entry.seq;
    }
  }
  return columns;
}

/**
 * Checks one group's ledger against what each ended period signed.
 *
 * Read-only: it never begins signing and never rolls a period over. The route
 * that calls it closes a due period first, so the verdict is about the files as
 * they stand. A file that cannot be read is this check's failed verdict, not an
 * error: the chain's own verdict beside it must still reach the reader (the
 * rule finding 456 set for the installation chain).
 */
export async function verifyLedgerSigning(groupId: string): Promise<LedgerSigningVerification> {
  try {
    return await verifySigning(groupId);
  } catch (err) {
    return {
      established: true,
      ok: false,
      periodsChecked: 0,
      breaks: [],
      problems: [
        `the signing history cannot be read: ${err instanceof Error ? err.message : String(err)}`,
      ],
    };
  }
}

async function verifySigning(groupId: string): Promise<LedgerSigningVerification> {
  const lineage = await readSigningLineage();
  const current = lineage.records.at(-1);
  if (!current && lineage.malformed === 0) {
    return { established: false, ok: true, periodsChecked: 0, breaks: [], problems: [] };
  }
  const breaks: number[] = [];
  const problems = lineageProblems(lineage.records, breaks);
  if (lineage.malformed > 0) {
    problems.push(
      `${lineage.malformed} line${lineage.malformed === 1 ? "" : "s"} of the signing history cannot be read`,
    );
  }
  const keys = new Map(lineage.records.map((record) => [record.period, record]));
  const closing = await readClosingHeads(groupId);
  if (closing.malformed > 0) {
    problems.push(
      `${closing.malformed} signed statement${closing.malformed === 1 ? "" : "s"} about this ledger cannot be read`,
    );
  }
  const ledger = await readLedgerColumns(groupId);
  let periodsChecked = 0;
  let signedThroughSeq: number | undefined;
  let previousPeriod: number | undefined;
  let previousSeq = 0;
  for (const head of closing.heads) {
    const record = keys.get(head.period);
    if (!record || !current || head.period >= current.period) {
      problems.push(
        `a signed statement names period ${head.period}, which the signing history has not ended`,
      );
      continue;
    }
    const { signature, ...statement } = head;
    if (!signatureIsValid(headMessage(statement), signature, record.publicKey)) {
      problems.push(
        `the statement closing period ${head.period} is not signed by that period's key`,
      );
      continue;
    }
    if (previousPeriod !== undefined && head.period <= previousPeriod) {
      problems.push(`period ${head.period} is closed more than once`);
      continue;
    }
    for (let missing = (previousPeriod ?? head.period) + 1; missing < head.period; missing += 1) {
      // A period whose key was lost closed nothing; the break after it says so.
      if (!breaks.includes(missing + 1)) {
        problems.push(`the statement closing period ${missing} is missing`);
      }
    }
    previousPeriod = head.period;
    if (head.seq < previousSeq) {
      problems.push(
        `period ${head.period} signed entry #${head.seq}, earlier than the #${previousSeq} the period before it signed`,
      );
    }
    previousSeq = Math.max(previousSeq, head.seq);
    periodsChecked += 1;
    if (head.seq === 0) {
      // The ledger was empty when that period ended; there is no entry to compare.
      if (head.hash !== EMPTY_LEDGER_HASH) {
        problems.push(`period ${head.period} signed an empty ledger with a fingerprint`);
      }
      continue;
    }
    const found = ledger.hashes.get(head.seq);
    if (found === head.hash) {
      signedThroughSeq = head.seq;
      continue;
    }
    if (found !== undefined) {
      problems.push(
        `period ${head.period} signed that entry #${head.seq} had fingerprint ${head.hash.slice(0, 16)}, and the ledger's entry #${head.seq} now has ${found.slice(0, 16)}: the history was rewritten after that period ended`,
      );
    } else if (ledger.gaps.some(([after, before]) => after < head.seq && head.seq < before)) {
      // Lost, and the ledger already says so in a sealed gap line that Root is
      // shown. Not reported twice; the signed history simply resumes after it.
    } else {
      problems.push(
        `period ${head.period} signed entry #${head.seq}, and the ledger no longer holds it: the history was shortened after that period ended`,
      );
    }
  }
  if (current) {
    const lastEnded = current.period - 1;
    // Every group whose first entry is older than the running period's start had
    // a directory when that rollover listed the groups, so its closing head for
    // the period before exists unless somebody removed it (`rollLocked`).
    const existedBefore =
      ledger.firstTimestamp !== undefined &&
      Date.parse(ledger.firstTimestamp) < Date.parse(current.startedAt);
    if (lastEnded >= 1 && existedBefore && (previousPeriod ?? 0) < lastEnded) {
      // Not reported where the running period began with a break: no key existed
      // to sign that head, and the break is stated in `breaks`.
      if (current.handover) {
        problems.push(
          previousPeriod === undefined
            ? "the signing history has ended periods, and this ledger has no signed statement from any of them"
            : `the statement closing period ${lastEnded} is missing`,
        );
      }
    }
    const age = Date.now() - Date.parse(current.startedAt);
    if (Number.isFinite(age) && age > 2 * ledgerSigningPeriodMs() + 60_000) {
      problems.push(
        `period ${current.period} has run for more than twice its length without being closed`,
      );
    }
  }
  return {
    established: true,
    ok: problems.length === 0,
    ...(current ? { currentPeriod: current.period, currentStartedAt: current.startedAt } : {}),
    periodsChecked,
    breaks,
    ...(signedThroughSeq !== undefined ? { signedThroughSeq } : {}),
    problems,
  };
}
