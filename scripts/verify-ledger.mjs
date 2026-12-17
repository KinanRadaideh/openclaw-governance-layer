#!/usr/bin/env node
// Verify a governance audit ledger without asking the governance layer (T62).
//
//   node scripts/verify-ledger.mjs                    # every organisation
//   node scripts/verify-ledger.mjs --group <groupId>  # one of them
//   node scripts/verify-ledger.mjs --dir /path/to/governance
//
// Exit 0 = every chain checked is intact. 1 = at least one is not.
// 2 = the check could not be performed, which is not the same as a pass.
//
// ## Why this exists
//
// Design requirement 8 is a tamper-evident record. The dashboard reports the
// verification — since finding 268 it shows the chain head, the checkpoint that
// independently agrees with it, and how many entries were checked — but it is
// the *same process* that holds the ledger. Asking a system whether it has been
// tampered with, and believing its answer, is the shape of the problem rather
// than a solution to it.
//
// Until 2026-09-07 there was a second reader: `openclaw governance audit verify`
// ran in its own process. The governance command line was removed that day, and
// this replaces the one capability of it that was load-bearing for a design
// requirement. **It is not a command surface**: no registry entry, no `--help`
// presence, no tiers, no session, and no way to write anything into the
// governance directory. (Since T89 it keeps one small file of its own, outside
// that directory: the signing key it remembers. See "The signed history" below.)
//
// ## Three deliberate properties
//
// **It imports nothing from `src/`.** Plain Node, no build, no dependencies. It
// therefore still runs when the build is broken, the Gateway is down, or the
// governance layer refuses to start — which is exactly when somebody wants to
// know whether the record is intact. It will also run against a copy of the
// files taken off the machine, which is the only arrangement that survives an
// attacker who owns the host (§7 caveat 4).
//
// **It does not sign in, and cannot.** The removed command required a governance
// session before it would verify. That is the wrong way round for an audit tool:
// authenticating to a possibly-compromised installation before auditing it makes
// the audit depend on the thing under audit. This reads three files.
//
// **It re-implements the hashing rather than importing it.** Importing
// `verifyLedgerChain` would check the data with the same code that wrote it, so
// a defect in that code would agree with itself. The cost of re-implementing is
// that the two can drift apart, and a verifier that cries wolf is worse than
// none — so `src/governance/verify-ledger-script.test.ts` pins this against the
// production verifier on real chains, intact and tampered, and fails if they
// ever disagree. _(This line named `scripts/verify-ledger.test.ts`, a file that
// has never existed, until 2026-09-07: the independence claim above rests
// entirely on that test, and the only pointer to it was wrong.)_
//
// ## The signed history, and why this script is the checker that counts (T89)
//
//   node scripts/verify-ledger.mjs --anchor /path/kept/off/the/server.json
//   node scripts/verify-ledger.mjs --no-anchor
//   node scripts/verify-ledger.mjs --accept-signing-history
//
// The installation signs, at the end of each signing period, how far every
// ledger had got, hands over to the next period's key and destroys the old one
// (`src/governance/ledger-signing.ts`). Those signatures are checked here with
// **public keys only**: the lineage and the signed statements are plain files.
//
// A lineage rebuilt from nothing is consistent with itself, so something outside
// the server has to remember an earlier key. The dashboard's browsers do, but
// the code that checks in a browser is served by the server being checked, and
// whoever controls the server can serve a page that does not check. **This
// script is not served by anybody.** On its first run against a directory it
// remembers the running period's public key and each ledger's head, in a file
// of its own; on every later run the lineage must continue from that key by an
// unbroken run of handovers and each ledger must still hold the entry it last
// saw. Run it from another machine against a copy of the governance directory,
// with its `--anchor` file kept on that machine, and the answer depends on
// nothing the server controls.
//
// A restore from backup, a reinstall or a lost signing key also fails that
// check, truthfully. `--accept-signing-history` is the deliberate act of
// trusting the files as they now are; it is a flag a person types, never a
// default.
import { createHash, createHmac, createPublicKey, verify as verifySignature } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const GENESIS_HASH = "0".repeat(64);
const KEY_BYTES = 32;
/**
 * Mirrors `MIN_SUPPLIED_KEY_LENGTH` in `src/governance/ledger-key.ts`.
 *
 * **Added after this file shipped, and the omission had teeth.** The product
 * refuses a supplied key shorter than this outright — `LedgerKeyUnusableError`,
 * a tool call blocked rather than recorded under a guessable key. This script
 * accepted any non-empty value, so `OPENCLAW_GOVERNANCE_LEDGER_KEY=x` made it
 * HMAC every entry under a one-byte key, disagree with all of them, and report
 * **`BROKEN at entry 1`, exit 1** — a misconfiguration announced as tampering,
 * which is precisely what this file's header says the third exit code exists to
 * prevent. Driven, not reasoned about. It is now an exit 2.
 */
