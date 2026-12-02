// Durable rolling transcript for the machine-wide OpenClaw conversation.
import { randomUUID } from "node:crypto";
import { createSqliteAuditRecordStore } from "../infra/sqlite-audit-record-store.js";

type SystemAgentTranscriptEntry = {
  role: "user" | "assistant" | "reset";
  text: string;
  at: number;
};

type SystemAgentTranscriptTurn = Omit<SystemAgentTranscriptEntry, "role"> & {
  role: "user" | "assistant";
};

const SYSTEM_AGENT_TRANSCRIPT_SCOPE = "system-agent-transcript";
const SYSTEM_AGENT_TRANSCRIPT_MAX_ENTRIES = 1_000;

function openTranscriptStore(env?: NodeJS.ProcessEnv) {
  return createSqliteAuditRecordStore<SystemAgentTranscriptEntry>({
    scope: SYSTEM_AGENT_TRANSCRIPT_SCOPE,
    maxEntries: SYSTEM_AGENT_TRANSCRIPT_MAX_ENTRIES,
    ...(env ? { env } : {}),
  });
}

/** Append one already-sanitized engine history turn to the rolling logbook. */
export function appendTranscriptTurn(
  turn: SystemAgentTranscriptEntry,
  opts: { env?: NodeJS.ProcessEnv } = {},
): void {
  openTranscriptStore(opts.env).register(`${turn.at}:${randomUUID()}`, turn, turn.at);
}

/** Mark a durable context boundary without deleting earlier logbook rows. */
export function appendTranscriptReset(opts: { env?: NodeJS.ProcessEnv } = {}): void {
  appendTranscriptTurn({ role: "reset", text: "", at: Date.now() }, opts);
}

/**
 * The turns to show as Ask OpenClaw's history: everything except the greetings that open each
 * conversation. Every saved exchange starts with the person's own turn (`completeTurn`), and the
 * turns of one save share their `at`; only a greeting is saved with no person's turn before it
 * in its save. Without this, a greeting piled up on every page load and every Governance sign-in
 * (T47, Mohammad, 2026-12-02). The turns stay stored and still seed the model's context.
 */
export function withoutGreetingTurns(
  turns: readonly SystemAgentTranscriptTurn[],
): SystemAgentTranscriptTurn[] {
  return turns.filter((turn, index) => {
    if (turn.role !== "assistant") {
      return true;
    }
    for (let earlier = index - 1; earlier >= 0 && turns[earlier]?.at === turn.at; earlier -= 1) {
      if (turns[earlier]?.role === "user") {
        return true;
      }
    }
    return false;
  });
}

/**
 * Read the newest window in conversational (oldest-first) order. Markers are
 * never exposed; seeding may additionally start after the newest marker.
 */
export function readTranscriptTail(
  limit: number,
  opts: { afterLastReset?: boolean; env?: NodeJS.ProcessEnv } = {},
): SystemAgentTranscriptTurn[] {
  const entries = openTranscriptStore(opts.env)
    .latest({ limit })
    .toReversed()
    .map((entry) => entry.value);
  const resetIndex = opts.afterLastReset
    ? entries.findLastIndex((turn) => turn.role === "reset")
    : -1;
  const window = opts.afterLastReset ? entries.slice(resetIndex + 1) : entries;
  return window.filter((turn): turn is SystemAgentTranscriptTurn => turn.role !== "reset");
}
