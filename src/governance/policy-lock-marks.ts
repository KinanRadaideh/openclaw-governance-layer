// Locks the kill switch has marked in this Gateway and not yet saved (T47 finding K, 2026-12-08).
// Kept apart from `policy-store.ts`, which reads them into every policy it loads.
import { normalizeAgentId } from "../routing/session-key.js";
import type { PolicyDocument } from "./policy-types.js";

/**
 * Agents the kill switch has locked in this process and not yet saved to the policy file
 * (T47 finding K, 2026-12-08), by group.
 *
 * On the VPS a Lock down near the end of a long reply spent 4.4 s and 8.7 s saving the lock
 * before the stop signal, each wait in the file write queued behind the Gateway's other work.
 * The kill switch now marks the agent here, synchronously, then signals the stop, then saves.
 * Every reader of the policy goes through `readPolicy`, which adds these marks, so from the
 * mark on the agent is refused exactly as a saved lock refuses it: no window opens between
 * the stop and the save. A mark is cleared once the save lands (the file then holds the
 * lock) or when the agent is released.
 */
const markedLocks = new Map<string, Set<string>>();

/** Locks an agent in this process at once; `lockAgent` then saves it. */
export function markAgentLocked(groupId: string, rawAgentId: string): void {
  const agentId = normalizeAgentId(rawAgentId);
  const marks = markedLocks.get(groupId) ?? new Set<string>();
  marks.add(agentId);
  markedLocks.set(groupId, marks);
}

export function clearLockMark(groupId: string, agentId: string): void {
  const marks = markedLocks.get(groupId);
  marks?.delete(agentId);
  if (marks?.size === 0) {
    markedLocks.delete(groupId);
  }
}

export function withMarkedLocks(groupId: string, doc: PolicyDocument): PolicyDocument {
  const marks = markedLocks.get(groupId);
  if (marks) {
    for (const agentId of marks) {
      if (!doc.lockedAgents.includes(agentId)) {
        doc.lockedAgents.push(agentId);
      }
    }
  }
  return doc;
}

/** Test-only: forget every unsaved lock mark. */
export function resetLockMarksForTests(): void {
  markedLocks.clear();
}
