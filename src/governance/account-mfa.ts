// Two-factor sign-in for governance accounts (OWASP Secure Coding Practices AM-34; added
// 2026-12-09). The codes themselves are `totp.ts`; this is where an account keeps its secret and
// how sign-in asks for the second factor.
//
//   - **Enrolling** is the account's own act: `beginTotpEnrollment` creates a pending secret and
//     returns it with its `otpauth://` address for an authenticator app; `confirmTotpEnrollment`
//     turns it on only when a code from that app verifies, so nobody can lock themselves out by
//     enrolling a secret they never stored.
//   - **Signing in** with two factors on: the password is checked first, as always, and the
//     session is issued only when a current code also verifies. A code is single-use.
//   - **Turning it off** is the account's own act too, behind re-authentication. Root can also
//     turn it off for another account (a lost phone), audited, as Root resets a password.
//
// The secret is stored with the account record in `users.json` (mode 0600 in a 0700 directory,
// like the password hashes beside it). Whoever controls the host can read it, as they can every
// other credential there; Ch3's System Security states that boundary.
import { ensureHomeDir, readUsersFile } from "./account-file.js";
import { ADMIN_ACTIONS, recordAdminAction, type AuditActorInput } from "./admin-audit.js";
import { withFileLock } from "./file-lock.js";
import { INSTALLATION_LEDGER_GROUP, usersFilePath } from "./paths.js";
import { writeGovernanceJson } from "./state-file.js";
import { generateTotpSecret, matchTotp, totpUri } from "./totp.js";

export class TotpCodeIncorrectError extends Error {
  constructor() {
    super("the authenticator code is incorrect or has already been used");
    this.name = "TotpCodeIncorrectError";
  }
}

/** Starts enrollment: a fresh pending secret, replacing any earlier unconfirmed one. */
export async function beginTotpEnrollment(
  userId: string,
): Promise<{ secret: string; uri: string } | undefined> {
  await ensureHomeDir();
  return withFileLock(usersFilePath(), async () => {
    const file = await readUsersFile();
    const user = file.users.find((candidate) => candidate.id === userId);
    if (!user) {
      return undefined;
    }
    const secret = generateTotpSecret();
    user.totpPendingSecret = secret;
    await writeGovernanceJson(usersFilePath(), file);
    return { secret, uri: totpUri(secret, user.username) };
  });
}

/** Finishes enrollment when `code` verifies against the pending secret. */
export async function confirmTotpEnrollment(userId: string, code: string): Promise<void> {
  await ensureHomeDir();
  const user = await withFileLock(usersFilePath(), async () => {
    const file = await readUsersFile();
    const found = file.users.find((candidate) => candidate.id === userId);
    const pending = found?.totpPendingSecret;
    const step = pending ? matchTotp(pending, code) : undefined;
    if (!found || !pending || step === undefined) {
      throw new TotpCodeIncorrectError();
    }
    found.totpSecret = pending;
    found.totpLastUsedStep = step;
    found.totpEnabledAt = new Date().toISOString();
    delete found.totpPendingSecret;
    await writeGovernanceJson(usersFilePath(), file);
    return found;
  });
  await recordAdminAction(user.groupId ?? INSTALLATION_LEDGER_GROUP, {
    actor: { name: user.username, role: user.role },
    action: ADMIN_ACTIONS.userMfaChange,
    target: "two-factor sign-in turned on",
    subjectId: user.id,
  });
}

/**
 * Checks a sign-in's second factor and spends the code. True when two-factor is off for the
 * account (nothing to check) or the code verifies; false otherwise.
 */
export async function verifySignInTotp(userId: string, code: string | undefined): Promise<boolean> {
  await ensureHomeDir();
  return withFileLock(usersFilePath(), async () => {
    const file = await readUsersFile();
    const user = file.users.find((candidate) => candidate.id === userId);
    if (!user?.totpSecret) {
      return true;
    }
    const step = code
      ? matchTotp(user.totpSecret, code, { lastUsedStep: user.totpLastUsedStep })
      : undefined;
    if (step === undefined) {
      return false;
    }
    user.totpLastUsedStep = step;
    await writeGovernanceJson(usersFilePath(), file);
    return true;
  });
}

/** Whether an account has two-factor sign-in on. */
export async function hasTotp(userId: string): Promise<boolean> {
  const file = await readUsersFile();
  return Boolean(file.users.find((candidate) => candidate.id === userId)?.totpSecret);
}

/** Turns two-factor sign-in off: by the account itself, or by Root for another account. */
export async function disableTotp(input: {
  userId: string;
  groupId: string;
  actor: AuditActorInput;
  byRootForAnother: boolean;
}): Promise<boolean> {
  await ensureHomeDir();
  const user = await withFileLock(usersFilePath(), async () => {
    const file = await readUsersFile();
    const found = file.users.find(
      (candidate) => candidate.id === input.userId && candidate.groupId === input.groupId,
    );
    if (!found || (!found.totpSecret && !found.totpPendingSecret)) {
      return undefined;
    }
    delete found.totpSecret;
    delete found.totpPendingSecret;
    delete found.totpLastUsedStep;
    delete found.totpEnabledAt;
    await writeGovernanceJson(usersFilePath(), file);
    return found;
  });
  if (!user) {
    return false;
  }
  await recordAdminAction(user.groupId ?? INSTALLATION_LEDGER_GROUP, {
    actor: input.actor,
    action: ADMIN_ACTIONS.userMfaChange,
    target: input.byRootForAnother
      ? `two-factor sign-in turned off for account ${user.username} by Root`
      : "two-factor sign-in turned off",
    subjectId: user.id,
  });
  return true;
}
