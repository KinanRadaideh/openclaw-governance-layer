// OWASP SCP batch 1 (2026-12-09), at the session store: idle expiry, activity, ending other
// sessions, and the reasons a session is refused.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sessionsFilePath } from "./paths.js";
import {
  DEFAULT_SESSION_IDLE_MINUTES,
  endOtherSessionsForUser,
  issueSession,
  revokeOtherSessionsForUser,
  sessionIdleMs,
  touchSessionActivity,
  verifySession,
  verifySessionDetailed,
} from "./session-tokens.js";

let dir: string;
const user = { id: "u-1", username: "alice", role: "root" as const, groupId: "g-1" };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-session-idle-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  delete process.env.OPENCLAW_GOVERNANCE_SESSION_IDLE_MINUTES;
  await rm(dir, { recursive: true, force: true });
});

describe("sessionIdleMs", () => {
  it("defaults to 30 minutes and accepts 1 to 720", () => {
    expect(sessionIdleMs()).toBe(DEFAULT_SESSION_IDLE_MINUTES * 60_000);
    process.env.OPENCLAW_GOVERNANCE_SESSION_IDLE_MINUTES = "15";
    expect(sessionIdleMs()).toBe(15 * 60_000);
    for (const bad of ["0", "721", "abc", "-5"]) {
      process.env.OPENCLAW_GOVERNANCE_SESSION_IDLE_MINUTES = bad;
      expect(sessionIdleMs()).toBe(DEFAULT_SESSION_IDLE_MINUTES * 60_000);
    }
  });
});

describe("idle expiry and activity", () => {
  it("a fresh session is live and carries lastActiveAt", async () => {
    const session = await issueSession(user);
    expect(session.lastActiveAt).toBe(session.createdAt);
    expect(await verifySession(session.token)).toBeDefined();
  });

  it("activity is written at most once a minute unless forced", async () => {
    const session = await issueSession(user);
    const now = Date.parse(session.createdAt);
    await touchSessionActivity(session.token, { nowMs: now + 30_000 });
    const file1 = JSON.parse(await readFile(sessionsFilePath(), "utf8"));
    expect(file1.sessions[0].lastActiveAt).toBe(session.createdAt);
    await touchSessionActivity(session.token, { nowMs: now + 30_000, force: true });
    const file2 = JSON.parse(await readFile(sessionsFilePath(), "utf8"));
    expect(file2.sessions[0].lastActiveAt).toBe(new Date(now + 30_000).toISOString());
  });

  it("touching an unknown token does nothing and says so", async () => {
    expect(await touchSessionActivity("nope", { force: true })).toBe(false);
  });
});

describe("verifySessionDetailed", () => {
  it("names the account for an ended session and nobody for an unknown token", async () => {
    const first = await issueSession(user);
    const second = await issueSession(user);
    expect(await endOtherSessionsForUser(user.id, second.token)).toBe(1);
    const ended = await verifySessionDetailed(first.token);
    expect(ended).toEqual({
      rejected: { reason: "replaced", userId: "u-1", username: "alice", groupId: "g-1" },
    });
    expect(await verifySessionDetailed("x".repeat(64))).toEqual({
      rejected: { reason: "unknown" },
    });
    expect("session" in (await verifySessionDetailed(second.token))).toBe(true);
  });

  it("does not end another account's sessions", async () => {
    const mine = await issueSession(user);
    const theirs = await issueSession({ ...user, id: "u-2", username: "bob" });
    await endOtherSessionsForUser(user.id, mine.token);
    expect(await verifySession(theirs.token)).toBeDefined();
  });

  it("revokeOtherSessionsForUser deletes all but the kept session", async () => {
    const keep = await issueSession(user);
    const other = await issueSession(user);
    expect(await revokeOtherSessionsForUser(user.id, keep.token)).toBe(1);
    expect(await verifySession(keep.token)).toBeDefined();
    expect(await verifySessionDetailed(other.token)).toEqual({ rejected: { reason: "unknown" } });
  });

  it("revokeOtherSessionsForUser counts only sessions that were still live", async () => {
    // Seen on the VPS (OWASP row 1.2): a sign-in elsewhere had already ended the other session,
    // and the password change still reported "1 other session(s) ended".
    const replaced = await issueSession(user);
    const keep = await issueSession(user);
    expect(await endOtherSessionsForUser(user.id, keep.token)).toBe(1);
    expect(await revokeOtherSessionsForUser(user.id, keep.token)).toBe(0);
    expect(await verifySessionDetailed(replaced.token)).toEqual({
      rejected: { reason: "unknown" },
    });
    expect(await verifySession(keep.token)).toBeDefined();
  });

  it("revokeOtherSessionsForUser counts the live one and not the ended one beside it", async () => {
    const ended = await issueSession(user);
    const live = await issueSession(user);
    // `live` signs in after `ended`: `ended` is marked replaced, `live` stays live.
    expect(await endOtherSessionsForUser(user.id, live.token)).toBe(1);
    const changer = await issueSession(user);
    expect(await revokeOtherSessionsForUser(user.id, changer.token)).toBe(1);
    for (const gone of [ended, live]) {
      expect(await verifySessionDetailed(gone.token)).toEqual({ rejected: { reason: "unknown" } });
    }
    expect(await verifySession(changer.token)).toBeDefined();
  });
});
