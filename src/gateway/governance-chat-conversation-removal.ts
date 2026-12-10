// What account deletion does on OpenClaw's Chat page (T47 6m.6 and 6m.8, 2026-12-09/10; the reason
// for deleting the conversations is in `account-chat-conversations.ts`).
//
// **First, the account's running answers stop** (6m.8): ROOT deleted `deltest3` 12 s into a story,
// and the story ran on for 22 s and streamed in full to the deleted account's open page. They are
// stopped the way the kill switch stops an agent's runs (`governance-agent-termination.ts`), with
// the Gateway's own `abortChatRunById`, and waited out before the conversations go.
//
// **Then OpenClaw's own `sessions.delete`** for each conversation, as
// `governance-host-agent-deletion.ts` runs `agents.delete`: it takes the session's lifecycle lock,
// archives the transcript and tells open pages the list changed. Called with no client, it would
// refuse to stop a run another connection owns ("unauthorized"), which is the other reason the
// runs are stopped first. Called in-process after governance has deleted the account.
import { listAgentIds } from "../agents/agent-scope.js";
import { resolveStorePath } from "../config/sessions/paths.js";
import { listSessionEntriesReadOnly } from "../config/sessions/session-accessor.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import {
  registerChatConversationRemover,
  type ChatConversationRemoval,
} from "../governance/account-chat-conversations.js";
import { abortChatRunById, type ChatAbortOps } from "./chat-abort.js";
import { chatConversationSegment, ownsSessionKey } from "./governance-chat-gate.js";
import type { GatewayRequestContext, GatewayRequestHandler } from "./server-methods/types.js";

type ChatConversation = { agentId: string; sessionKey: string };

/** The session keys one agent's store holds. */
export type AgentSessionKeys = (agentId: string, cfg: OpenClawConfig) => string[];

const ACCOUNT_DELETED_STOP_REASON = "governance-account-deleted";
const ACCOUNT_DELETED_NOTICE = "⚠️ This account was deleted, so its answer was stopped.";
/** How long the stopped runs are given to leave the Gateway's run registry. */
const RUN_END_WAIT_MS = 5000;
const RUN_END_POLL_MS = 50;

const storedSessionKeys: AgentSessionKeys = (agentId, cfg) =>
  listSessionEntriesReadOnly({
    agentId,
    storePath: resolveStorePath(cfg.session?.store, { agentId }),
  }).map(({ sessionKey }) => sessionKey);

const sleepFor = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/** Every Chat page conversation held under `username`, on every configured agent. */
export function accountChatConversations(
  username: string,
  cfg: OpenClawConfig,
  sessionKeys: AgentSessionKeys = storedSessionKeys,
): ChatConversation[] {
  const segment = chatConversationSegment(username);
  return listAgentIds(cfg).flatMap((agentId) =>
    sessionKeys(agentId, cfg)
      .filter((sessionKey) => ownsSessionKey(sessionKey, segment))
      .map((sessionKey) => ({ agentId, sessionKey })),
  );
}

/** Stops every run in one of `username`'s Chat conversations; returns the runs signalled. */
export function stopAccountChatRuns(username: string, ops: ChatAbortOps): string[] {
  const segment = chatConversationSegment(username);
  const stopped: string[] = [];
  for (const [runId, entry] of ops.chatAbortControllers.entries()) {
    if (!ownsSessionKey(entry.sessionKey, segment)) {
      continue;
    }
    const { aborted } = abortChatRunById(ops, {
      runId,
      sessionKey: entry.sessionKey,
      stopReason: ACCOUNT_DELETED_STOP_REASON,
      notice: ACCOUNT_DELETED_NOTICE,
    });
    if (aborted) {
      stopped.push(runId);
    }
  }
  return stopped;
}

async function waitForRunsToEnd(
  ops: ChatAbortOps,
  runIds: readonly string[],
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  for (let waited = 0; waited < RUN_END_WAIT_MS; waited += RUN_END_POLL_MS) {
    if (!runIds.some((runId) => ops.chatAbortControllers.has(runId))) {
      return;
    }
    await sleep(RUN_END_POLL_MS);
  }
}

export type AccountChatRemovalOptions = {
  sessionKeys?: AgentSessionKeys;
  /** The Gateway's run registry and abort seams; none when no run can be in flight. */
  ops?: ChatAbortOps;
  sleep?: (ms: number) => Promise<void>;
};

/**
 * Stops the account's running answers, then runs `sessions.delete`, transcript included, for each
 * of its conversations.
 */
export async function removeAccountChatConversations(
  username: string,
  context: GatewayRequestContext,
  handler: GatewayRequestHandler,
  options: AccountChatRemovalOptions = {},
): Promise<ChatConversationRemoval> {
  if (options.ops) {
    const stopped = stopAccountChatRuns(username, options.ops);
    if (stopped.length > 0) {
      await waitForRunsToEnd(options.ops, stopped, options.sleep ?? sleepFor);
    }
  }
  const conversations = accountChatConversations(
    username,
    context.getRuntimeConfig(),
    options.sessionKeys,
  );
  let removed = 0;
  const failed: string[] = [];
  for (const { agentId, sessionKey } of conversations) {
    const params = { key: sessionKey, agentId, deleteTranscript: true };
    let outcome: { ok: boolean; message?: string } | undefined;
    try {
      await handler({
        req: {
          type: "req",
          id: `governance-account-chat-delete-${Date.now()}`,
          method: "sessions.delete",
          params,
        } as never,
        params,
        client: null,
        isWebchatConnect: () => false,
        context,
        respond: (ok, _payload, error) => {
          outcome ??= { ok, ...(error?.message ? { message: error.message } : {}) };
        },
      });
    } catch (err) {
      outcome = { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
    if (outcome?.ok) {
      removed += 1;
    } else {
      failed.push(`${sessionKey}: ${outcome?.message ?? "OpenClaw's delete returned no result"}`);
    }
  }
  return { removed, failed };
}

/** Registers the remover; the context is read per call so it is never a startup snapshot. */
export function installGovernanceChatConversationRemover(
  resolveContext: () => GatewayRequestContext | undefined,
): void {
  registerChatConversationRemover(async (username) => {
    const context = resolveContext();
    if (!context) {
      return { removed: 0, failed: ["the Gateway is not ready to delete conversations yet"] };
    }
    const [{ sessionDeleteHandlers }, { createChatAbortOps }] = await Promise.all([
      import("./server-methods/sessions-delete.js"),
      import("./server-methods/chat-abort-runtime.js"),
    ]);
    const handler = sessionDeleteHandlers["sessions.delete"];
    if (!handler) {
      return { removed: 0, failed: ["OpenClaw's sessions.delete is not available"] };
    }
    return removeAccountChatConversations(username, context, handler, {
      ops: createChatAbortOps(context),
    });
  });
}
