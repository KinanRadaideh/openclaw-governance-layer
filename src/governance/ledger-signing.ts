// A ledger key taken once must not be useful for ever (T89).
//
// **The gap this narrows.** Every entry is sealed with one HMAC key that never
// changes. Whoever copies it once, from a backup, a disk image or a few minutes
// on the host, can rewrite the whole history at any later time and reseal it
// perfectly. Nothing on the server tells the rewrite from the original.
//
// **What is added, and what is left alone.** The HMAC chain is untouched: same
// key, same entries, same verification. On top of it the installation keeps a
// *signing period*. Each period has its own Ed25519 key pair. When a period
// ends the server:
//
//   1. signs, for every organisation, the statement "the ledger of G had reached
//      entry N with fingerprint H" (a *closing head*);
//   2. signs the next period's public key with the old private key (the
//      *handover*), and appends it to the public lineage;
//   3. destroys the old private key.
//
// Each entry's seal covers the previous entry's, so H commits to every entry up
// to N, and one signature covers the whole history so far. A thief who later
// holds the HMAC key and the *current* private key can reseal any history they
// like, but cannot sign a closing head for a period that has ended: that private
// key no longer exists. The rewrite then contradicts a statement only the
// original installation could have made (forward security, Bellare and Yee 2003;
// signed log heads as in Certificate Transparency, RFC 6962).
//
// **Public keys are not secret.** The lineage and the closing heads sit in
// plain files and anybody may check them; nothing here needs the HMAC key.
// That is what lets a browser check the lineage itself (`ledger-signing-witness.ts`).
//
// **What this does not claim.**
//
//   - The period still running is protected by the HMAC alone, as before: its
//     private key exists and can sign whatever its holder likes.
//   - Somebody who keeps control of the host takes every new key as it is made.
//     This bounds a theft, not an occupation.
//   - Destroying a key is overwriting a file. A journalling filesystem, an SSD's
//     spare blocks or a backup taken during the period may still hold it.
//   - Whoever can rebuild the whole lineage from nothing can sign anything; what
//     stops that is a copy of an earlier key held somewhere else, which is the
//     browsers' job, not this module's.
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import {
  appendFile,
  chmod,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  appendIntegrityAlert,
  LEDGER_SIGNING_BREAK_ACTION,
  readLedgerHead,
} from "./audit-ledger.js";
import { withFileLock } from "./file-lock.js";
import { readLedgerKeyIfPresent } from "./ledger-key.js";
import {
  governanceHomeDir,
  groupDir,
  ledgerSignedHeadsFilePath,
  ledgerSigningDir,
} from "./paths.js";

/** One period's public record. `handover` is the previous period's signature over it. */
export type SigningLineageRecord = {
  period: number;
  /** The raw 32-byte Ed25519 public key, hexadecimal. */
  publicKey: string;
  startedAt: string;
  /** Absent on the first period, and on a period begun after the previous key was lost. */
  handover?: string;
};

/** "The ledger of `groupId` had reached entry `seq` with fingerprint `hash`", signed. */
export type SignedLedgerHead = {
  groupId: string;
  period: number;
  seq: number;
  hash: string;
  signedAt: string;
  /** `closing`: the period's last word, kept on disk. `interim`: handed to a browser. */
  kind: "closing" | "interim";
  signature: string;
};

/** The period now running, without its private key. */
export type CurrentSigningPeriod = { period: number; publicKey: string; startedAt: string };

type StoredKey = CurrentSigningPeriod & { /** PKCS#8 DER, base64. */ privateKey: string };

const LINEAGE_LABEL = "openclaw-ledger-lineage/v1";
const HEAD_LABEL = "openclaw-ledger-head/v1";
/** The fingerprint an empty ledger's head carries, as `audit-ledger.ts` writes it. */
export const EMPTY_LEDGER_HASH = "0".repeat(64);
/** The fixed DER prefix of an Ed25519 public key (RFC 8410). */
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const HEX_PUBLIC_KEY = /^[0-9a-f]{64}$/;
const HEX_SIGNATURE = /^[0-9a-f]{128}$/;

/** A day: long enough that a rollover is rare, short enough that a theft's reach is small. */
const DEFAULT_PERIOD_MINUTES = 24 * 60;

let periodMsForTests: number | undefined;

/** Test-only: a period of this many milliseconds; `undefined` restores the default. */
export function setLedgerSigningPeriodMsForTests(ms: number | undefined): void {
  periodMsForTests = ms;
}