const MIN_SUPPLIED_KEY_LENGTH = 16;

/**
 * The exact byte string each entry's hash covers.
 *
 * **Presence-based, and that is load-bearing rather than stylistic.** Fields
 * joined the entry over time, and each joins the payload only when present, so a
 * chain written before a field existed hashes the array it hashed then and still
 * verifies byte-identically. It also means adding or stripping one of those
 * fields changes the shape and breaks the hash, which is the detection this
 * relies on.
 *
 * `role:` and `intent:` are tagged so a value equal to the literal `"keyed"`
 * cannot be read as the marker that follows it.
 *
 * Any divergence from `canonicalPayload` in `src/governance/audit-ledger.ts` is
 * a defect in this file. The test pins them together.
 */
function canonicalPayload(e) {
  const base = [
    e.seq,
    e.timestamp,
    e.agentId,
    e.sessionKey,
    e.toolName,
    e.resourceKind,
    e.resource,
    e.ruleId,
    e.decision,
    e.prevHash,
  ];
  const withAdmin =
    e.entryKind === undefined && e.actor === undefined
      ? base
      : [...base, e.entryKind ?? "", e.actor ?? ""];
  const withRole = e.actorRole === undefined ? withAdmin : [...withAdmin, `role:${e.actorRole}`];
  const withIntent = e.intent === undefined ? withRole : [...withRole, `intent:${e.intent}`];
  const withUrl = e.url === undefined ? withIntent : [...withIntent, `url:${e.url}`];
  const withVia = e.via === undefined ? withUrl : [...withUrl, `via:${e.via}`];
  return JSON.stringify(e.keyed ? [...withVia, "keyed"] : withVia);
}

/**
 * "I could not check", which is neither a pass nor a failure.
 *
 * **The third verdict this tool documents and did not have** (finding 337). Its
 * own header promises `2 = the check could not be performed, which is not the
 * same as a pass`, and nothing ever produced it: a keyed chain with no key threw
 * an unhandled `Error`, so an operator got a Node stack trace and **exit 1**,
 * which by this tool's own contract means *at least one chain is not intact*.
 *
 * That is finding 287's defect returning by another road, and it matters more
 * here than anywhere else in the project: the header of this file argues that a
 * verifier which cries wolf is worse than no verifier, because the one time it
 * is believed is the time it is wrong. **A tamper-evidence tool that reports
 * tampering when it simply lacks a key teaches its operator to discount it.**
 *
 * Reachable by following this project's own advice. The deployment report
 * recommends holding the key off-host, and an operator who does that and then
 * runs this without the environment variable set met a stack trace saying their
 * audit chain was broken.
 */
class Uncheckable extends Error {
  constructor(why, remedy) {
    super(why);
    this.name = "Uncheckable";
    this.remedy = remedy;
  }
}

/** HMAC when the entry is keyed, plain SHA-256 for entries predating the key. */
function hashEntry(entry, key) {
  const payload = canonicalPayload(entry);
  if (entry.keyed) {
    if (!key) {
      // Signalled, not thrown as a bare `Error`, so `verifyChain` can report
      // **"could not check"** rather than letting a stack trace out of a tool
      // whose whole job is a clear verdict. See `UNCHECKABLE` below.
      throw new Uncheckable(
        "this chain is keyed and no ledger key was found, so its hashes cannot be recomputed",
        "Put `ledger.key` back in the governance directory, or supply the key through " +
          "OPENCLAW_GOVERNANCE_LEDGER_KEY.",
      );
    }
    return createHmac("sha256", key).update(payload).digest("hex");
  }
  return createHash("sha256").update(payload).digest("hex");
}

/**
 * The installation's signing key, from the environment or the key file.
 *
 * Validated the way the product validates it, on **both** paths: exactly 32
 * bytes of hexadecimal from the file, and at least `MIN_SUPPLIED_KEY_LENGTH`
 * characters from the environment. A key that decodes short would silently
 * produce a weaker HMAC and make every entry look wrong, so it is refused
 * rather than used.
 *
 * Raw text rather than hex for the environment key, matching `decodeSuppliedKey`
 * in `src/governance/ledger-key.ts`: an operator supplies a passphrase from a
 * secret manager without an encoding step. Reading it as hex here would produce
 * a different key from the one the product wrote with and fail every entry.
 */
