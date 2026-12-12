// Whether an account may sign in, and what its sign-ins have been (OWASP Secure Coding Practices
// AC-21, AC-22 and AM-30; added 2026-12-09).
//
// **Disabling (AC-22).** Deleting was the only way to stop an account, and deletion takes the
// record with it: its assignments, its manager link, the name the ledger keeps attributing to
// it. Disabling keeps all of that and stops the person: every session ends at once, and sign-in
// is refused until Root enables the account again. Root only, as account administration is, and
// never Root itself, which would leave the organisation without the one account that can undo it.
//
// **Sign-in history (AM-30, AC-21).** Each account remembers its last successful sign-in and the
// failed attempts since. The next successful sign-in hands both to the person, so a guess against
// their account, or a sign-in they did not make, is something they see rather than something only
// Root could find in the ledger. Root's account list shows the last sign-in too, and marks an
// account unused when it has not signed in for `UNUSED_ACCOUNT_DAYS`.
import { ensureHomeDir, readUsersFile, type GovernanceUser } from "./account-file.js";
import { ADMIN_ACTIONS, recordAdminAction, type AuditActorInput } from "./admin-audit.js";
import { withFileLock } from "./file-lock.js";
import { INSTALLATION_LEDGER_GROUP, usersFilePath } from "./paths.js";
import { revokeSessionsForUser } from "./session-tokens.js";
import { writeGovernanceJson } from "./state-file.js";

export const UNUSED_ACCOUNT_DAYS = 90;

/** What the person is told at a successful sign-in about the time since the last one. */
export type SignInNotice = {
  previousSignInAt?: string;
  failedSinceLast: number;
  lastFailedAt?: string;
  passwordReset?: { at: string; by?: string };
};

export class AccountDisableRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccountDisableRefusedError";
  }
}

/** Whether an account's last sign-in, or its creation if it never signed in, is too long ago. */
export function isAccountUnused(
  user: Pick<GovernanceUser, "createdAt" | "lastSignInAt">,
  nowMs = Date.now(),
): boolean {
  const since = Date.parse(user.lastSignInAt ?? user.createdAt);
  return Number.isFinite(since) && nowMs - since > UNUSED_ACCOUNT_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * Records a successful sign-in and returns what the person should be told. Best-effort: a sign-in
 * must not fail because its bookkeeping could not be written, so a failure returns an empty notice.
 */
export async function recordSuccessfulSignIn(
  userId: string,
  nowMs = Date.now(),
): Promise<SignInNotice> {
  try {
    await ensureHomeDir();
    return await withFileLock(usersFilePath(), async () => {
      const file = await readUsersFile();
      const user = file.users.find((candidate) => candidate.id === userId);
      if (!user) {
        return { failedSinceLast: 0 };
      }
      const notice: SignInNotice = {
        ...(user.lastSignInAt ? { previousSignInAt: user.lastSignInAt } : {}),
        failedSinceLast: user.failedSignInsSinceLast ?? 0,
        ...(user.lastFailedSignInAt ? { lastFailedAt: user.lastFailedSignInAt } : {}),
        ...(user.passwordResetNotice ? { passwordReset: user.passwordResetNotice } : {}),
      };
      user.lastSignInAt = new Date(nowMs).toISOString();
      delete user.failedSignInsSinceLast;
      delete user.lastFailedSignInAt;
      await writeGovernanceJson(usersFilePath(), file);
      return notice;
    });
  } catch {
    return { failedSinceLast: 0 };
  }
}

/**
 * Counts a failed sign-in against an account that exists. Bounded by the login throttle (five per
 * fifteen minutes per account), so the write it costs cannot be multiplied. Best-effort.
 */
export async function recordFailedSignIn(userId: string, nowMs = Date.now()): Promise<void> {
  try {
    await ensureHomeDir();
    await withFileLock(usersFilePath(), async () => {
      const file = await readUsersFile();
      const user = file.users.find((candidate) => candidate.id === userId);
      if (!user) {
        return;
      }
      user.failedSignInsSinceLast = (user.failedSignInsSinceLast ?? 0) + 1;
      user.lastFailedSignInAt = new Date(nowMs).toISOString();
      await writeGovernanceJson(usersFilePath(), file);
    });
  } catch {
    // Best-effort; see above.
  }
}

/**
 * Disables or enables an account (Root only, enforced by the route). Disabling ends every session
 * of the account inside the same commit, before the flag is written, in the order a password
 * reset uses (T77), so no session outlives the decision. Returns false for an unknown account.
 */
export async function setAccountDisabled(input: {
  userId: string;
  disabled: boolean;
  actor: AuditActorInput;
  actorUserId: string;
  groupId: string;
  reason?: string;
}): Promise<{ username: string; changed: boolean } | false> {
  await ensureHomeDir();
  const result = await withFileLock(usersFilePath(), async () => {
    const file = await readUsersFile();
    const user = file.users.find(
      (candidate) => candidate.id === input.userId && candidate.groupId === input.groupId,
    );
    if (!user) {
      return undefined;
    }
    if (input.disabled && user.id === input.actorUserId) {
      throw new AccountDisableRefusedError("an account cannot disable itself");
    }
    if (input.disabled && user.role === "root") {
      throw new AccountDisableRefusedError(
        "the Root account cannot be disabled: it is the account that enables others",
      );
    }
    const isDisabled = user.disabledAt !== undefined;
    if (isDisabled === input.disabled) {
      return { username: user.username, changed: false };
    }
    if (input.disabled) {
      await revokeSessionsForUser(user.id);
      user.disabledAt = new Date().toISOString();
    } else {
      delete user.disabledAt;
    }
    await writeGovernanceJson(usersFilePath(), file);
    return { username: user.username, changed: true };
  });
  if (!result) {
    return false;
  }
  if (result.changed) {
    const reason = input.reason?.trim().slice(0, 500);
    await recordAdminAction(input.groupId ?? INSTALLATION_LEDGER_GROUP, {
      actor: input.actor,
      action: input.disabled ? ADMIN_ACTIONS.userDisable : ADMIN_ACTIONS.userEnable,
      target: `account ${result.username} ${input.disabled ? "disabled; its sessions ended" : "enabled"}${
        reason ? `: ${reason}` : ""
      }`,
      subjectId: input.userId,
    });
  }
  return result;
}
