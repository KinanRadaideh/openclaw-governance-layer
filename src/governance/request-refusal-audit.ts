// Recording governance requests the server refused (OWASP Secure Coding Practices EL-15 "log all
// input validation failures" and EL-17 "log all access control failures"; added 2026-12-09).
//
// Agent actions were already recorded on refusal, every one. Requests made by people were not:
// an Administrator asking for Root's account list got a 403, a malformed rule got a 400, a Chat
// page request for somebody else's conversation got a refusal, and none of it reached the ledger.
// A probe of the authorization boundary, which is exactly what a 403 records, was invisible.
//
// Bounded the way every gate-side record is (`auth-audit.ts`): the same refusal for the same
// account on the same route is written once per window, the window has a cap, and the overflow
// is written as one count. A page retrying a refused request, or a script looping on one, adds
// nothing after the first entry. Best-effort: a refusal is answered whether or not it is logged.
import { createHash } from "node:crypto";
import { ADMIN_ACTIONS, recordAdminAction, UNAUTHENTICATED_ACTOR } from "./admin-audit.js";
import { INSTALLATION_LEDGER_GROUP } from "./paths.js";
import type { GovernanceRole } from "./roles.js";

export const REFUSAL_WINDOW_MS = 15 * 60 * 1000;
export const MAX_REFUSAL_ENTRIES_PER_WINDOW = 200;
const MAX_DETAIL = 300;

export type RequestRefusal = {
  /** `validation` for a malformed request (400, 413, 415), `access` for a refused one (403). */
  kind: "validation" | "access";
  /** What was asked: `POST users/password`, or a Chat method such as `chat.history`. */
  request: string;
  status?: number;
  /** The refusal's own words, when the caller has them. */
  detail?: string;
  actor?: { name: string; role: GovernanceRole; groupId?: string; userId?: string };
};

type Window = { startedAtMs: number; seen: Set<string>; recorded: number; suppressed: number };
let window: Window | undefined;

async function write(
  groupId: string,
  input: Parameters<typeof recordAdminAction>[1],
): Promise<void> {
  try {
    await recordAdminAction(groupId, input);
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
  await write(INSTALLATION_LEDGER_GROUP, {
    actor: UNAUTHENTICATED_ACTOR,
    action: ADMIN_ACTIONS.requestRefused,
    target: `${count} further refused request(s) not individually recorded (cap ${MAX_REFUSAL_ENTRIES_PER_WINDOW} per ${REFUSAL_WINDOW_MS / 60000} minutes)`,
    outcome: "deny",
  });
}

export async function auditRefusedRequest(
  refusal: RequestRefusal,
  nowMs = Date.now(),
): Promise<void> {
  if (!window || nowMs - window.startedAtMs > REFUSAL_WINDOW_MS) {
    await flushSuppressed();
    window = { startedAtMs: nowMs, seen: new Set(), recorded: 0, suppressed: 0 };
  }
  const detail = (refusal.detail ?? "").replaceAll(/\s+/g, " ").trim().slice(0, MAX_DETAIL);
  const key = createHash("sha256")
    .update(
      JSON.stringify([refusal.kind, refusal.request, refusal.status, detail, refusal.actor?.name]),
    )
    .digest("hex");
  if (window.seen.has(key)) {
    return;
  }
  window.seen.add(key);
  if (window.recorded >= MAX_REFUSAL_ENTRIES_PER_WINDOW) {
    window.suppressed += 1;
    return;
  }
  window.recorded += 1;
  const what = refusal.kind === "access" ? "refused, not permitted" : "refused, invalid request";
  await write(refusal.actor?.groupId ?? INSTALLATION_LEDGER_GROUP, {
    actor: refusal.actor
      ? { name: refusal.actor.name, role: refusal.actor.role }
      : UNAUTHENTICATED_ACTOR,
    action:
      refusal.kind === "access" ? ADMIN_ACTIONS.requestForbidden : ADMIN_ACTIONS.requestInvalid,
    target: `${refusal.request} ${what}${refusal.status ? ` (${refusal.status})` : ""}${
      detail ? `: ${detail}` : ""
    }`,
    ...(refusal.actor?.userId ? { subjectId: refusal.actor.userId } : {}),
    outcome: "deny",
  });
}

/** Test-only reset. */
export function resetRefusalAuditForTests(): void {
  window = undefined;
}