async function loadKey(dir) {
  const supplied = process.env.OPENCLAW_GOVERNANCE_LEDGER_KEY?.trim();
  if (supplied) {
    if (supplied.length < MIN_SUPPLIED_KEY_LENGTH) {
      throw new Error(
        `the key supplied through OPENCLAW_GOVERNANCE_LEDGER_KEY is ${supplied.length} ` +
          `character${supplied.length === 1 ? "" : "s"} long, and this installation requires ` +
          `at least ${MIN_SUPPLIED_KEY_LENGTH}. The product refuses to write under a key this ` +
          `short, so nothing was ever signed with it and no chain can verify against it`,
      );
    }
    return { key: Buffer.from(supplied, "utf8"), source: "OPENCLAW_GOVERNANCE_LEDGER_KEY" };
  }
  let text;
  try {
    text = (await readFile(join(dir, "ledger.key"), "utf8")).trim();
  } catch {
    return { key: undefined, source: "none (this installation has no key file)" };
  }
  if (!/^[0-9a-fA-F]+$/.test(text) || text.length % 2 !== 0) {
    throw new Error("ledger.key is not valid hexadecimal");
  }
  const key = Buffer.from(text, "hex");
  if (key.length !== KEY_BYTES) {
    throw new Error(`ledger.key decodes to ${key.length} bytes, not ${KEY_BYTES}`);
  }
  return { key, source: "ledger.key" };
}

