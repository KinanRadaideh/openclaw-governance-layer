// Recording requests that present a governance session the server no longer honours
// (OWASP Secure Coding Practices, Error Handling and Logging: "log attempts to connect with
// invalid or expired session tokens"; added 2026-12-09).
//
// A browser whose session ran out, was ended by a sign-in elsewhere, or was signed out keeps
// sending its cookie until the page notices; a forged or stolen-and-revoked token arrives the
// same way. Before this, every one of them was answered 401 and left no trace, so the ledger
// could not show someone trying an old cookie after a password reset.
//
// **Bounded, and for the same reason `auth-audit.ts` bounds failed sign-ins.** Presenting a
// cookie needs nothing but the Gateway gate, and the ledger never deletes, so an unbounded record
// would be a disk-fill lever. Two bounds apply:
//
//   1. **Once per token per window.** A dashboard left open on an ended session polls every few
//      seconds until it reloads; one entry says what happened, a hundred say nothing more.
//   2. **A cap per window across all tokens**, past which rejections are counted and the count is
//      written as one entry when the window rolls over or the next rejection after it arrives.
//
// Best-effort like every authentication entry: a ledger that cannot be written must not turn a
// sign-in screen into an outage (`auth-audit.ts`, `writeAuthEntry`).
import { createHash } from "node:crypto";
import { ADMIN_ACTIONS, recordAdminAction, UNAUTHENTICATED_ACTOR } from "./admin-audit.js";
import { INSTALLATION_LEDGER_GROUP } from "./paths.js";
import type { SessionRejection } from "./session-tokens.js";

export const SESSION_REJECTION_WINDOW_MS = 15 * 60 * 1000;
export const MAX_SESSION_REJECTION_ENTRIES_PER_WINDOW = 100;

type RejectionWindow = {
  startedAtMs: number;
  seen: Set<string>;
  recorded: number;
  suppressed: number;
};

let window: RejectionWindow | undefined;

/** Why a presented session was refused, in the words the ledger uses. */
function describe(rejection: SessionRejection): string {
  switch (rejection.reason) {
    case "idle":
      return `session for "${rejection.username}" refused: ended after inactivity`;
    case "expired":
      return `session for "${rejection.username}" refused: past its 12-hour limit`;
    case "replaced":
      return `session for "${rejection.username}" refused: ended by a later sign-in`;
    case "unknown":
      return "unrecognized session token refused (signed out, revoked, or never issued)";
  }
  return "session refused";
}

async function write(groupId: string, target: string, subjectId?: string): Promise<void> {
  try {
    await recordAdminAction(groupId, {
      actor: UNAUTHENTICATED_ACTOR,
      action: ADMIN_ACTIONS.authSessionRejected,
      target,
      ...(subjectId ? { subjectId } : {}),
      outcome: "deny",
    });
  } catch {
    // Best-effort; see the header.
  }
}

async function flushSuppressed(): Promise<void> {
  if (!window || window.suppressed === 0) {
    return;
  }
  const count = window.suppressed;
  window.suppressed = 0;
  await write(
    INSTALLATION_LEDGER_GROUP,
    `${count} further refused session token(s) not individually recorded (cap ${MAX_SESSION_REJECTION_ENTRIES_PER_WINDOW} per ${SESSION_REJECTION_WINDOW_MS / 60000} minutes)`,
  );
}

/**
 * Records one refused session, unless this token was already recorded in the window or the
 * window's budget is spent. `token` is fingerprinted before it is remembered; the token itself is
 * never stored or written.
 */
export async function auditRejectedSession(
  token: string,
  rejection: SessionRejection,
  nowMs = Date.now(),
): Promise<void> {
  if (!window || nowMs - window.startedAtMs > SESSION_REJECTION_WINDOW_MS) {
    await flushSuppressed();
    window = { startedAtMs: nowMs, seen: new Set(), recorded: 0, suppressed: 0 };
  }
  const fingerprint = createHash("sha256").update(`session-audit:${token}`).digest("hex");
  if (window.seen.has(fingerprint)) {
    return;
  }
  window.seen.add(fingerprint);
  if (window.recorded >= MAX_SESSION_REJECTION_ENTRIES_PER_WINDOW) {
    window.suppressed += 1;
    return;
  }
  window.recorded += 1;
  // A refusal that names an account belongs in that account's organisation's trail, where its
  // Root reads who signed in; an unknown token names nobody, so the installation trail takes it.
  const groupId =
    rejection.reason !== "unknown" && rejection.groupId
      ? rejection.groupId
      : INSTALLATION_LEDGER_GROUP;
  await write(
    groupId,
    describe(rejection),
    rejection.reason !== "unknown" ? rejection.userId : undefined,
  );
}

/** Test-only reset so suites do not leak the window into each other. */
export function resetSessionAuditForTests(): void {
  window = undefined;
}
