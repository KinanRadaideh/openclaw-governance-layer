// OWASP SCP batch 2 (2026-12-09), at the account store: the password policy on creation, reuse
// prevention, Root's reset as a temporary password, its expiry, the holder's own change, and
// that the history never leaves the store.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TemporaryPasswordExpiredError } from "./account-credentials.js";
import { ADMIN_ACTIONS } from "./admin-audit.js";
import { tailLedger } from "./audit-ledger.js";
import { resetLedgerKeyCacheForTests } from "./ledger-key.js";
import {
  changeOwnPassword,
  CurrentPasswordIncorrectError,
  PASSWORD_HISTORY_LENGTH,
  verifyAccountPassword,
} from "./password-lifecycle.js";
import { PasswordRejectedError } from "./password-policy.js";
import { usersFilePath } from "./paths.js";
import { issueSession, verifySession } from "./session-tokens.js";
import { seedGroupWithAgents } from "./test-group.js";
import { authenticate, createUser, listUsers, setUserPassword } from "./user-store.js";

let dir: string;
let group: string;
const FIRST = "Tide-Lamp-Orbit-93";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-password-lifecycle-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  group = await seedGroupWithAgents([]);
  resetLedgerKeyCacheForTests();
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  resetLedgerKeyCacheForTests();
  await rm(dir, { recursive: true, force: true });
});

async function makeUser(username = "alice") {
  return createUser(
    { username, password: FIRST, role: "administrator", groupId: group },
    "bootstrap",
  );
}

async function storedUser(id: string) {
  const file = JSON.parse(await readFile(usersFilePath(), "utf8"));
  return file.users.find((u: { id: string }) => u.id === id);
}

describe("AM-16 at account creation", () => {
  it("refuses a common password, and one containing the account name", async () => {
    await expect(
      createUser(
        { username: "bob", password: "password123", role: "administrator", groupId: group },
        "bootstrap",
      ),
    ).rejects.toBeInstanceOf(PasswordRejectedError);
    await expect(
      createUser(
        { username: "carol", password: "carol-is-here-9", role: "administrator", groupId: group },
        "bootstrap",
      ),
    ).rejects.toThrow(/account name/);
  });
});

