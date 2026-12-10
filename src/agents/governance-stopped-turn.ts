// Closing the transcript turn of a dashboard task that was stopped (QA of 2026-10-07).
//
// Upstream merges a transcript's trailing user turn into the next prompt
// (`mergeOrphanedTrailingUserPrompt`: a message queued while the agent was busy must
// not be lost). Its own `chat.abort` closes an aborted turn with the partial reply
// (`persistAbortedPartials`), but only when some reply had streamed. A governance task
// cancelled, timed out or locked down before any reply therefore left the user's
// request as the leaf, and the user's next, unrelated message carried it back to the
// model: an Administrator's cancel undone by the next "hello". The turn is closed here
// the way `chat.abort` closes one, marked aborted, with whatever reply there was.
import { findTranscriptEvent } from "../config/sessions/session-accessor.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { appendAssistantTranscriptMessage } from "../gateway/server-methods/chat-transcript-persistence.js";
import { loadSessionEntry } from "../gateway/session-utils.js";
import { logWarn } from "../logger.js";

/** What the model reads back when nothing had streamed before the stop. */
const STOPPED_TURN_TEXT = "(This request was stopped before it finished.)";
/**
 * How long the close waits for the runner's own save of a cut-off reply. The runner writes the
 * turn when its run winds down, after the Chat turn has already settled: on the VPS the close
 * read the transcript first, found no cut reply, and saved its copy one row after the runner's
 * (T47 R4 on `8a94c6b`, 2026-12-09). Live, the runner's save came within the same second.
 */
const CUT_REPLY_WAIT_MS = 5000;
const CUT_REPLY_POLL_MS = 100;

export type StoppedTurn = {
  agentId: string;
  sessionKey: string;
  runId: string;
  /** The reply streamed before the stop; empty when nothing had. */
  replySoFar: string;
};

type SessionLocation = { cfg: OpenClawConfig; storePath: string | undefined; sessionId: string };

/** The transcript seams, injectable so the decision can be tested without a store. */
export type StoppedTurnDeps = {
  loadSession: (sessionKey: string, agentId: string) => SessionLocation | undefined;
  newestMessageRole: (turn: StoppedTurn, session: SessionLocation) => Promise<string | undefined>;
  /** Whether the runner already saved the cut-off reply (the newest message, aborted). */
  cutReplySaved?: (turn: StoppedTurn, session: SessionLocation) => Promise<boolean>;
  appendAssistant: typeof appendAssistantTranscriptMessage;
  /** Waits between looks for the runner's save; injectable so tests need not wait. */
  sleep?: (ms: number) => Promise<void>;
};

const sleepFor = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

function messageRole(event: unknown): string | undefined {
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    return undefined;
  }
  const message = (event as { message?: unknown }).message;
  const role =
    message && typeof message === "object" ? (message as { role?: unknown }).role : undefined;
  return typeof role === "string" ? role : undefined;
}

/**
 * The role of a transcript message the model reads back, or undefined for one it never
 * sees. A run cut off mid-reply is saved with `stopReason: "aborted"` (or "error"), and
 * the replay drops such a turn together with its tool results
 * (`transformTransportMessages`), so it does not close the request: after a lock-down
 * cut a story at 2389 characters, "run hostname" ran the command and then wrote a new
 * story (T47 retest of finding B, 2026-12-08).
 */
export function replayedMessageRole(event: unknown): string | undefined {
  const role = messageRole(event);
  return role === "toolResult" || isCutReply(event) ? undefined : role;
}

