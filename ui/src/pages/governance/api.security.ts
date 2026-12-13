// Shapes for an account's own security (OWASP Secure Coding Practices work of 2026-12-09):
// sign-in notices, re-authentication, password change, two-factor sign-in, account disabling.
//
// **Types only**, on the rule `api.agent-control.ts` states: the client methods stay with their
// siblings in `api.ts`, so there is one place to look for what the dashboard can call.

import type { GovernanceRole } from "../../../../src/governance/roles.ts";

/** Who is signed in. Moved here from `api.ts` on 2026-12-09 to keep that file within its limit. */
export type GovernanceIdentity = {
  username: string;
  role: GovernanceRole;
  /**
   * Agents this account was assigned. Empty for Administrator and above,
   * whose scope is every agent rather than a list.
   */
  assignedAgents?: string[];
  /** Absent means allowed. Meaningful for the User tier only. */
  canAuthorPolicy?: boolean;
  /** The Administrator a User or Viewer answers to, by username (QA of 2026-10-07). */
  answersTo?: string;
  /** Signed in with a temporary password Root set: only the password change is open (AM-24). */
  mustChangePassword?: boolean;
  /** Present on the sign-in reply only: the time since the last sign-in (AM-30, AM-25). */
  signInNotice?: GovernanceSignInNotice;
};

/** What a successful sign-in tells the person about the time since their last one (AM-30, AM-25). */
export type GovernanceSignInNotice = {
  previousSignInAt?: string;
  failedSinceLast: number;
  lastFailedAt?: string;
  passwordReset?: { at: string; by?: string };
};

/** The reply to `session/reauth`. */
export type GovernanceReauthResult = { ok: true; validForSeconds: number };

/** The reply to `password/change`. */
export type GovernancePasswordChangeResult = { ok: true; endedSessions: number };

/** The reply to `mfa/setup`: the secret to type into an authenticator app, and its address. */
export type GovernanceTotpSetup = { secret: string; uri: string };

/** The error `type` a critical operation answers when the password must be entered again. */
export const REAUTH_REQUIRED_TYPE = "reauth_required";
/** The error `type` a session with a temporary password gets for anything but changing it. */
export const PASSWORD_CHANGE_REQUIRED_TYPE = "password_change_required";
/** The error `type` a sign-in answers when the second factor is needed. */
export const MFA_REQUIRED_TYPE = "mfa_required";
/** The password given to "Confirm with your password" was wrong: ask again in the dialog. */
export const REAUTH_FAILED_TYPE = "reauth_failed";
