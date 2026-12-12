// Brute-force protection for governance dashboard logins.
//
// OWASP Secure Coding Practices (an engineering standard this project commits
// to) calls out broken authentication, of which unlimited credential guessing
// is the most basic form. The Gateway rate-limits its own shared-secret auth
// (src/gateway/auth-rate-limit.ts), but that gate is already satisfied by the
// time a governance login is attempted, so this second credential needs its
// own throttle.
//
// **Kept on disk since 2026-12-09** (OWASP Secure Coding Practices AM-19). It was in memory, on
// the reasoning that an attacker cannot force a restart from here; but a restart happens for
// other reasons (an update, a crash, the operator), and each one gave every locked account a
// fresh five guesses. The table is now written to `login-throttle.json` in the governance
// directory (mode 0600) after every change and read back on first use, so a lockout lasts its
// fifteen minutes whatever the process does. What is stored is what the table already held:
// canonical account names, counts and times, never a password.
//
// **There is no command line any more, and this paragraph is kept because the
// reasoning outlives it.** Until 2026-09-07 `governance login` existed and was
// deliberately *not* throttled by this module: it ran in its own process, so
// every invocation started with an empty table. That was not a gap being
// deferred — the command line was not a security boundary, the filesystem was
// the real one there, so what that surface owed was a *record* rather than a
// refusal, and it wrote one (finding 226).
//
// The general shape is what to carry forward: **an in-memory throttle protects
// exactly one process**, so any future surface that runs outside the Gateway
// inherits the same limitation and owes the same record. The removed surface's
// source is archived in `old-docs/removed-cli-surface/`.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalAccountName } from "./account-name.js";
import { governanceHomeDir } from "./paths.js";
const MAX_ATTEMPTS = 5;
const WINDOW_MS = 15 * 60 * 1000;
const LOCKOUT_MS = 15 * 60 * 1000;
export const MAX_TRACKED_KEYS = 1000;

type AttemptRecord = { failures: number; firstFailureAtMs: number; lockedUntilMs?: number };

const attempts = new Map<string, AttemptRecord>();

/** Which governance directory the table was read from; another one is read afresh. */
let loadedFrom: string | undefined;

function storePath(): string {
  return join(governanceHomeDir(), "login-throttle.json");
}

function isRecord(value: unknown): value is AttemptRecord {
  const record = value as AttemptRecord;
  return (
    typeof record === "object" &&
    record !== null &&
    Number.isFinite(record.failures) &&
    Number.isFinite(record.firstFailureAtMs) &&
    (record.lockedUntilMs === undefined || Number.isFinite(record.lockedUntilMs))
  );
}

/** Reads the stored table once per governance directory. A missing or damaged file is empty. */
function ensureLoaded(): void {
  const path = storePath();
  if (loadedFrom === path) {
    return;
  }
  attempts.clear();
  loadedFrom = path;
  try {
    const stored = JSON.parse(readFileSync(path, "utf8")) as { attempts?: Record<string, unknown> };
    for (const [key, record] of Object.entries(stored.attempts ?? {}).slice(0, MAX_TRACKED_KEYS)) {
      if (isRecord(record)) {
        attempts.set(key, record);
      }
    }
  } catch {
    // Nothing stored yet, or unreadable: start empty, as the in-memory table always did.
  }
}

/**
 * Writes the table. Best-effort: a sign-in must not fail because its throttle could not be saved;
 * the table in memory still protects this process.
 */
function persist(): void {
  try {
    const path = storePath();
    mkdirSync(governanceHomeDir(), { recursive: true, mode: 0o700 });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(
      temporary,
      JSON.stringify({ version: 1, attempts: Object.fromEntries(attempts) }),
      {
        mode: 0o600,
      },
    );
    renameSync(temporary, path);
  } catch {
    // See above.
  }
}

/**
 * When a record would lapse on its own: the moment it stops protecting anything.
 *
 * A locked record lapses when the lockout ends; an unlocked one lapses when its
 * failure window closes. Evicting by this, rather than by lock state or by
 * insertion order, is what makes the bound below degrade in the right direction.
 */
function lapsesAtMs(record: AttemptRecord): number {
  return record.lockedUntilMs ?? record.firstFailureAtMs + WINDOW_MS;
}

