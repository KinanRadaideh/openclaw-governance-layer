// Which entries are the ledger's own alerts, and the names they are written under.
//
// Moved out of `audit-ledger.ts` whole on 2026-11-12, when T89's additions took
// that file past its 700-line limit: T16's rule, move a subject out rather than
// suppress the count. Everything here is re-exported from `audit-ledger.ts`, so
// its importers are unchanged.
import type { LedgerEntry } from "./audit-ledger.js";

/**
 * The labelled actor of the entries the ledger writes about itself (T73).
 *
 * Not an account and holding no tier, like `host-prompt` and `hitl-approval`, and
 * reserved for the same reason (`RESERVED_ACTOR_NAMES` in admin-audit.ts): an
 * account of this name would write entries a reader could not tell from the
 * ledger's own integrity alerts.
 */
export const LEDGER_INTEGRITY_ACTOR = "ledger-integrity";

/**
 * A gap line: the checkpoint and the ledger disagreed when an append came to
 * write, and this entry records how, before anything else is written (T73).
 */
export const LEDGER_GAP_ACTION = "governance.ledger.gap";

/**
 * A dashboard witness held a receipt for an entry the ledger no longer holds as
 * it was (T73, idea 4), or for a signing key the signing history no longer names
 * (T89). Written by `ledger-witness.ts` and `ledger-signing-witness.ts`.
 */
export const LEDGER_WITNESS_ACTION = "governance.ledger.witness-contradiction";

/**
 * The policy file was changed by something other than the governance store (T86 D9).
 * Written by `policy-seal.ts`. An alert about governance's own records, shown with the
 * two above, but not about the chain, which is intact: see `isGovernanceIntegrityAlert`.
 */
export const POLICY_FILE_ALERT_ACTION = "governance.policy.file-changed";

/**
 * A signing period began with no handover, because the key before it was lost or
 * replaced (T89). Written by `ledger-signing.ts`; leaves the chain intact.
 */
export const LEDGER_SIGNING_BREAK_ACTION = "governance.ledger.signing-key-replaced";

/** Whether an entry is one of the ledger's own integrity alerts. */
export function isLedgerIntegrityAlert(entry: LedgerEntry): boolean {
  return (
    entry.entryKind === "admin" &&
    entry.actor === LEDGER_INTEGRITY_ACTOR &&
    entry.keyed === true &&
    (entry.toolName === LEDGER_GAP_ACTION || entry.toolName === LEDGER_WITNESS_ACTION)
  );
}

/**
 * Whether an entry is any integrity alert a person is shown (T73's banner): the ledger's
 * own, the policy file's (T86 D9) and a replaced signing key's (T89). Verification counts
 * the first kind only, because the other two leave the chain intact.
 */
export function isGovernanceIntegrityAlert(entry: LedgerEntry): boolean {
  return (
    isLedgerIntegrityAlert(entry) ||
    (entry.entryKind === "admin" &&
      entry.actor === LEDGER_INTEGRITY_ACTOR &&
      entry.keyed === true &&
      (entry.toolName === POLICY_FILE_ALERT_ACTION ||
        entry.toolName === LEDGER_SIGNING_BREAK_ACTION))
  );
}
