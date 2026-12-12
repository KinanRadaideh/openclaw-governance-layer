// OWASP SCP SM-7 (2026-12-09): the page pings on the person's activity, at most once a minute,
// and not at all on its own.
import { describe, expect, it, vi } from "vitest";
import { ACTIVITY_PING_INTERVAL_MS, startSessionActivity } from "./session-activity.ts";

describe("startSessionActivity", () => {
  it("pings on activity, at most once per interval, and stops when asked", () => {
    const target = new EventTarget();
    let clock = 1_000_000;
    const ping = vi.fn(() => Promise.resolve());
    const stop = startSessionActivity(ping, target, () => clock);
    expect(ping).not.toHaveBeenCalled();
    target.dispatchEvent(new Event("pointerdown"));
    target.dispatchEvent(new Event("keydown"));
    expect(ping).toHaveBeenCalledTimes(1);
    clock += ACTIVITY_PING_INTERVAL_MS;
    target.dispatchEvent(new Event("keydown"));
    expect(ping).toHaveBeenCalledTimes(2);
    stop();
    clock += ACTIVITY_PING_INTERVAL_MS;
    target.dispatchEvent(new Event("pointerdown"));
    expect(ping).toHaveBeenCalledTimes(2);
  });

  it("swallows a failed ping", async () => {
    const target = new EventTarget();
    const ping = vi.fn(() => Promise.reject(new Error("offline")));
    startSessionActivity(ping, target, () => 0);
    target.dispatchEvent(new Event("pointerdown"));
    await Promise.resolve();
    expect(ping).toHaveBeenCalledTimes(1);
  });

  it("swallows a ping that throws before it returns a promise", () => {
    // The listener is called directly, so a throw escaping it fails this test (2026-12-10).
    const listeners: Array<() => void> = [];
    const target = {
      addEventListener: (_name: string, listener: unknown) => {
        listeners.push(listener as () => void);
      },
      removeEventListener: () => undefined,
    };
    const ping = vi.fn((): Promise<unknown> => {
      throw new TypeError("no Gateway context");
    });
    startSessionActivity(ping, target, () => 0);
    expect(() => listeners[0]?.()).not.toThrow();
    expect(ping).toHaveBeenCalledTimes(1);
  });
});
