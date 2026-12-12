// OWASP SCP AM-31 and AC-18 (2026-12-09): failed sign-ins watched by source.
import { afterEach, describe, expect, it } from "vitest";
import {
  DELAY_STEP_MS,
  FREE_FAILURES,
  MAX_DELAY_MS,
  MAX_TRACKED_SOURCES,
  noteSignInFailure,
  resetLoginSourceGuardForTests,
  signInDelayMs,
  SOURCE_WINDOW_MS,
  SPRAY_DISTINCT_ACCOUNTS,
} from "./login-source-guard.js";

afterEach(() => resetLoginSourceGuardForTests());

describe("signInDelayMs", () => {
  it("costs nothing for the first failures, then grows to a ceiling", () => {
    const now = 1_000_000;
    for (let i = 0; i < FREE_FAILURES; i++) {
      noteSignInFailure("10.0.0.1", "alice", now);
    }
    expect(signInDelayMs("10.0.0.1", now)).toBe(0);
    noteSignInFailure("10.0.0.1", "alice", now);
    expect(signInDelayMs("10.0.0.1", now)).toBe(DELAY_STEP_MS);
    for (let i = 0; i < 100; i++) {
      noteSignInFailure("10.0.0.1", "alice", now);
    }
    expect(signInDelayMs("10.0.0.1", now)).toBe(MAX_DELAY_MS);
  });

  it("is per source, ends with the window, and never applies without a source", () => {
    const now = 1_000_000;
    for (let i = 0; i < FREE_FAILURES + 3; i++) {
      noteSignInFailure("10.0.0.1", "alice", now);
    }
    expect(signInDelayMs("10.0.0.2", now)).toBe(0);
    expect(signInDelayMs("10.0.0.1", now + SOURCE_WINDOW_MS + 1)).toBe(0);
    expect(signInDelayMs(undefined, now)).toBe(0);
    expect(noteSignInFailure(undefined, "alice", now)).toEqual({});
  });
});

describe("spray detection", () => {
  it("reports once when one source has tried enough different accounts", () => {
    const now = 1_000_000;
    const reports = [];
    for (let i = 0; i < SPRAY_DISTINCT_ACCOUNTS + 3; i++) {
      const { spray } = noteSignInFailure("10.0.0.9", `user${i}`, now);
      if (spray) {
        reports.push(spray);
      }
    }
    expect(reports).toEqual([
      { distinctAccounts: SPRAY_DISTINCT_ACCOUNTS, failures: SPRAY_DISTINCT_ACCOUNTS },
    ]);
  });

  it("does not report many failures against one account (that is the account lockout's case)", () => {
    const now = 1_000_000;
    for (let i = 0; i < 30; i++) {
      expect(noteSignInFailure("10.0.0.9", "alice", now).spray).toBeUndefined();
    }
  });

  it("stays bounded under a flood of sources", () => {
    for (let i = 0; i < MAX_TRACKED_SOURCES + 50; i++) {
      noteSignInFailure(`10.1.${Math.floor(i / 256)}.${i % 256}`, "x", 1_000_000);
    }
    // The newest source is still tracked.
    expect(noteSignInFailure("10.9.9.9", "y", 1_000_000)).toEqual({});
  });
});
