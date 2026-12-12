// Watching failed sign-ins by where they come from, not only by which account they name (OWASP
// Secure Coding Practices AM-31 "identify attacks against multiple user accounts" and AC-18
// "limit the number of transactions a single user or device can perform"; added 2026-12-09).
//
// The account throttle (`login-throttle.ts`) locks one account after five failures. It cannot see
// one source trying a few passwords against many accounts, which stays under every account's
// limit (password spraying), and its own documentation records that a source minting usernames can
// push a victim's counter out of its bounded table. This watches the other axis:
//
//   - **Detection.** A source whose failures name `SPRAY_DISTINCT_ACCOUNTS` different accounts in
//     one window is reported once per window, as an integrity-style ledger entry Root reads.
//   - **Slowing, not locking.** Past `FREE_FAILURES` failures in a window, each further failed
//     sign-in from that source is answered after a growing delay, up to `MAX_DELAY_MS`. A lockout
//     by source would be wrong here: with the Gateway on loopback behind SSH tunnels, every
//     operator arrives from 127.0.0.1, so locking the source would let one attacker sign everyone
//     out. A delay costs a person who mistypes nothing and costs a guessing script its speed.
//
// The source is the client address the Gateway resolves (trusted proxies honoured). In memory and
// bounded, like the throttle; the record that matters is the ledger entry.
export const SOURCE_WINDOW_MS = 15 * 60 * 1000;
export const FREE_FAILURES = 10;
export const DELAY_STEP_MS = 500;
export const MAX_DELAY_MS = 5_000;
export const SPRAY_DISTINCT_ACCOUNTS = 5;
export const MAX_TRACKED_SOURCES = 1000;
const MAX_NAMES_PER_SOURCE = 50;

type SourceRecord = {
  startedAtMs: number;
  failures: number;
  names: Set<string>;
  reported: boolean;
};

const sources = new Map<string, SourceRecord>();

function current(source: string, nowMs: number): SourceRecord {
  let record = sources.get(source);
  if (!record || nowMs - record.startedAtMs > SOURCE_WINDOW_MS) {
    record = { startedAtMs: nowMs, failures: 0, names: new Set(), reported: false };
    sources.delete(source);
    sources.set(source, record);
  }
  // Bounded: the oldest window goes first, which is the one closest to lapsing on its own.
  while (sources.size > MAX_TRACKED_SOURCES) {
    const oldest = sources.keys().next().value;
    if (oldest === undefined || oldest === source) {
      break;
    }
    sources.delete(oldest);
  }
  return record;
}

/** How long to hold the answer to a sign-in from this source, before it is even checked. */
export function signInDelayMs(source: string | undefined, nowMs = Date.now()): number {
  if (!source) {
    return 0;
  }
  const record = sources.get(source);
  if (!record || nowMs - record.startedAtMs > SOURCE_WINDOW_MS) {
    return 0;
  }
  const over = record.failures - FREE_FAILURES;
  return over > 0 ? Math.min(MAX_DELAY_MS, over * DELAY_STEP_MS) : 0;
}

/**
 * Counts a failed sign-in from `source` against the canonical account name it tried. Returns
 * `spray` the first time in a window the source has tried `SPRAY_DISTINCT_ACCOUNTS` accounts.
 */
export function noteSignInFailure(
  source: string | undefined,
  canonicalName: string,
  nowMs = Date.now(),
): { spray?: { distinctAccounts: number; failures: number } } {
  if (!source) {
    return {};
  }
  const record = current(source, nowMs);
  record.failures += 1;
  if (record.names.size < MAX_NAMES_PER_SOURCE) {
    record.names.add(canonicalName);
  }
  if (!record.reported && record.names.size >= SPRAY_DISTINCT_ACCOUNTS) {
    record.reported = true;
    return { spray: { distinctAccounts: record.names.size, failures: record.failures } };
  }
  return {};
}

/** Test-only reset. */
export function resetLoginSourceGuardForTests(): void {
  sources.clear();
}