async function readJsonOrUndefined(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** Saves what this checker remembers; a failure is said, not thrown. */
async function writeAnchors(anchorPath, anchors) {
  try {
    await mkdir(dirname(anchorPath), { recursive: true });
    await writeFile(anchorPath, JSON.stringify(anchors, null, 2));
  } catch (err) {
    console.log(
      `\ncould not remember the signing key in ${anchorPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * Every check the product makes, in the order it makes them.
 *
 * The order matters for the message an operator gets: a broken chain should be
 * reported as a broken chain rather than as a checkpoint mismatch downstream of
 * it.
 */
/**
 * A gap line (T73): the ledger's own record that its checkpoint proved entries
 * were removed, written before the next entry and numbered on from the
 * checkpoint. The only entry allowed to jump the sequence, and only because its
 * seal, checked like every other, needs the key. Mirrors `isLedgerIntegrityAlert`
 * in `src/governance/audit-ledger.ts`.
 */
const LEDGER_INTEGRITY_ACTOR = "ledger-integrity";
const LEDGER_GAP_ACTION = "governance.ledger.gap";
const LEDGER_WITNESS_ACTION = "governance.ledger.witness-contradiction";

function isIntegrityAlert(entry) {
  return (
    entry.entryKind === "admin" &&
    entry.actor === LEDGER_INTEGRITY_ACTOR &&
    entry.keyed === true &&
    (entry.toolName === LEDGER_GAP_ACTION || entry.toolName === LEDGER_WITNESS_ACTION)
  );
}

function verifyChain({ entries, key, installationIsKeyed, checkpoint }) {
  let expectedSeq = 1;
  let expectedPrevHash = GENESIS_HASH;
  let seenKeyed = false;
  let checked = 0;
  let lastEntry;
  const alerts = [];

  for (const entry of entries) {
    const declaredJump =
      entry.seq > expectedSeq && isIntegrityAlert(entry) && entry.toolName === LEDGER_GAP_ACTION;
    if (entry.seq !== expectedSeq && !declaredJump) {
      return {
        ok: false,
        checked,
        at: entry.seq,
        why: `unexpected sequence number (expected ${expectedSeq})`,
      };
    }
    if (entry.prevHash !== expectedPrevHash) {
      return {
        ok: false,
        checked,
        at: entry.seq,
        why: "prevHash does not match the preceding entry's hash",
      };
    }
    if (seenKeyed && !entry.keyed) {
      return {
        ok: false,
        checked,
        at: entry.seq,
        why: "unkeyed entry after a keyed one; the chain was downgraded",
      };
    }
    const { hash, ...withoutHash } = entry;
    let recomputed;
    try {
      recomputed = hashEntry(withoutHash, key);
    } catch (err) {
      if (err instanceof Uncheckable) {
        return { ok: false, uncheckable: true, checked, why: err.message, remedy: err.remedy };
      }
      throw err;
    }
    if (recomputed !== hash) {
      // ------------------------------------------------------------------
      // **A break on the very first entry is a wrong key, not a forgery**
      // (finding 337). Both produce this comparison failing, and the tool
      // reported them identically — measured by feeding the file's hex into
      // `OPENCLAW_GOVERNANCE_LEDGER_KEY`, which expects a passphrase: the
      // answer was `BROKEN at entry 1`, exit 1, about a chain that was
      // perfectly intact.
      //
      // The two are distinguishable, and cheaply. Tampering with entry 1 means
      // recomputing every subsequent `prevHash` as well, and an attacker able
      // to do that holds the key and would produce a chain that *verifies*.
      // Whereas nothing at all verifying is exactly what a key that does not
      // belong to this chain looks like. So: nothing checked before the break,
      // on a keyed chain, is reported as **could not check**.
      //
      // Deliberately narrow. One good entry before the break and this is a real
      // break again, reported as one — which is the case the tool exists for
      // and the case the tamper test drives.
      // ------------------------------------------------------------------
      if (checked === 0 && entry.keyed === true) {
        return {
          ok: false,
          uncheckable: true,
          checked,
          why: "not one entry could be recomputed, which is what a key that does not belong to this chain looks like rather than a forgery",
          remedy:
            "Check the ledger key. The file holds 32 bytes of hex; " +
            "OPENCLAW_GOVERNANCE_LEDGER_KEY holds the passphrase it was created with, and the two are not interchangeable.",
        };
      }
      return {
        ok: false,
        checked,
        at: entry.seq,
        why: "entry hash does not match its own recomputed content",
      };
    }
    if (isIntegrityAlert(entry)) {
      alerts.push({
        seq: entry.seq,
        resource: entry.resource,
        ...(declaredJump ? { missingFrom: expectedSeq, missingTo: entry.seq - 1 } : {}),
      });
    }
    seenKeyed ||= entry.keyed === true;
    expectedPrevHash = hash;
    expectedSeq = entry.seq + 1;
    checked += 1;
    lastEntry = entry;
  }

  // Rebuilding the whole file from genesis in the *unkeyed* format needs no
  // secret and switches nothing mid-file, so the chain above verifies happily.
  // What distinguishes "old" from "rewritten" is not in the file: once the
  // installation holds a key, every append is keyed, so the newest entry must be.
  if (installationIsKeyed && lastEntry && !lastEntry.keyed) {
    return {
      ok: false,
      checked,
      at: lastEntry.seq,
      why: "this installation has a ledger key, so every entry it wrote is keyed, but the newest is not: the chain was rewritten in the pre-key format, which requires no secret",
    };
  }

  // A prefix of a valid chain is still a valid chain, so nothing above notices
  // entries deleted from the end. Only the independent checkpoint does.
  if (installationIsKeyed && !checkpoint && checked > 0) {
    return {
      ok: false,
      checked,
      at: lastEntry?.seq ?? 0,
      why: "the checkpoint file is missing; without it, entries removed from the end cannot be detected",
    };
  }
  if (checkpoint) {
    const lastSeq = lastEntry?.seq ?? 0;
    if (checkpoint.seq > lastSeq) {
      const gone = checkpoint.seq - lastSeq;
      return {
        ok: false,
        checked,
        at: lastSeq,
        why: `ledger ends at entry ${lastSeq} but the checkpoint records entry ${checkpoint.seq}: ${gone} entr${gone === 1 ? "y was" : "ies were"} removed from the end`,
      };
    }
    if (checkpoint.seq === lastSeq && lastEntry && checkpoint.hash !== lastEntry.hash) {
      return {
        ok: false,
        checked,
        at: lastSeq,
        why: "the final entry does not match the checkpoint recorded when it was written",
      };
    }
    // Behind the head: the server's own membership check (L20, 2026-12-17). The entry the
    // checkpoint names must still be in the chain with the hash recorded for it; a number the
    // chain skips can only be inside a declared gap, which the gap line already reports.
    if (checkpoint.seq < lastSeq) {
      const named = entries.find((entry) => entry.seq === checkpoint.seq);
      if (named && named.hash !== checkpoint.hash) {
        return {
          ok: false,
          checked,
          at: checkpoint.seq,
          why: `entry ${checkpoint.seq} does not match the checkpoint recorded when it was written: it was replaced after the checkpoint was taken`,
        };
      }
    }
  }
  return { ok: true, checked, head: lastEntry, checkpoint, alerts };
}

/**
 * The group's segments, oldest first: `audit-ledger.jsonl.1`, `.2`, … then the
 * active file. **Finding 403**: this tool read only the active file, so after the
 * first rotation (8 MiB) the active file starts part-way through the chain and an
 * intact ledger was reported `BROKEN at entry N: unexpected sequence number
 * (expected 1)`. The product's verifier has always read the archives first.
 */
async function readSegments(groupDir) {
  const base = "audit-ledger.jsonl";
  let names;
  try {
    names = await readdir(groupDir);
  } catch {
    return [];
  }
  const archives = names
    .filter((name) => name.startsWith(`${base}.`))
    .map((name) => ({ name, index: Number.parseInt(name.slice(base.length + 1), 10) }))
    .filter((item) => Number.isInteger(item.index) && item.index > 0)
    .toSorted((a, b) => a.index - b.index)
    .map((item) => join(groupDir, item.name));
  return names.includes(base) ? [...archives, join(groupDir, base)] : archives;
}

// ---------------------------------------------------------------------------
// The signed history (T89). Re-implemented here, like the hashing above, and
// pinned against `src/governance/ledger-signing-verify.ts` by the same test file.
// ---------------------------------------------------------------------------

const LINEAGE_LABEL = "openclaw-ledger-lineage/v1";
const HEAD_LABEL = "openclaw-ledger-head/v1";
/** The fixed DER prefix of an Ed25519 public key (RFC 8410). */
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function signatureIsValid(message, signature, publicKey) {
  if (
    typeof signature !== "string" ||
    !/^[0-9a-f]{128}$/.test(signature) ||
    typeof publicKey !== "string" ||
    !/^[0-9a-f]{64}$/.test(publicKey)
  ) {
    return false;
  }
  try {
    const key = createPublicKey({
      key: Buffer.concat([SPKI_PREFIX, Buffer.from(publicKey, "hex")]),
      format: "der",
      type: "spki",
    });
    return verifySignature(null, Buffer.from(message, "utf8"), key, Buffer.from(signature, "hex"));
  } catch {
    return false;
  }
}

function lineageMessage(record, previousPublicKey) {
  return `${LINEAGE_LABEL}\n${record.period}\n${record.publicKey}\n${record.startedAt}\n${previousPublicKey}`;
}

function headMessage(head) {
  return `${HEAD_LABEL}\n${head.groupId}\n${head.period}\n${head.seq}\n${head.hash}\n${head.signedAt}\n${head.kind}`;
}

/** A file of one JSON object per line. `undefined` when there is no such file. */
async function readJsonLines(path) {
  let raw;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return undefined;
  }
  const records = [];
  let malformed = 0;
  for (const line of raw.split("\n")) {
    if (!line.trim()) {
      continue;
    }
    try {
      records.push(JSON.parse(line));
    } catch {
      malformed += 1;
    }
  }
  return { records, malformed };
}

/** The lineage's own consistency: numbered from 1 with no hole, each period handed over. */
function checkLineage(file) {
  const problems = [];
  const breaks = [];
  if (file.malformed > 0) {
    problems.push(`${file.malformed} line(s) of the signing history cannot be read`);
  }
  let previous;
  for (const record of file.records) {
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
  return { records: file.records, problems, breaks, current: file.records.at(-1) };
}

/** Whether `seq` falls inside a jump one of the ledger's own sealed gap lines declared. */
function insideDeclaredGap(entries, seq) {
  let previousSeq = 0;
  for (const entry of entries) {
    if (previousSeq < seq && seq < entry.seq) {
      return isIntegrityAlert(entry);
    }
    previousSeq = entry.seq;
  }
  return false;
}

/** One group's ledger against what each ended period signed. */
function checkSignedHeads(group, entries, lineage, file) {
  const problems = [];
  const hashes = new Map(entries.map((entry) => [entry.seq, entry.hash]));
  const keys = new Map(lineage.records.map((record) => [record.period, record]));
  const current = lineage.current;
  let periodsChecked = 0;
  let signedThroughSeq;
  let previousPeriod;
  let previousSeq = 0;
  if (file?.malformed > 0) {
    problems.push(`${file.malformed} signed statement(s) about this ledger cannot be read`);
  }
  for (const head of file?.records ?? []) {
    const record = keys.get(head.period);
    if (head.groupId !== group || head.kind !== "closing") {
      problems.push(
        "a signed statement in this ledger's file is not a closing statement of this ledger",
      );
      continue;
    }
    if (!record || !current || head.period >= current.period) {
      problems.push(
        `a signed statement names period ${head.period}, which the signing history has not ended`,
      );
      continue;
    }
    if (!signatureIsValid(headMessage(head), head.signature, record.publicKey)) {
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
      if (!lineage.breaks.includes(missing + 1)) {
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
      if (head.hash !== GENESIS_HASH) {
        problems.push(`period ${head.period} signed an empty ledger with a fingerprint`);
      }
      continue;
    }
    const found = hashes.get(head.seq);
    if (found === head.hash) {
      signedThroughSeq = head.seq;
    } else if (found !== undefined) {
      problems.push(
        `period ${head.period} signed that entry #${head.seq} had fingerprint ${head.hash.slice(0, 16)}, and the ledger's entry #${head.seq} now has ${found.slice(0, 16)}: the history was rewritten after that period ended`,
      );
    } else if (!insideDeclaredGap(entries, head.seq)) {
      problems.push(
        `period ${head.period} signed entry #${head.seq}, and the ledger no longer holds it: the history was shortened after that period ended`,
      );
    }
  }
  if (current) {
    const lastEnded = current.period - 1;
    const first = entries[0]?.timestamp;
    const existedBefore = first !== undefined && Date.parse(first) < Date.parse(current.startedAt);
    if (lastEnded >= 1 && existedBefore && (previousPeriod ?? 0) < lastEnded && current.handover) {
      problems.push(
        previousPeriod === undefined
          ? "the signing history has ended periods, and this ledger has no signed statement from any of them"
          : `the statement closing period ${lastEnded} is missing`,
      );
    }
  }
  return { problems, periodsChecked, signedThroughSeq };
}