/**
 * How long a signing period lasts.
 *
 * `OPENCLAW_GOVERNANCE_LEDGER_SIGNING_PERIOD_MINUTES` shortens or lengthens it. A
 * shorter period shrinks the stretch only the HMAC protects and costs one small
 * file write per organisation per period; nothing else depends on the number.
 */
export function ledgerSigningPeriodMs(): number {
  if (periodMsForTests !== undefined) {
    return periodMsForTests;
  }
  const supplied = Number(process.env.OPENCLAW_GOVERNANCE_LEDGER_SIGNING_PERIOD_MINUTES);
  const minutes = Number.isFinite(supplied) && supplied >= 1 ? supplied : DEFAULT_PERIOD_MINUTES;
  return minutes * 60_000;
}

function currentKeyPath(): string {
  return join(ledgerSigningDir(), "current.json");
}
function nextKeyPath(): string {
  return join(ledgerSigningDir(), "next.json");
}
export function ledgerSigningLineagePath(): string {
  return join(ledgerSigningDir(), "lineage.jsonl");
}

/** The exact bytes a handover signs. Shared with the dashboard, which checks it. */
export function lineageMessage(
  record: Pick<SigningLineageRecord, "period" | "publicKey" | "startedAt">,
  previousPublicKey: string,
): Buffer {
  return Buffer.from(
    `${LINEAGE_LABEL}\n${record.period}\n${record.publicKey}\n${record.startedAt}\n${previousPublicKey}`,
    "utf8",
  );
}

/** The exact bytes a signed head signs. */
export function headMessage(head: Omit<SignedLedgerHead, "signature">): Buffer {
  return Buffer.from(
    `${HEAD_LABEL}\n${head.groupId}\n${head.period}\n${head.seq}\n${head.hash}\n${head.signedAt}\n${head.kind}`,
    "utf8",
  );
}

function publicKeyObject(hex: string): KeyObject {
  return createPublicKey({
    key: Buffer.concat([SPKI_PREFIX, Buffer.from(hex, "hex")]),
    format: "der",
    type: "spki",
  });
}

function publicKeyHex(key: KeyObject): string {
  return (key.type === "private" ? createPublicKey(key) : key)
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
}

function privateKeyObject(stored: StoredKey): KeyObject {
  return createPrivateKey({
    key: Buffer.from(stored.privateKey, "base64"),
    format: "der",
    type: "pkcs8",
  });
}

/** Whether `signature` is `publicKey`'s over `message`. Never throws on a malformed value. */
export function signatureIsValid(message: Buffer, signature: string, publicKey: string): boolean {
  if (!HEX_SIGNATURE.test(signature) || !HEX_PUBLIC_KEY.test(publicKey)) {
    return false;
  }
  try {
    return verify(null, message, publicKeyObject(publicKey), Buffer.from(signature, "hex"));
  } catch {
    return false;
  }
}

function newStoredKey(period: number, startedAt: string): StoredKey {
  const pair = generateKeyPairSync("ed25519");
  return {
    period,
    publicKey: publicKeyHex(pair.publicKey),
    startedAt,
    privateKey: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
  };
}

async function readStoredKey(path: string): Promise<StoredKey | undefined> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw err;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<StoredKey>;
    if (
      typeof parsed.period !== "number" ||
      !Number.isInteger(parsed.period) ||
      parsed.period < 1 ||
      typeof parsed.publicKey !== "string" ||
      typeof parsed.privateKey !== "string" ||
      typeof parsed.startedAt !== "string"
    ) {
      return undefined;
    }
    const stored = parsed as StoredKey;
    // The file must hold the private half of the key it names; a private key
    // swapped under an unchanged public one would otherwise sign heads nobody
    // can verify, and say nothing about it.
    return publicKeyHex(privateKeyObject(stored)) === stored.publicKey ? stored : undefined;
  } catch {
    // Overwritten, cut short or not a key: the same as a key that is gone.
    return undefined;
  }
}

async function writeStoredKey(path: string, stored: StoredKey): Promise<void> {
  await writeFile(path, JSON.stringify(stored), { encoding: "utf8", mode: 0o600 });
  await chmod(path, 0o600).catch(() => {});
}

/**
 * Overwrites a key file before it is replaced.
 *
 * Best effort and said so in the header: this reaches the blocks the file
 * occupies now, not a journal, a snapshot or a backup.
 */