const realDeps: StoppedTurnDeps = {
  loadSession: (sessionKey, agentId) => {
    const { cfg, storePath, entry } = loadSessionEntry(sessionKey, { agentId });
    return entry?.sessionId ? { cfg, storePath, sessionId: entry.sessionId } : undefined;
  },
  // The newest message the model reads back: metadata rows (model or thinking-level
  // changes, labels) are skipped, as upstream's orphan search skips them, and so are a
  // cut-off reply and its tool results, which the replay drops (`replayedMessageRole`).
  // Behind those, a tool result answers an earlier, finished assistant turn, which is
  // then the newest and leaves the turn alone.
  newestMessageRole: async (turn, session) => {
    const found = await findTranscriptEvent(
      {
        sessionKey: turn.sessionKey,
        sessionId: session.sessionId,
        agentId: turn.agentId,
        ...(session.storePath ? { storePath: session.storePath } : {}),
      },
      (event) => replayedMessageRole(event) !== undefined,
    );
    return found ? replayedMessageRole(found.event) : undefined;
  },
  cutReplySaved: async (turn, session) => {
    const found = await findTranscriptEvent(
      {
        sessionKey: turn.sessionKey,
        sessionId: session.sessionId,
        agentId: turn.agentId,
        ...(session.storePath ? { storePath: session.storePath } : {}),
      },
      (event) => messageRole(event) !== undefined,
    );
    return found !== undefined && isCutReply(found.event);
  },
  appendAssistant: appendAssistantTranscriptMessage,
};

/** An assistant message saved with stopReason "aborted" or "error": a reply cut off. */
function isCutReply(event: unknown): boolean {
  if (messageRole(event) !== "assistant") {
    return false;
  }
  const stopReason = (event as { message: { stopReason?: unknown } }).message.stopReason;
  return stopReason === "aborted" || stopReason === "error";
}

/**
 * Whether the runner saved the cut-off reply, waiting up to `CUT_REPLY_WAIT_MS` for its save
 * while the stopped request is still the newest message.
 */
async function cutReplyArrives(
  turn: StoppedTurn,
  session: SessionLocation,
  deps: StoppedTurnDeps,
): Promise<boolean> {
  const cutReplySaved = deps.cutReplySaved;
  if (!cutReplySaved) {
    return false;
  }
  const sleep = deps.sleep ?? sleepFor;
  for (let waited = 0; ; waited += CUT_REPLY_POLL_MS) {
    if (await cutReplySaved(turn, session)) {
      return true;
    }
    if (waited >= CUT_REPLY_WAIT_MS || (await deps.newestMessageRole(turn, session)) !== "user") {
      return false;
    }
    await sleep(CUT_REPLY_POLL_MS);
  }
}

/**
 * Closes the stopped task's user turn, when nothing else did. Returns whether a turn
 * was written. Never throws: the task is already stopped, and the dashboard still
 * has to be told so.
 */
export async function closeStoppedGovernanceTurn(
  turn: StoppedTurn,
  deps: StoppedTurnDeps = realDeps,
): Promise<boolean> {
  try {
    const session = deps.loadSession(turn.sessionKey, turn.agentId);
    if (!session || (await deps.newestMessageRole(turn, session)) !== "user") {
      return false;
    }
    // The words the model reads back as the close. When the runner saved the cut-off reply,
    // that reply stays on the page and the close only says the request was stopped: a copy of
    // a story broken off mid-sentence read to the model as a reply it still owed, and "what is
    // 4+4?" was answered "8" and then a new story (T47 R4 after `b2d78af`, 2026-12-08); the
    // copy also showed the cut text twice on the Chat page. Something streamed, so the runner
    // will save it: its save is waited for, not looked for once (T47 R4 on `8a94c6b`).
    const cutSaved = turn.replySoFar.trim() ? await cutReplyArrives(turn, session, deps) : false;
    // A reply the runner finished while the close waited closes the turn itself.
    if (!cutSaved && (await deps.newestMessageRole(turn, session)) !== "user") {
      return false;
    }
    const message = turn.replySoFar.trim() && !cutSaved ? turn.replySoFar : STOPPED_TURN_TEXT;
    const appended = await deps.appendAssistant({
      sessionKey: turn.sessionKey,
      sessionId: session.sessionId,
      storePath: session.storePath,
      agentId: turn.agentId,
      message,
      idempotencyKey: `${turn.runId}:assistant`,
      cfg: session.cfg,
      abortMeta: { aborted: true, origin: "rpc", runId: turn.runId },
    });
    if (!appended.ok) {
      logWarn(`governance: could not close the stopped turn of ${turn.runId}: ${appended.error}`);
    }
    return appended.ok;
  } catch (err) {
    logWarn(
      `governance: could not close the stopped turn of ${turn.runId}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return false;
  }
}
