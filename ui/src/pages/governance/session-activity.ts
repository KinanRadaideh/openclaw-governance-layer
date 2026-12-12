// Telling the Gateway the person is still here (OWASP Secure Coding Practices SM-7; 2026-12-09).
//
// A governance session now ends after `SESSION_IDLE` minutes without activity. The page reads
// the server every few seconds on its own (approvals, refresh), and those reads must not count,
// or an unattended tab would never time out. So activity is what the person does: a click, a key,
// a touch anywhere on the page sends one ping, at most once a minute. Changes the person makes
// count on the server by themselves.

/** At most one ping per this many milliseconds. */
export const ACTIVITY_PING_INTERVAL_MS = 60_000;

const EVENTS = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

/**
 * Starts listening for the person's activity on `target` and pings through `ping`. Returns the
 * function that stops it. A failed ping is ignored: the next activity tries again, and a session
 * that has really ended shows itself on the page's next request.
 */
export function startSessionActivity(
  ping: () => Promise<unknown>,
  target: Pick<EventTarget, "addEventListener" | "removeEventListener"> = document,
  now: () => number = Date.now,
): () => void {
  let lastPingAt = Number.NEGATIVE_INFINITY;
  const onActivity = () => {
    const at = now();
    if (at - lastPingAt < ACTIVITY_PING_INTERVAL_MS) {
      return;
    }
    lastPingAt = at;
    // A ping that throws before it returns a promise is a failed ping too: an event listener
    // that throws reaches the window as an uncaught error (seen 2026-12-10 when a page left in
    // the document by one test had no Gateway context during a later test's clicks).
    try {
      void ping().catch(() => undefined);
    } catch {
      // Ignored like a rejected ping.
    }
  };
  for (const name of EVENTS) {
    target.addEventListener(name, onActivity, { passive: true, capture: true });
  }
  return () => {
    for (const name of EVENTS) {
      target.removeEventListener(name, onActivity, { capture: true });
    }
  };
}
