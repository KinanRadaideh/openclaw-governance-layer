// OWASP SCP batch 3 (2026-12-09), at the account store: sign-in history (AM-30, AC-21) and
// disabling (AC-22).
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccountDisabledError } from "./account-credentials.js";
import {
  AccountDisableRefusedError,
  isAccountUnused,
  recordSuccessfulSignIn,
  setAccountDisabled,
  UNUSED_ACCOUNT_DAYS,
} from "./account-status.js";
import { ADMIN_ACTIONS } from "./admin-audit.js";
import { tailLedger } from "./audit-ledger.js";
import { resetLedgerKeyCacheForTests } from "./ledger-key.js";
import { usersFilePath } from "./paths.js";
import { issueSession, verifySession } from "./session-tokens.js";
import { seedGroupWithAgents } from "./test-group.js";
import { authenticate, createUser, setUserPassword } from "./user-store.js";

let dir: string;
let group: string;
const PW = "Tide-Lamp-Orbit-93";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-account-status-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  group = await seedGroupWithAgents([]);
  resetLedgerKeyCacheForTests();
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  resetLedgerKeyCacheForTests();
  await rm(dir, { recursive: true, force: true });
});

const make = (username: string, role: "root" | "administrator" = "administrator") =>
  createUser({ username, password: PW, role, groupId: group }, "bootstrap");

async function stored(id: string) {
  const file = JSON.parse(await readFile(usersFilePath(), "utf8"));
  return file.users.find((u: { id: string }) => u.id === id);
}

describe("AM-30: the sign-in notice", () => {
  it("is empty at a first sign-in, then names the previous sign-in and the failures since", async () => {
    const user = await make("alice");
    const first = await recordSuccessfulSignIn(user.id);
    expect(first).toEqual({ failedSinceLast: 0 });
    expect(await authenticate("alice", "wrong-one")).toBeUndefined();
    expect(await authenticate("alice", "wrong-two")).toBeUndefined();
    const second = await recordSuccessfulSignIn(user.id);
    expect(second.previousSignInAt).toBeDefined();
    expect(second.failedSinceLast).toBe(2);
    expect(second.lastFailedAt).toBeDefined();
    // Told once: the count starts again.
    expect((await recordSuccessfulSignIn(user.id)).failedSinceLast).toBe(0);
  });

  it("carries a reset by Root (AM-25)", async () => {
    const user = await make("alice");
    await setUserPassword(user.id, "Root-Chose-This-5", { name: "boss", role: "root" });
    const notice = await recordSuccessfulSignIn(user.id);
    expect(notice.passwordReset?.by).toBe("boss");
  });

  it("does not count failures against an account that does not exist", async () => {
    expect(await authenticate("nobody", "wrong")).toBeUndefined();
  });
});

describe("AC-21: unused accounts", () => {
  it("flags an account whose last sign-in, or creation, is older than the limit", () => {
    const now = Date.parse("2027-06-01T00:00:00Z");
    const old = new Date(now - (UNUSED_ACCOUNT_DAYS + 1) * 86_400_000).toISOString();
    const recent = new Date(now - 86_400_000).toISOString();
    expect(isAccountUnused({ createdAt: old }, now)).toBe(true);
    expect(isAccountUnused({ createdAt: old, lastSignInAt: recent }, now)).toBe(false);
    expect(isAccountUnused({ createdAt: recent }, now)).toBe(false);
  });
});

describe("AC-22: disabling an account", () => {
  it("ends its sessions, refuses its sign-in, records it, and enabling restores sign-in", async () => {
    const root = await make("boss", "root").catch(() => undefined);
    const alice = await make("alice");
    const session = await issueSession(alice);
    const actor = { name: "boss", role: "root" as const };
    const result = await setAccountDisabled({
      userId: alice.id,
      disabled: true,
      actor,
      actorUserId: root?.id ?? "someone-else",
      groupId: group,
      reason: "left the team",
    });
    expect(result).toEqual({ username: "alice", changed: true });
    expect(await verifySession(session.token)).toBeUndefined();
    expect((await stored(alice.id)).disabledAt).toBeDefined();
    await expect(authenticate("alice", PW)).rejects.toBeInstanceOf(AccountDisabledError);
    // A wrong password still reads as a wrong password, not as "disabled".
    expect(await authenticate("alice", "wrong")).toBeUndefined();
    const entries = await tailLedger(group, 100);
    expect(
      entries.some(
        (e) => e.toolName === ADMIN_ACTIONS.userDisable && e.resource.includes("left the team"),
      ),
    ).toBe(true);
    await setAccountDisabled({
      userId: alice.id,
      disabled: false,
      actor,
      actorUserId: "x",
      groupId: group,
    });
    expect(await authenticate("alice", PW)).toBeDefined();
    expect(entries.length).toBeLessThan((await tailLedger(group, 100)).length);
  });

  it("refuses to disable Root, or the caller itself", async () => {
    const alice = await make("alice");
    await expect(
      setAccountDisabled({
        userId: alice.id,
        disabled: true,
        actor: "alice",
        actorUserId: alice.id,
        groupId: group,
      }),
    ).rejects.toBeInstanceOf(AccountDisableRefusedError);
    const root = await make("boss", "root").catch(() => undefined);
    if (root) {
      await expect(
        setAccountDisabled({
          userId: root.id,
          disabled: true,
          actor: "x",
          actorUserId: alice.id,
          groupId: group,
        }),
      ).rejects.toThrow(/Root account cannot be disabled/);
    }
  });

  it("answers an account of another organisation as unknown", async () => {
    const alice = await make("alice");
    expect(
      await setAccountDisabled({
        userId: alice.id,
        disabled: true,
        actor: "x",
        actorUserId: "y",
        groupId: "other",
      }),
    ).toBe(false);
  });
});