async function destroyKeyFile(path: string): Promise<void> {
  try {
    const handle = await open(path, "r+");
    try {
      const { size } = await handle.stat();
      await handle.write(Buffer.alloc(size), 0, size, 0);
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // Already gone, or not writable: the rename or removal that follows decides.
  }
}

/** What the lineage file holds: the records that parse, and how many lines did not. */
export async function readSigningLineage(): Promise<{
  records: SigningLineageRecord[];
  malformed: number;
}> {
  let raw: string;
  try {
    raw = await readFile(ledgerSigningLineagePath(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { records: [], malformed: 0 };
    }
    throw err;
  }
  const records: SigningLineageRecord[] = [];
  let malformed = 0;
  for (const line of raw.split("\n")) {
    if (!line.trim()) {
      continue;
    }
    try {
      const parsed = JSON.parse(line) as Partial<SigningLineageRecord>;
      if (
        typeof parsed.period === "number" &&
        Number.isInteger(parsed.period) &&
        typeof parsed.publicKey === "string" &&
        HEX_PUBLIC_KEY.test(parsed.publicKey) &&
        typeof parsed.startedAt === "string" &&
        (parsed.handover === undefined || typeof parsed.handover === "string")
      ) {
        records.push({
          period: parsed.period,
          publicKey: parsed.publicKey,
          startedAt: parsed.startedAt,
          ...(parsed.handover ? { handover: parsed.handover } : {}),
        });
        continue;
      }
    } catch {
      // Counted below.
    }
    malformed += 1;
  }
  return { records, malformed };
}

/** One group's closing heads, oldest first, and how many lines did not parse. */
export async function readClosingHeads(
  groupId: string,
): Promise<{ heads: SignedLedgerHead[]; malformed: number }> {
  let raw: string;
  try {
    raw = await readFile(ledgerSignedHeadsFilePath(groupId), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { heads: [], malformed: 0 };
    }
    throw err;
  }
  const heads: SignedLedgerHead[] = [];
  let malformed = 0;
  for (const line of raw.split("\n")) {
    if (!line.trim()) {
      continue;
    }
    try {
      const parsed = JSON.parse(line) as Partial<SignedLedgerHead>;
      if (
        parsed.groupId === groupId &&
        typeof parsed.period === "number" &&
        typeof parsed.seq === "number" &&
        typeof parsed.hash === "string" &&
        typeof parsed.signedAt === "string" &&
        parsed.kind === "closing" &&
        typeof parsed.signature === "string"
      ) {
        heads.push(parsed as SignedLedgerHead);
        continue;
      }
    } catch {
      // Counted below.
    }
    malformed += 1;
  }
  return { heads, malformed };
}

function signHead(stored: StoredKey, head: Omit<SignedLedgerHead, "signature">): SignedLedgerHead {
  return {
    ...head,
    signature: sign(null, headMessage(head), privateKeyObject(stored)).toString("hex"),
  };
}

/** Every group with a directory, the installation's own chain among them. */
async function listGroupIds(): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(join(governanceHomeDir(), "groups"));
  } catch {
    return [];
  }
  return names
    .filter((name) => {
      try {
        groupDir(name);
        return true;
      } catch {
        return false;
      }
    })
    .toSorted();
}

async function appendLineage(record: SigningLineageRecord): Promise<void> {
  await appendFile(ledgerSigningLineagePath(), `${JSON.stringify(record)}\n`, { mode: 0o600 });
}

/**
 * Ends the running period: closing heads, handover, destruction, in that order.
 *
 * **The order is the crash safety.** The closing heads are written first and are
 * skipped if already there, so a rollover that died part-way is resumed, not
 * repeated. The next key is on disk (`next.json`) before the lineage names it,
 * so the lineage never names a key nobody holds. The old key is destroyed last:
 * dying before that leaves a key that should be gone, which `settle` finishes
 * on the next call; dying after it leaves nothing to finish.
 *
 * `startedAt` is taken **before** the groups are listed. Every group whose first
 * entry is older than it therefore has a closing head for the period that just
 * ended, which is the rule the verifier holds a missing head to.
 */
