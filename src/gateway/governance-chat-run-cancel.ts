import { registerChatRunCanceller } from "../governance/chat-run-cancel.js";
// The Gateway's half of Cancel for a Chat-page task (T47 finding X; the rules are in
// `src/governance/chat-run-cancel.ts`). The run is found in, and stopped through, the Gateway's
// own chat run registry, as the kill switch and account deletion stop Chat runs
// (`governance-chat-conversation-removal.ts`).
import { parseAgentSessionKey } from "../sessions/session-key-utils.js";
import { abortChatRunById } from "./chat-abort.js";
import type { GatewayRequestContext } from "./server-methods/types.js";

/** Distinct from the Chat page's own Stop, so the stopped turn's close reads the same. */
const CANCEL_STOP_REASON = "governance-cancel";

/** Registers the canceller; the context is read per call so it is never a startup snapshot. */
export function installGovernanceChatRunCanceller(
  resolveContext: () => GatewayRequestContext | undefined,
): void {
  const ops = async () => {
    const context = resolveContext();
    if (!context) {
      return undefined;
    }
    const { createChatAbortOps } = await import("./server-methods/chat-abort-runtime.js");
    return createChatAbortOps(context);
  };
  registerChatRunCanceller({
    find: async (runId) => {
      const entry = (await ops())?.chatAbortControllers.get(runId);
      const agentId = entry
        ? (entry.agentId ?? parseAgentSessionKey(entry.sessionKey)?.agentId)
        : undefined;
      return entry && agentId ? { agentId, sessionKey: entry.sessionKey } : undefined;
    },
    stop: async (runId, sessionKey, notice) => {
      const current = await ops();
      return current
        ? abortChatRunById(current, { runId, sessionKey, stopReason: CANCEL_STOP_REASON, notice })
            .aborted
        : false;
    },
  });
}
