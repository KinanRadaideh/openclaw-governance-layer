// Signing in to or out of Governance changes the browser's governance cookie, and the
// Gateway reads that cookie only when the Chat page's WebSocket opens (2026-12-01). Without
// a new socket, the Chat page and Ask OpenClaw kept the old answer until the page was
// reloaded (T47 6k.3, 2026-12-02). This signal tells the app to reopen its connection: in this
// tab directly, and in this browser's other tabs of the same origin through a BroadcastChannel.

const CHANNEL_NAME = "openclaw-governance-session";

type Listener = () => void;

const listeners = new Set<Listener>();
let channel: BroadcastChannel | null | undefined;
let generation = 0;

function notify(): void {
  generation += 1;
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch (error) {
      console.error("[governance] session-change listener error:", error);
    }
  }
}

function sharedChannel(): BroadcastChannel | null {
  if (channel === undefined) {
    channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(CHANNEL_NAME) : null;
    // A channel never hears its own posts, so this fires only for the other tabs.
    channel?.addEventListener("message", () => notify());
  }
  return channel;
}

/**
 * Counts this browser's Governance sign-ins and sign-outs seen by this page (here or in
 * another tab). Ask OpenClaw treats a new count as a different person, so the conversation of
 * the account before is not left on screen for the next (T47 6k.34, 2026-12-02).
 */
export function governanceSessionGeneration(): number {
  sharedChannel();
  return generation;
}

/** Called once a sign-in, first-Root registration or sign-out has succeeded. */
export function announceGovernanceSessionChanged(): void {
  notify();
  try {
    sharedChannel()?.postMessage("changed");
  } catch {
    // Another tab only misses the change; it still sees it on its next reload.
  }
}

/** Runs `listener` whenever this browser signs in to or out of Governance. */
export function onGovernanceSessionChanged(listener: Listener): () => void {
  sharedChannel();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Passes a successful sign-in's or sign-out's result through, announcing the change. */
export function announced<T>(result: T): T {
  announceGovernanceSessionChanged();
  return result;
}