/**
 * Drops what has expired, then holds the table to its budget.
 *
 * **`activeKey` is the account whose attempt is being handled right now, and it
 * is never the eviction victim (finding 225).** Without that exemption the bound
 * was a complete bypass of the throttle, by the exact inverse of the bug it was
 * written to fix.
 *
 * The original defect (104/105) was that a thousand throwaway logins evicted a
 * real account's *lockout*. The repair protected lockouts by shedding unlocked
 * records first: which handed the attacker a better move. Fill the table with
 * lockouts on **invented** usernames, and from then on a real account's first
 * failure is the only unlocked record present, so it is deleted on the very next
 * call and the counter restarts at one. Measured: with the table full, `root`
 * took five hundred guesses without ever locking out, and the counter never rose
 * above 1. The lockout did not need evicting, because it could never be made.
 *
 * Two changes, and neither is sufficient alone:
 *
 *   1. **The active key is exempt**, so an account being tried can always
 *      accumulate its own failures.
 *   2. Among the rest the victim is the least protective, **unlocked before
 *      locked**, which is 104/105's property kept, and within each class the one
 *      that **lapses soonest**. That last part was previously claimed for
 *      "oldest" and was not true of it: a record is inserted on the first
 *      failure and locked on the fifth, so the oldest-inserted lockout is
 *      routinely the *last* to lapse: and it is the account under sustained
 *      attack whose two timestamps are furthest apart.
 *
 * ## What this does not fix, and why no eviction order can
 *
 * An attacker who keeps a throwaway failure interleaved between every guess can
 * still push a victim's in-progress counter out, because the table is keyed on a
 * username the attacker invents freely and every slot is contested. No choice of
 * victim helps: whatever shape is treated as worth keeping, most failures,
 * newest, oldest, locked, can be imitated by the flood, and refusing to admit
 * new keys when full simply means the victim is never counted at all. **A
 * username-keyed table with a hard bound cannot survive an opponent who mints
 * usernames**; that is a property of the key, not of the policy.
 *
 * The reach is worth stating exactly, because it is neither trivial nor
 * catastrophic: `authorizeControlUiReadRequest` runs before this route, so a
 * stranger on the internet cannot get here. Somebody holding the shared secret,
 * a device token or the SSH tunnel, and **no governance account**, can. That
 * is precisely the population this login exists to stop, since it is a second
 * gate stacked on the first (see `handleGovernanceAuthRequest`), so defeating
 * the throttle collapses it into unlimited guessing.
 *
 * What changed is the cost and the visibility. Before, one flood of five
 * thousand requests disabled the throttle for every account permanently and
 * unattended. Now it must be *sustained*, a thousand lockouts refreshed every
 * fifteen minutes, plus one extra request per guess, per target, and every one
 * of those failures reaches the tamper-evident ledger (`auth-audit.ts`), where
 * that pattern is what an investigation is looking for. The defence that would
 * actually bound an anonymous flood is a per-source limit, which belongs to the
 * Gateway's transport layer and not to this module.
 */
function prune(nowMs: number, activeKey?: string): void {
  for (const [key, record] of attempts) {
    const expired =
      (record.lockedUntilMs !== undefined && record.lockedUntilMs <= nowMs) ||
      (record.lockedUntilMs === undefined && nowMs - record.firstFailureAtMs > WINDOW_MS);
    if (expired) {
      attempts.delete(key);
    }
  }
  while (attempts.size > MAX_TRACKED_KEYS) {
    let victim: string | undefined;
    let victimRank = Number.POSITIVE_INFINITY;
    let victimLapsesAt = Number.POSITIVE_INFINITY;
    for (const [key, record] of attempts) {
      if (key === activeKey) {
        continue;
      }
      // A lockout is protecting something and an in-progress count is not yet,
      // so rank is the first comparison and time only breaks ties within a rank.
      const rank = record.lockedUntilMs !== undefined && record.lockedUntilMs > nowMs ? 1 : 0;
      const lapsesAt = lapsesAtMs(record);
      if (rank < victimRank || (rank === victimRank && lapsesAt < victimLapsesAt)) {
        victimRank = rank;
        victimLapsesAt = lapsesAt;
        victim = key;
      }
    }
    if (victim === undefined) {
      break;
    }
    attempts.delete(victim);
  }
}

