// OWASP SCP AM-19 (2026-12-09): a lockout survives a Gateway restart.
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkLoginAllowed,
  loginThrottleKey,
  recordLoginFailure,
  recordLoginSuccess,
  resetLoginThrottle,
  simulateThrottleRestartForTests,
} from "./login-throttle.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-throttle-persist-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  resetLoginThrottle();
});

afterEach(async () => {
  resetLoginThrottle();
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  await rm(dir, { recursive: true, force: true });
});

const key = loginThrottleKey("Alice");

describe("the sign-in throttle across a restart", () => {
  it("keeps a lockout", () => {
    for (let i = 0; i < 5; i++) {
      recordLoginFailure(key);
    }
    expect(checkLoginAllowed(key).allowed).toBe(false);
    simulateThrottleRestartForTests();
    expect(checkLoginAllowed(key).allowed).toBe(false);
  });

  it("keeps a count below the lockout, so the restart does not hand out fresh guesses", () => {
    for (let i = 0; i < 4; i++) {
      recordLoginFailure(key);
    }
    simulateThrottleRestartForTests();
    expect(recordLoginFailure(key)).toEqual({ failures: 5, lockedOut: true });
  });

  it("forgets a cleared account after a restart too", () => {
    recordLoginFailure(key);
    recordLoginSuccess(key);
    simulateThrottleRestartForTests();
    expect(recordLoginFailure(key).failures).toBe(1);
  });

  it("stores names, counts and times only, in a private file", async () => {
    recordLoginFailure(key);
    const path = join(dir, "login-throttle.json");
    const stored = JSON.parse(await readFile(path, "utf8"));
    expect(Object.keys(stored.attempts)).toEqual(["alice"]);
    expect(Object.keys(stored.attempts.alice).toSorted()).toEqual(["failures", "firstFailureAtMs"]);
    if (process.platform !== "win32") {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
  });

  it("starts empty from a damaged file", async () => {
    await writeFile(join(dir, "login-throttle.json"), "{not json");
    simulateThrottleRestartForTests();
    expect(checkLoginAllowed(key).allowed).toBe(true);
  });
});
