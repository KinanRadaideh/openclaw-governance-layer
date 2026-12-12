// An account's sign-in record and status on Root's account list, and the switch that disables it
// (OWASP Secure Coding Practices AC-21 and AC-22; 2026-12-09). Kept out of `account-panels.ts`,
// which is near its line limit.
import { html, nothing, type TemplateResult } from "lit";
import { t } from "../../../i18n/index.ts";
import type { GovernanceUserRecord } from "../api.ts";
import type { AccountsPanelProps } from "./account-panels.ts";
import { formatTurnTime } from "./format.ts";

/** Mirrors `UNUSED_ACCOUNT_DAYS` in `src/governance/account-status.ts`. */
export const UNUSED_ACCOUNT_DAYS = 90;

export function isAccountUnused(
  user: Pick<GovernanceUserRecord, "createdAt" | "lastSignInAt">,
  nowMs = Date.now(),
): boolean {
  const since = Date.parse(user.lastSignInAt ?? user.createdAt);
  return Number.isFinite(since) && nowMs - since > UNUSED_ACCOUNT_DAYS * 24 * 60 * 60 * 1000;
}

/** The parts of the row's description that say how the account has been used. */
export function accountStatusParts(user: GovernanceUserRecord, nowMs = Date.now()): string[] {
  return [
    user.lastSignInAt
      ? t("governance.users.lastSignIn", { at: formatTurnTime(user.lastSignInAt) })
      : t("governance.users.neverSignedIn"),
    isAccountUnused(user, nowMs)
      ? t("governance.users.unused", { days: String(UNUSED_ACCOUNT_DAYS) })
      : "",
    user.disabledAt
      ? t("governance.users.disabledSince", { at: formatTurnTime(user.disabledAt) })
      : "",
    user.mustChangePassword ? t("governance.users.temporaryPassword") : "",
    user.totpEnabledAt ? t("governance.users.mfaOn") : "",
  ].filter(Boolean);
}

/** Root's Disable / Enable button for another account. Nothing for Root itself or for others. */
export function renderDisableControl(
  user: GovernanceUserRecord,
  props: AccountsPanelProps,
): TemplateResult | typeof nothing {
  if (props.identity?.role !== "root" || user.role === "root") {
    return nothing;
  }
  const disabled = Boolean(user.disabledAt);
  // Two-factor sign-in turned off for an account that lost its phone (AM-34).
  const mfaReset = user.totpEnabledAt
    ? html`<button
        class="btn"
        ?disabled=${props.busy}
        title=${t("governance.users.mfaResetHint")}
        @click=${() =>
          props.confirmThen(
            {
              message: t("governance.confirm.mfaReset"),
              details: user.username,
              confirmLabel: t("governance.users.mfaReset"),
              danger: true,
            },
            async () => {
              await props.api().mfaDisable(user.id);
              await props.reloadUsers();
            },
          )}
      >
        ${t("governance.users.mfaReset")}
      </button>`
    : nothing;
  return html`${mfaReset}<button
      class="btn"
      ?disabled=${props.busy}
      title=${t("governance.users.disableHint")}
      @click=${() =>
        disabled
          ? props.run(async () => {
              await props.api().setAccountDisabled(user.id, false);
              await props.reloadUsers();
            })
          : props.confirmThen(
              {
                message: t("governance.confirm.disableUser"),
                details: user.username,
                confirmLabel: t("governance.users.disable"),
                danger: true,
              },
              async () => {
                await props.api().setAccountDisabled(user.id, true);
                await props.reloadUsers();
              },
            )}
    >
      ${disabled ? t("governance.users.enable") : t("governance.users.disable")}
    </button>`;
}
