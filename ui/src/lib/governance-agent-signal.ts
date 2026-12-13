// The Gateway refused an agent because this governance account may not talk to it (T47-OWASP
// findings AE and AH, VPS retest of 2026-12-13).
//
// The page's agent list is read again only at a sign-in or sign-out, a reload, or a Gateway
// config change. Root changing an account's agents is none of those, and an address such as
// `/chat/test1` can name an agent the account no longer has. Either way the Gateway refuses the
// agent ("… cannot talk to agent …") while the page still offers it. The refusal carries
// `details.reason` set to `GOVERNANCE_AGENT_NOT_ASSIGNED`; the browser client calls
// `noteGatewayRequestError` on every failed request, and the app shell re-reads the agent list
// when one arrives, which moves the picker and the open chat to an agent the account may use.

/** `details.reason` of the Gateway's refusal of an agent the account may not talk to. */
export const GOVERNANCE_AGENT_NOT_ASSIGNED = "governance-agent-not-assigned";

type Listener = () => void;

const listeners = new Set<Listener>();

/** Whether a failed request is the Gateway refusing an agent the account may not talk to. */
export function isGovernanceAgentRefusal(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const details = (error as { details?: unknown }).details;
  return (
    Boolean(details) &&
    typeof details === "object" &&
    (details as { reason?: unknown }).reason === GOVERNANCE_AGENT_NOT_ASSIGNED
  );
}

/** Tells the listeners when `error` is such a refusal; any other error is ignored. */
export function noteGatewayRequestError(error: unknown): void {
  if (!isGovernanceAgentRefusal(error)) {
    return;
  }
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch (listenerError) {
      console.error("[governance] agent-refusal listener error:", listenerError);
    }
  }
}

/** Calls `listener` on each such refusal; returns the function that stops it. */
export function onGovernanceAgentRefused(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