/**
 * Canonical throttle key for a submitted username.
 *
 * Must fold the same way account lookup does. It previously used only
 * `trim().toLowerCase()` while `user-store` resolved accounts through NFKC, so
 * `adｍin` (fullwidth U+FF4D) authenticated against the real `admin` account
 * while counting against a *separate* throttle bucket, one fresh five-attempt
 * quota per Unicode variant, of which there are thousands.
 */
export function loginThrottleKey(username: string): string {
  return canonicalAccountName(username);
}

export type ThrottleState = { allowed: boolean; retryAfterSeconds?: number };

/** Checks whether this key may attempt a login right now. */
export function checkLoginAllowed(key: string, nowMs = Date.now()): ThrottleState {
  ensureLoaded();
  // Exempt for the same reason `recordLoginFailure` exempts it: the route calls
  // this immediately before recording, so evicting the key here would destroy
  // the counter one step earlier than the bug this closes did.
  prune(nowMs, key);
  const record = attempts.get(key);
  if (record?.lockedUntilMs !== undefined && record.lockedUntilMs > nowMs) {
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil((record.lockedUntilMs - nowMs) / 1000),
    };
  }
  return { allowed: true };
}

/**
 * Outcome of recording one failure.
 *
 * `lockedOut` is true on the single attempt that *trips* the lockout, not on
 * the attempts refused afterwards: those never reach here, because
 * `checkLoginAllowed` turns them away first. That makes it exactly the edge an
 * audit entry should be written on: once per lockout rather than once per
 * rejected request, which is the difference between a signal and a flood.
 *
 * Reported rather than inferred by the caller. Re-deriving "did that reach five
 * failures?" at the HTTP route would mean a second copy of the threshold, and
 * two statements of one intention drifting apart is this project's most
 * frequently found defect.
 */
export type LoginFailureResult = { failures: number; lockedOut: boolean };

export function recordLoginFailure(key: string, nowMs = Date.now()): LoginFailureResult {
  ensureLoaded();
  prune(nowMs, key);
  const record = attempts.get(key);
  if (!record || nowMs - record.firstFailureAtMs > WINDOW_MS) {
    attempts.set(key, { failures: 1, firstFailureAtMs: nowMs });
    persist();
    return { failures: 1, lockedOut: false };
  }
  const alreadyLocked = record.lockedUntilMs !== undefined && record.lockedUntilMs > nowMs;
  record.failures += 1;
  if (record.failures >= MAX_ATTEMPTS) {
    record.lockedUntilMs = nowMs + LOCKOUT_MS;
  }
  persist();
  return {
    failures: record.failures,
    lockedOut: !alreadyLocked && record.lockedUntilMs !== undefined,
  };
}

export function recordLoginSuccess(key: string): void {
  ensureLoaded();
  if (attempts.delete(key)) {
    persist();
  }
}

/**
 * Drops whatever this table holds about a username, because the account that
 * owned it is gone.
 *
 * Separate from `recordLoginSuccess` despite doing the same thing to the map,
 * and deliberately: that one means "this person proved who they are", this one
 * means "there is no longer a person here". They happen to coincide today and
 * there is no reason they must, so the deletion path says what it means rather
 * than borrowing a success it did not have.
 *
 * A username is released when its account is deleted and can be claimed again
 * immediately. A lockout left behind outlives the person it was counted
 * against, and the next holder of the name meets it as a refusal to sign in
 * with nothing anywhere explaining why.
 */
export function forgetLoginThrottle(username: string): void {
  ensureLoaded();
  if (attempts.delete(loginThrottleKey(username))) {
    persist();
  }
}

/** Test-only reset so suites do not leak throttle state into each other. */
export function resetLoginThrottle(): void {
  attempts.clear();
  // Marked as loaded for the directory now in force (a path, no file access), so the reset table
  // is not refilled from a file an earlier test wrote. Another directory is still read afresh.
  loadedFrom = storePath();
}

/** Test-only: forget the table in memory as a restarted process would, keeping the stored file. */
export function simulateThrottleRestartForTests(): void {
  attempts.clear();
  loadedFrom = undefined;
}