async function rollLocked(current: StoredKey): Promise<StoredKey> {
  const startedAt = new Date().toISOString();
  for (const groupId of await listGroupIds()) {
    const { heads } = await readClosingHeads(groupId);
    if (heads.some((head) => head.period === current.period)) {
      continue;
    }
    const head = (await readLedgerHead(groupId)) ?? { seq: 0, hash: EMPTY_LEDGER_HASH };
    const closing = signHead(current, {
      groupId,
      period: current.period,
      seq: head.seq,
      hash: head.hash,
      signedAt: startedAt,
      kind: "closing",
    });
    await appendFile(ledgerSignedHeadsFilePath(groupId), `${JSON.stringify(closing)}\n`, {
      mode: 0o600,
    });
  }
  const next = newStoredKey(current.period + 1, startedAt);
  await writeStoredKey(nextKeyPath(), next);
  await appendLineage({
    period: next.period,
    publicKey: next.publicKey,
    startedAt,
    handover: sign(
      null,
      lineageMessage(next, current.publicKey),
      privateKeyObject(current),
    ).toString("hex"),
  });
  await destroyKeyFile(currentKeyPath());
  await rename(nextKeyPath(), currentKeyPath());
  return next;
}

/**
 * Begins a period with no handover, because the key that would sign one is gone.
 *
 * The lineage then shows a break at this period, which the verifier reports and
 * every browser that remembers an earlier key refuses. That is the intended
 * outcome: a lost or replaced signing key is not something to paper over, and
 * nothing here may stop the ledger being written.
 */
async function beginWithoutHandover(period: number): Promise<StoredKey> {
  const stored = newStoredKey(period, new Date().toISOString());
  await rm(nextKeyPath(), { force: true });
  await writeStoredKey(currentKeyPath(), stored);
  await appendLineage({
    period: stored.period,
    publicKey: stored.publicKey,
    startedAt: stored.startedAt,
  });
  return stored;
}

/** Brings the key file and the lineage into agreement, whatever a crash or an edit left. */
async function settle(): Promise<StoredKey> {
  const { records } = await readSigningLineage();
  const last = records.at(-1);
  const current = await readStoredKey(currentKeyPath());
  if (!last) {
    if (current?.period === 1) {
      // Died between writing the first key and naming it.
      await appendLineage({
        period: 1,
        publicKey: current.publicKey,
        startedAt: current.startedAt,
      });
      return current;
    }
    return beginWithoutHandover(1);
  }
  if (current && current.period === last.period && current.publicKey === last.publicKey) {
    await rm(nextKeyPath(), { force: true });
    return current;
  }
  const next = await readStoredKey(nextKeyPath());
  if (next && next.period === last.period && next.publicKey === last.publicKey) {
    // Died between naming the next key and destroying the old one.
    await destroyKeyFile(currentKeyPath());
    await rename(nextKeyPath(), currentKeyPath());
    return next;
  }
  const begun = await beginWithoutHandover(last.period + 1);
  await recordSigningBreak(last.period, begun);
  return begun;
}

/** The `ruleId` of the alert a break at `period` leaves. */
export function signingBreakSubject(period: number): string {
  return `signing-break:${period}`;
}

/**
 * Writes the break into every organisation's chain as a sealed alert for Root.
 *
 * **This is the recorded procedure for the ordinary causes.** A restore from a
 * backup that leaves the private key out (as a backup should), a key file lost
 * to a disk fault, and a signing history somebody replaced all arrive here and
 * look the same from inside. So nothing is decided here: the alert states what
 * was found, Root finds out which it was and acknowledges it with the reason
 * (`ledger-alerts.ts`), and that acknowledgement is what the next reader of the
 * chain sees. An attacker gains nothing from it: the alert cannot be removed
 * without cutting the chain, and acknowledging it is a sealed statement in
 * Root's name that the signing history changed.
 *
 * Never throws, and never creates the ledger key: an installation with no key
 * has no keyed chain to write a sealed alert into.
 */