/** Why the lineage does not continue from the key this checker remembers, or `undefined`. */
function anchorProblem(anchor, lineage) {
  const named = lineage.records.filter((record) => record.period === anchor.period);
  if (named.length === 0) {
    return `this checker remembers the signing key of period ${anchor.period} (seen ${anchor.seenAt}), and the signing history no longer has that period: it was rolled back or rebuilt`;
  }
  if (named.length > 1 || named[0].publicKey !== anchor.publicKey) {
    return `this checker remembers key ${anchor.publicKey.slice(0, 16)} for period ${anchor.period} (seen ${anchor.seenAt}), and the signing history now names ${named[0].publicKey.slice(0, 16)}: it was rebuilt`;
  }
  const brokenAfter = lineage.breaks.find((period) => period > anchor.period);
  if (brokenAfter !== undefined) {
    return `the signing history does not continue from the key this checker remembers (period ${anchor.period}): period ${brokenAfter} began with no handover`;
  }
  return undefined;
}

/** Why the ledger no longer holds the entry this checker last saw at its head, or `undefined`. */
function rememberedHeadProblem(remembered, entries, seenAt) {
  const found = entries.find((entry) => entry.seq === remembered.seq);
  if (found?.hash === remembered.hash) {
    return undefined;
  }
  if (found) {
    return `this checker saw entry #${remembered.seq} with fingerprint ${remembered.hash.slice(0, 16)} on ${seenAt}, and the ledger's entry #${remembered.seq} now has ${found.hash.slice(0, 16)}: the history was rewritten`;
  }
  if (insideDeclaredGap(entries, remembered.seq)) {
    // Lost, and the ledger's own sealed gap line (printed above) already says so.
    return undefined;
  }
  return `this checker saw the ledger reach entry #${remembered.seq} on ${seenAt}, and the ledger no longer holds it: the history was shortened`;
}

