// A password's life after it is first set (OWASP Secure Coding Practices AM-20, AM-23, AM-24,
// AM-25, AM-26 and AM-33; added 2026-12-09).
//
// Before this the only way a password changed was Root setting it, and that new password was as
// permanent as the first, unknown to its holder, and could be the one it replaced. The rules now:
//
//   - **An account changes its own password** by giving the current one (AM-20). Every other
//     session of that account ends, as a reset ends them all.
//   - **A password Root sets is temporary** (AM-23, AM-24): it signs in for 24 hours, and the
//     session it opens can do nothing but choose a new password. After 24 hours it no longer signs
//     in and Root must set another.
//   - **The holder is told** (AM-25): the next sign-in after a reset carries who reset it and when.
//   - **The last five passwords cannot be chosen again** (AM-26), whether by the holder or by Root.
//   - **The current password proves the person** before the operations that matter most (AM-33):
//     `verifyAccountPassword` is what the re-authentication route calls.
//
// Kept apart from `account-credentials.ts` (sign-in and Root's reset), which calls into this for
// the history and temporary-password rules, so neither file passes its line limit.
import { ensureHomeDir, readUsersFile, type GovernanceUser } from "./account-file.js";
import { ADMIN_ACTIONS, recordAdminAction } from "./admin-audit.js";
import { withFileLock } from "./file-lock.js";
import { assertPasswordAcceptable, PasswordRejectedError } from "./password-policy.js";
import { hashPassword, verifyPassword } from "./password.js";
import { INSTALLATION_LEDGER_GROUP, usersFilePath } from "./paths.js";
import { clearMustChangePassword, revokeOtherSessionsForUser } from "./session-tokens.js";
import { writeGovernanceJson } from "./state-file.js";

/** How many earlier passwords may not be reused, beside the current one. */
export const PASSWORD_HISTORY_LENGTH = 5;
/** How long a password Root sets will sign in before it must be replaced. */
export const TEMPORARY_PASSWORD_TTL_MS = 24 * 60 * 60 * 1000;

/** The current password given to change it, or to re-authenticate, was wrong. */
export class CurrentPasswordIncorrectError extends Error {
  constructor() {
    super("current password is incorrect");
    this.name = "CurrentPasswordIncorrectError";
  }
}

/**
 * Whether `password` matches the account's current password or one of its remembered earlier
 * ones. Each comparison is a full `scrypt` verification; the list is short by design.
 */
export async function isPasswordReused(user: GovernanceUser, password: string): Promise<boolean> {
  for (const hash of [user.passwordHash, ...(user.passwordHistory ?? [])]) {
    if (await verifyPassword(password, hash)) {
      return true;
    }
  }
  return false;
}

/**
 * Checks a proposed new password against the policy and the account's history. Throws
 * `PasswordTooShortError` or `PasswordRejectedError`, the errors the routes already answer 400.
 */
export async function assertNewPasswordAllowed(
  user: GovernanceUser,
  password: string,
): Promise<void> {
  assertPasswordAcceptable(password, user.username);
  if (await isPasswordReused(user, password)) {
    throw new PasswordRejectedError(
      `password must differ from the account's current and last ${PASSWORD_HISTORY_LENGTH} passwords`,
    );
  }
}

/**
 * Replaces `user`'s hash with `newHash`, remembering the old one. Mutates the record; the caller
 * writes the file under the accounts lock.
 */
export function rotatePasswordHash(
  user: GovernanceUser,
  newHash: string,
  opts: { temporary: boolean; resetBy?: string; nowMs?: number },
): void {
  const now = opts.nowMs ?? Date.now();
  user.passwordHistory = [user.passwordHash, ...(user.passwordHistory ?? [])].slice(
    0,
    PASSWORD_HISTORY_LENGTH,
  );
  user.passwordHash = newHash;
  user.passwordChangedAt = new Date(now).toISOString();
  if (opts.temporary) {
    user.mustChangePassword = true;
    user.temporaryPasswordExpiresAt = new Date(now + TEMPORARY_PASSWORD_TTL_MS).toISOString();
    user.passwordResetNotice = {
      at: new Date(now).toISOString(),
      ...(opts.resetBy ? { by: opts.resetBy } : {}),
    };
  } else {
    delete user.mustChangePassword;
    delete user.temporaryPasswordExpiresAt;
  }
}

/** Whether a temporary password has passed its 24 hours. */
export function temporaryPasswordExpired(
  user: Pick<GovernanceUser, "mustChangePassword" | "temporaryPasswordExpiresAt">,
  nowMs = Date.now(),
): boolean {
  return (
    user.mustChangePassword === true &&
    user.temporaryPasswordExpiresAt !== undefined &&
    Date.parse(user.temporaryPasswordExpiresAt) <= nowMs
  );
}

/** Verifies an account's own current password. False for a wrong password or a missing account. */
export async function verifyAccountPassword(userId: string, password: string): Promise<boolean> {
  const file = await readUsersFile();
  const user = file.users.find((candidate) => candidate.id === userId);
  return user ? verifyPassword(password, user.passwordHash) : false;
}

/**
 * An account changes its own password (AM-20). The current password is required, the new one
 * must pass the policy and differ from the history, and every other session of the account ends;
 * the session that asked keeps working. A temporary password is cleared by this.
 */
export async function changeOwnPassword(input: {
  userId: string;
  currentPassword: string;
  newPassword: string;
  keepToken: string;
}): Promise<{ endedSessions: number }> {
  await ensureHomeDir();
  const outcome = await withFileLock(usersFilePath(), async () => {
    const file = await readUsersFile();
    const user = file.users.find((candidate) => candidate.id === input.userId);
    if (!user || !(await verifyPassword(input.currentPassword, user.passwordHash))) {
      throw new CurrentPasswordIncorrectError();
    }
    await assertNewPasswordAllowed(user, input.newPassword);
    const wasTemporary = user.mustChangePassword === true;
    rotatePasswordHash(user, await hashPassword(input.newPassword), { temporary: false });
    // The notice has been seen by now: the forced change is how a temporary password is used.
    delete user.passwordResetNotice;
    await writeGovernanceJson(usersFilePath(), file);
    const endedSessions = await revokeOtherSessionsForUser(user.id, input.keepToken);
    await clearMustChangePassword(input.keepToken);
    return { user, wasTemporary, endedSessions };
  });
  await recordAdminAction(outcome.user.groupId ?? INSTALLATION_LEDGER_GROUP, {
    actor: { name: outcome.user.username, role: outcome.user.role },
    action: ADMIN_ACTIONS.userPasswordChange,
    target: `password changed by its holder${
      outcome.wasTemporary ? ", replacing a temporary password" : ""
    }${outcome.endedSessions > 0 ? `; ${outcome.endedSessions} other session(s) ended` : ""}`,
    subjectId: outcome.user.id,
  });
  return { endedSessions: outcome.endedSessions };
}