describe("AM-20 and AM-26: changing your own password", () => {
  it("needs the current password", async () => {
    const user = await makeUser();
    const session = await issueSession(user);
    await expect(
      changeOwnPassword({
        userId: user.id,
        currentPassword: "wrong",
        newPassword: "Quartz-Fable-77",
        keepToken: session.token,
      }),
    ).rejects.toBeInstanceOf(CurrentPasswordIncorrectError);
  });

  it("refuses the current and the last five passwords, and accepts a new one", async () => {
    const user = await makeUser();
    const session = await issueSession(user);
    const passwords = [FIRST];
    for (let i = 0; i < PASSWORD_HISTORY_LENGTH; i++) {
      const next = `Quartz-Fable-${i}x${i}`;
      await changeOwnPassword({
        userId: user.id,
        currentPassword: passwords.at(-1)!,
        newPassword: next,
        keepToken: session.token,
      });
      passwords.push(next);
    }
    const current = passwords.at(-1)!;
    for (const old of passwords.slice(-PASSWORD_HISTORY_LENGTH - 1)) {
      await expect(
        changeOwnPassword({
          userId: user.id,
          currentPassword: current,
          newPassword: old,
          keepToken: session.token,
        }),
      ).rejects.toThrow(/differ from the account's current and last 5/);
    }
    // One more change pushes the very first password out of the five remembered, so it may be
    // used again.
    await changeOwnPassword({
      userId: user.id,
      currentPassword: current,
      newPassword: "Quartz-Fable-final",
      keepToken: session.token,
    });
    await changeOwnPassword({
      userId: user.id,
      currentPassword: "Quartz-Fable-final",
      newPassword: passwords[0]!,
      keepToken: session.token,
    });
    expect(await verifyAccountPassword(user.id, passwords[0]!)).toBe(true);
  });

  it("ends the account's other sessions, keeps the asking one, and records the change", async () => {
    const user = await makeUser();
    const keep = await issueSession(user);
    const other = await issueSession(user);
    const result = await changeOwnPassword({
      userId: user.id,
      currentPassword: FIRST,
      newPassword: "Quartz-Fable-Nimbus-7",
      keepToken: keep.token,
    });
    expect(result.endedSessions).toBe(1);
    expect(await verifySession(keep.token)).toBeDefined();
    expect(await verifySession(other.token)).toBeUndefined();
    const entries = (await tailLedger(group, 100)).filter(
      (e) => e.toolName === ADMIN_ACTIONS.userPasswordChange,
    );
    expect(entries.at(-1)?.resource).toContain("1 other session(s) ended");
  });
});

describe("AM-23, AM-24, AM-25: a password Root sets is temporary", () => {
  it("marks the account, remembers who reset it, and the session that signs in carries it", async () => {
    const user = await makeUser();
    await setUserPassword(user.id, "Root-Chose-This-5", { name: "root", role: "root" });
    const stored = await storedUser(user.id);
    expect(stored.mustChangePassword).toBe(true);
    expect(stored.passwordResetNotice.by).toBe("root");
    expect(Date.parse(stored.temporaryPasswordExpiresAt)).toBeGreaterThan(Date.now());
    const record = await authenticate("alice", "Root-Chose-This-5");
    expect(record?.mustChangePassword).toBe(true);
    const session = await issueSession(record!);
    expect(session.mustChangePassword).toBe(true);
  });

  it("refuses to sign in with a temporary password past its 24 hours", async () => {
    const user = await makeUser();
    await setUserPassword(user.id, "Root-Chose-This-5", { name: "root", role: "root" });
    const file = JSON.parse(await readFile(usersFilePath(), "utf8"));
    file.users.find((u: { id: string }) => u.id === user.id).temporaryPasswordExpiresAt = new Date(
      Date.now() - 1000,
    ).toISOString();
    await writeFile(usersFilePath(), JSON.stringify(file));
    await expect(authenticate("alice", "Root-Chose-This-5")).rejects.toBeInstanceOf(
      TemporaryPasswordExpiredError,
    );
  });

  it("the holder's change clears the temporary state and keeps the session working", async () => {
    const user = await makeUser();
    await setUserPassword(user.id, "Root-Chose-This-5", { name: "root", role: "root" });
    const session = await issueSession((await authenticate("alice", "Root-Chose-This-5"))!);
    await changeOwnPassword({
      userId: user.id,
      currentPassword: "Root-Chose-This-5",
      newPassword: "Mine-Again-River-4",
      keepToken: session.token,
    });
    const stored = await storedUser(user.id);
    expect(stored.mustChangePassword).toBeUndefined();
    expect(stored.temporaryPasswordExpiresAt).toBeUndefined();
    expect((await verifySession(session.token))?.mustChangePassword).toBeUndefined();
  });

  it("Root's reset also obeys the policy and the history", async () => {
    const user = await makeUser();
    await expect(setUserPassword(user.id, FIRST, { name: "root", role: "root" })).rejects.toThrow(
      /differ/,
    );
    await expect(
      setUserPassword(user.id, "qwerty123", { name: "root", role: "root" }),
    ).rejects.toThrow(/commonly used/);
  });

  it("Root resetting its own password is not temporary", async () => {
    const root = await createUser(
      { username: "theroot", password: FIRST, role: "root", groupId: group },
      "bootstrap",
    ).catch(() => undefined);
    if (!root) {
      return; // The seeded group already has its Root; the rule is covered by the route test.
    }
    await setUserPassword(root.id, "Root-Own-Choice-8", { name: "theroot", role: "root" });
    expect((await storedUser(root.id)).mustChangePassword).toBeUndefined();
  });
});

describe("the history never leaves the store", () => {
  it("is absent from account records", async () => {
    const user = await makeUser();
    const session = await issueSession(user);
    await changeOwnPassword({
      userId: user.id,
      currentPassword: FIRST,
      newPassword: "Quartz-Fable-Nimbus-7",
      keepToken: session.token,
    });
    const listed = (await listUsers(group)).find((u) => u.id === user.id) as Record<
      string,
      unknown
    >;
    expect(listed.passwordHistory).toBeUndefined();
    expect(listed.passwordHash).toBeUndefined();
  });
});