function parseArgs(argv) {
  const args = {
    dir: undefined,
    group: undefined,
    anchor: undefined,
    noAnchor: false,
    acceptSigningHistory: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--dir") {
      args.dir = argv[i + 1];
      i += 1;
    } else if (argv[i] === "--group") {
      args.group = argv[i + 1];
      i += 1;
    } else if (argv[i] === "--anchor") {
      args.anchor = argv[i + 1];
      i += 1;
    } else if (argv[i] === "--no-anchor") {
      args.noAnchor = true;
    } else if (argv[i] === "--accept-signing-history") {
      args.acceptSigningHistory = true;
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dir =
    args.dir ?? process.env.OPENCLAW_GOVERNANCE_DIR ?? join(homedir(), ".openclaw", "governance");

  console.log(`governance directory: ${dir}`);

  let keyInfo;
  try {
    keyInfo = await loadKey(dir);
  } catch (err) {
    // **Exit 2, not 1.** "I could not check" and "I checked and it is broken"
    // are different answers, and collapsing them is how a verifier starts
    // reporting infrastructure problems as tampering.
    console.error(`cannot verify: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
  console.log(`signing key: ${keyInfo.source}`);

  const checkpoints = (await readJsonOrUndefined(join(dir, "ledger-checkpoint.json"))) ?? {};

  // The signing history, and the key this checker remembers of it (T89).
  const lineageFile = await readJsonLines(join(dir, "ledger-signing", "lineage.jsonl"));
  const lineage = lineageFile ? checkLineage(lineageFile) : undefined;
  let signingBroken = false;
  // One anchor per governance directory in the default file; a file named with
  // `--anchor` is for one installation, wherever its copy happens to sit today.
  const anchorPath =
    args.anchor ??
    process.env.OPENCLAW_LEDGER_VERIFY_ANCHORS ??
    join(homedir(), ".openclaw", "ledger-verify-anchors.json");
  const anchorKey = args.anchor ? "installation" : resolve(dir);
  const anchors = args.noAnchor ? {} : ((await readJsonOrUndefined(anchorPath)) ?? {});
  const anchor = args.noAnchor ? undefined : anchors[anchorKey];
  let anchorHolds = true;
  const seenHeads = {};
  if (!lineage) {
    console.log("signed history: none (no dashboard has begun signing on this installation)");
    if (anchor) {
      anchorHolds = false;
      const problem = `this checker remembers the signing key of period ${anchor.period} (seen ${anchor.seenAt}), and the installation now has no signing history at all`;
      // The flag works here too (T89 2.6, 2026-12-10: it was ignored, and nothing said it exists).
      if (args.acceptSigningHistory) {
        console.log(
          `  ACCEPTED (--accept-signing-history): ${problem}; this checker forgets that key and remembers the next one the dashboard signs with`,
        );
      } else {
        signingBroken = true;
        console.log(`  SIGNED HISTORY BROKEN: ${problem}`);
        console.log(
          "  If this installation was restored, reinstalled or lost its signing key, and you have " +
            "established that, run again with --accept-signing-history to trust it as it now is.",
        );
      }
    }
  } else {
    const running = lineage.current;
    console.log(
      `signed history: ${lineage.records.length} period${lineage.records.length === 1 ? "" : "s"}` +
        (running
          ? `; period ${running.period} is running since ${running.startedAt}, key ${running.publicKey.slice(0, 16)}`
          : ""),
    );
    for (const problem of lineage.problems) {
      signingBroken = true;
      console.log(`  SIGNED HISTORY BROKEN: ${problem}`);
    }
    for (const period of lineage.breaks) {
      console.log(
        `  BREAK: period ${period} began with no handover from period ${period - 1} (that signing key was lost or replaced); the ledger holds an integrity alert for it`,
      );
    }
    if (args.noAnchor) {
      console.log("  remembered key: not used (--no-anchor)");
    } else if (!anchor) {
      console.log(
        `  remembered key: none yet. This run remembers period ${running?.period} in ${anchorPath}; keep that file off the server for it to count.`,
      );
    } else {
      const problem = anchorProblem(anchor, lineage);
      if (problem) {
        anchorHolds = false;
        if (args.acceptSigningHistory) {
          console.log(`  ACCEPTED (--accept-signing-history): ${problem}`);
        } else {
          signingBroken = true;
          console.log(`  SIGNED HISTORY BROKEN: ${problem}`);
          console.log(
            "  If this installation was restored, reinstalled or lost its signing key, and you have " +
              "established that, run again with --accept-signing-history to trust it as it now is.",
          );
        }
      } else {
        console.log(
          `  remembered key: period ${anchor.period} (seen ${anchor.seenAt}); the signing history continues from it`,
        );
      }
    }
  }

  let groups;
  if (args.group) {
    groups = [args.group];
  } else {
    try {
      groups = await readdir(join(dir, "groups"));
    } catch {
      console.error(`cannot verify: no groups directory under ${dir}`);
      process.exit(2);
    }
  }
  if (groups.length === 0) {
    console.error("cannot verify: no organisations found");
    process.exit(2);
  }

  let anyBroken = false;
  let anyUncheckable = false;
  let anyChecked = false;
  let anyAlerts = false;

  for (const group of groups) {
    const segments = await readSegments(join(dir, "groups", group));
    if (segments.length === 0) {
      console.log(`\n${group}: no ledger file`);
      continue;
    }
    let raw = "";
    for (const segment of segments) {
      raw += `${await readFile(segment, "utf8")}\n`;
    }
    const lines = raw.split("\n").filter((line) => line.trim().length > 0);
    const entries = [];
    let malformed;
    for (const [index, line] of lines.entries()) {
      try {
        entries.push(JSON.parse(line));
      } catch {
        malformed = index + 1;
        break;
      }
    }
    if (malformed !== undefined) {
      console.log(`\n${group}: BROKEN — line ${malformed} is not valid JSON`);
      anyBroken = true;
      continue;
    }

    const result = verifyChain({
      entries,
      key: keyInfo.key,
      installationIsKeyed: keyInfo.key !== undefined,
      checkpoint: checkpoints[group],
    });
    anyChecked = true;

    console.log(`\n${group}:`);
    chain: {
      if (!result.ok && result.uncheckable) {
        // **Not counted as broken**, which is the whole point of the third
        // verdict: an operator reading "BROKEN" acts, and acting on a key they
        // have simply not supplied wastes an incident and teaches them to
        // discount the tool the next time it speaks.
        anyUncheckable = true;
        console.log(`  COULD NOT CHECK — ${result.why}`);
        if (result.remedy) {
          console.log(`  ${result.remedy}`);
        }
        break chain;
      }
      if (!result.ok) {
        anyBroken = true;
        console.log(`  BROKEN at entry ${result.at}: ${result.why}`);
        console.log(`  entries verified before the break: ${result.checked}`);
        break chain;
      }
      console.log(
        `  INTACT — ${result.checked} entr${result.checked === 1 ? "y" : "ies"} verified`,
      );
      if (segments.length > 1) {
        console.log(
          `  segments: ${segments.length - 1} archive${segments.length === 2 ? "" : "s"} and the active file`,
        );
      }
      // **Intact since, not intact throughout.** Every entry still here is the one
      // that was written; the alerts say what was lost or contradicted before.
      for (const alert of result.alerts) {
        anyAlerts = true;
        const range =
          alert.missingFrom !== undefined
            ? ` (entries #${alert.missingFrom}–#${alert.missingTo} are missing)`
            : "";
        console.log(`  INTEGRITY ALERT at entry #${alert.seq}${range}: ${alert.resource}`);
      }
      if (result.head) {
        console.log(`  chain head: #${result.head.seq}  ${result.head.hash}`);
        console.log(`  keyed: ${result.head.keyed === true}`);
      }
      if (result.checkpoint) {
        // **"Ahead" is the one thing it cannot be here, and this line said it.**
        // `verifyChain` returns BROKEN when `checkpoint.seq > lastSeq`, so any
        // disagreement surviving to this point is the checkpoint sitting
        // *behind* the ledger — and that state is legitimate and reachable:
        // `appendLedgerEntry` writes the entry first and the checkpoint second,
        // on purpose, so a crash between the two leaves exactly this. Printed as
        // "AHEAD of the ledger" it reads as entries removed from the end, which
        // is the one conclusion an operator must not draw from an INTACT chain.
        // Driven rather than reasoned about: a three-entry chain with the
        // checkpoint left at #2 printed "INTACT" and "#2 AHEAD of the ledger" in
        // consecutive lines.
        const headSeq = result.head?.seq ?? 0;
        const behind = headSeq - result.checkpoint.seq;
        console.log(
          `  checkpoint: #${result.checkpoint.seq} ${
            behind === 0
              ? "agrees"
              : `is ${behind} entr${behind === 1 ? "y" : "ies"} behind the ledger head ` +
                `(the newest were appended after the last checkpoint write; the chain itself verifies)`
          }`,
        );
      } else {
        console.log("  checkpoint: none recorded");
      }
    }
    if (lineage) {
      const signed = checkSignedHeads(
        group,
        entries,
        lineage,
        await readJsonLines(join(dir, "groups", group, "audit-ledger.jsonl.signed-heads")),
      );
      for (const problem of signed.problems) {
        signingBroken = true;
        console.log(`  SIGNED HISTORY BROKEN: ${problem}`);
      }
      if (signed.problems.length === 0) {
        console.log(
          signed.periodsChecked === 0
            ? "  signed history: no period has ended since this ledger began; only the ledger key protects it so far"
            : `  signed history: agrees with what ${signed.periodsChecked} ended period${signed.periodsChecked === 1 ? "" : "s"} signed` +
                (signed.signedThroughSeq !== undefined
                  ? `, through entry #${signed.signedThroughSeq}; later entries are protected by the ledger key alone until their period ends`
                  : ""),
        );
      }
    }
    const remembered = anchor?.heads?.[group];
    if (remembered) {
      const problem = rememberedHeadProblem(remembered, entries, anchor.seenAt);
      if (problem) {
        if (args.acceptSigningHistory) {
          console.log(`  ACCEPTED (--accept-signing-history): ${problem}`);
        } else {
          signingBroken = true;
          anchorHolds = false;
          console.log(`  BROKEN: ${problem}`);
        }
      }
    }
    if (result.ok && result.head) {
      seenHeads[group] = { seq: result.head.seq, hash: result.head.hash };
    }
  }

  // Remember what this run saw, for the next one. Only when what was remembered
  // before still holds (or was deliberately given up), and never when the
  // lineage itself is inconsistent: an anchor must not move onto a history this
  // run could not vouch for.
  if (
    lineage?.current &&
    !args.noAnchor &&
    lineage.problems.length === 0 &&
    (anchorHolds || args.acceptSigningHistory)
  ) {
    anchors[anchorKey] = {
      period: lineage.current.period,
      publicKey: lineage.current.publicKey,
      seenAt: new Date().toISOString(),
      // Heads of groups this run did not check (`--group`) are kept as they were.
      heads: { ...(args.acceptSigningHistory ? {} : anchor?.heads), ...seenHeads },
    };
    await writeAnchors(anchorPath, anchors);
  } else if (!lineage && anchor && args.acceptSigningHistory && !args.noAnchor) {
    // No history to move onto: the key given up is forgotten, so the next run remembers the
    // first period the dashboard signs instead of refusing it.
    delete anchors[anchorKey];
    await writeAnchors(anchorPath, anchors);
  }
  if (signingBroken) {
    anyBroken = true;
  }

  if (!anyChecked && !anyBroken && !anyUncheckable) {
    console.error("\ncannot verify: no ledgers were found to check");
    process.exit(2);
  }
  // **Broken outranks uncheckable, and both outrank intact.** A run that proved
  // one chain forged and could not read another has found tampering, and that
  // is the headline. A run that only failed to read has found nothing, and must
  // not be reported as though it had.
  if (anyBroken) {
    console.log(
      signingBroken
        ? "\nThe signed history is BROKEN: the ledger, or its signing history, is not what was signed or remembered."
        : "\nAt least one chain is BROKEN.",
    );
    process.exit(1);
  }
  if (anyUncheckable) {
    console.log(
      "\nAt least one chain COULD NOT BE CHECKED. That is not a pass and not a failure: " +
        "nothing here says those entries are intact, and nothing here says they are not.",
    );
    process.exit(2);
  }
  // Exit 0 either way: every entry still present verified. The wording is what
  // differs, so a reader who stops at the last line is not told "intact" alone
  // about a ledger that recorded losing part of its history (T73).
  console.log(
    anyAlerts
      ? "\nEvery chain checked is intact since the integrity alerts listed above."
      : "\nEvery chain checked is intact.",
  );
  process.exit(0);
}

await main();