async function recordSigningBreak(lostPeriod: number, begun: StoredKey): Promise<void> {
  try {
    if (!(await readLedgerKeyIfPresent())) {
      return;
    }
    const { listUsers } = await import("./user-store.js");
    const groups = new Set(
      (await listUsers())
        .map((user) => user.groupId?.trim())
        .filter((id): id is string => Boolean(id)),
    );
    for (const groupId of groups) {
      await appendIntegrityAlert(groupId, {
        toolName: LEDGER_SIGNING_BREAK_ACTION,
        ruleId: signingBreakSubject(begun.period),
        resource:
          `Integrity alert: the ledger signing key of period ${lostPeriod} could not be used (its file is ` +
          "missing, damaged or not the key the signing history names), so period " +
          `${begun.period} began with a new key (${begun.publicKey.slice(0, 16)}) and no handover. No statement ` +
          `closes period ${lostPeriod}, and every browser or offline checker that remembers an earlier key ` +
          "will report that the signing history does not continue. This is what a restore from a " +
          "backup or a lost key file leaves; if neither happened, the signing history was " +
          "replaced. Root must review and acknowledge it on the dashboard.",
      });
    }
  } catch {
    // The break is in the lineage whatever happens here, and the verifier states it.
  }
}

type Cached = { home: string; key: StoredKey; dueAt: number };
let cached: Cached | undefined;
/** Homes this process has found without a lineage, and when it last looked. */
let absent: { home: string; checkedAt: number } | undefined;

/** Test-only: forget what this process holds, as a restart would. */
export function resetLedgerSigningForTests(): void {
  cached = undefined;
  absent = undefined;
}

function remember(key: StoredKey): StoredKey {
  cached = {
    home: governanceHomeDir(),
    key,
    dueAt: Date.parse(key.startedAt) + ledgerSigningPeriodMs(),
  };
  absent = undefined;
  return key;
}

function isDue(key: StoredKey): boolean {
  const started = Date.parse(key.startedAt);
  // An unreadable start time is treated as due: a period nobody can date must end.
  return !Number.isFinite(started) || Date.now() >= started + ledgerSigningPeriodMs();
}

async function ensureStoredKey(): Promise<StoredKey> {
  if (cached && cached.home === governanceHomeDir() && Date.now() < cached.dueAt) {
    return cached.key;
  }
  await mkdir(ledgerSigningDir(), { recursive: true, mode: 0o700 });
  // One lock for the lineage and the key file, across processes. The ledger's own
  // lock is taken inside it (to read a head) and never the other way round.
  return withFileLock(ledgerSigningLineagePath(), async () => {
    let key = await settle();
    if (isDue(key)) {
      key = await rollLocked(key);
    }
    return remember(key);
  });
}

/**
 * The period now running, begun on first use and rolled over when it is due.
 *
 * Called by the dashboard's routes. The first call on an installation begins
 * period 1; nothing before that is covered by a signature, and the verifier
 * says from which entry the signed history starts.
 */
export async function ensureLedgerSigning(): Promise<CurrentSigningPeriod> {
  const { period, publicKey, startedAt } = await ensureStoredKey();
  return { period, publicKey, startedAt };
}

/**
 * Rolls the period over if it is due, for the ledger's append path.
 *
 * **Never begins signing and never throws.** Beginning is the dashboard's act, so
 * a process that only appends (and every test that never opens a dashboard)
 * writes no key. A rollover that fails must not cost the entry that triggered
 * it: the period simply stays open until the next append tries again, and the
 * verifier reports a period that has run past its length.
 */
export async function rollLedgerSigningIfDue(): Promise<void> {
  const home = governanceHomeDir();
  if (cached && cached.home === home) {
    if (Date.now() < cached.dueAt) {
      return;
    }
  } else {
    if (absent && absent.home === home && Date.now() - absent.checkedAt < 30_000) {
      return;
    }
    try {
      await readFile(ledgerSigningLineagePath());
    } catch {
      absent = { home, checkedAt: Date.now() };
      return;
    }
  }
  try {
    await ensureStoredKey();
  } catch {
    // See above: the next append tries again.
  }
}

/**
 * The running period, and the head as it is now signed with that period's key,
 * for a browser to keep. One call for both, so the key named and the key that
 * signed are the same one even when a rollover falls between two requests.
 * No `head` while the ledger is empty.
 */
export async function issueSignedLedgerHead(
  groupId: string,
): Promise<{ current: CurrentSigningPeriod; head?: SignedLedgerHead }> {
  const stored = await ensureStoredKey();
  const current = {
    period: stored.period,
    publicKey: stored.publicKey,
    startedAt: stored.startedAt,
  };
  const head = await readLedgerHead(groupId);
  if (!head) {
    return { current };
  }
  return {
    current,
    head: signHead(stored, {
      groupId,
      period: stored.period,
      seq: head.seq,
      hash: head.hash,
      signedAt: new Date().toISOString(),
      kind: "interim",
    }),
  };
}
