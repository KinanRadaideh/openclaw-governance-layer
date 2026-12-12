// The signed-in account's own security, on the Identity panel (OWASP Secure Coding Practices work
// of 2026-12-09): changing its password, and the forced change after Root sets a temporary one.
//
// An element of its own, with its own form state, rather than more fields on the page: the page
// is at its line limit, and these forms belong to the account, not to anything else on the page.
import { html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import { renderSettingsRow, renderSettingsSection } from "../../components/settings-ui.ts";
import { t } from "../../i18n/index.ts";
import { OpenClawLightDomElement } from "../../lit/openclaw-element.ts";
import {
  GovernanceApiError,
  type GovernanceApi,
  type GovernanceIdentity,
  type GovernanceSignInNotice,
} from "./api.ts";
import "./mfa-panel.ts";
import { MIN_PASSWORD_LENGTH } from "./panels/account-panels.ts";
import { formatTurnTime } from "./panels/format.ts";

/** The sign-in form's own checks before it asks the server: bootstrap only (finding of 2026-09). */
export function loginDraftError(
  bootstrapping: boolean,
  password: string,
  confirm: string,
): string | undefined {
  if (!bootstrapping) {
    return undefined;
  }
  if (password !== confirm) {
    return t("governance.login.passwordMismatch");
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return t("governance.login.passwordTooShort", { min: String(MIN_PASSWORD_LENGTH) });
  }
  return undefined;
}

/** The panel, for the page: forced when the session holds a temporary password (AM-24). */
export function renderAccountSecurity(
  forced: boolean,
  api: () => GovernanceApi,
  onPasswordChanged: () => void,
  notice?: GovernanceSignInNotice,
  onSignedOut?: () => void,
) {
  return html`<openclaw-governance-account-security
    ?forced=${forced}
    .api=${api}
    .notice=${notice}
    .onPasswordChanged=${onPasswordChanged}
    .onSignedOut=${onSignedOut}
  ></openclaw-governance-account-security>`;
}

/**
 * The identity a later `whoami` returned, keeping the sign-in notice the sign-in itself carried
 * (`whoami` does not repeat it). Kept only for the same account: a different person signing in
 * in another tab must not inherit it. Found live on 2026-12-09: the page's first refresh after
 * sign-in replaced the identity and the notice was never seen.
 */
export function keepSignInNotice(
  previous: GovernanceIdentity | null,
  next: GovernanceIdentity,
): GovernanceIdentity {
  return previous?.signInNotice && previous.username === next.username
    ? { ...next, signInNotice: previous.signInNotice }
    : next;
}

/**
 * What a sign-in tells the person about the time since their last one (AM-30), and a reset by
 * Root (AM-25). Nothing when there is nothing to say.
 */
export function signInNoticeLines(notice: GovernanceSignInNotice | undefined): string[] {
  if (!notice) {
    return [];
  }
  const lines: string[] = [];
  if (notice.previousSignInAt) {
    lines.push(
      t("governance.security.previousSignIn", { at: formatTurnTime(notice.previousSignInAt) }),
    );
  }
  if (notice.failedSinceLast > 0) {
    lines.push(
      t("governance.security.failedSince", {
        count: String(notice.failedSinceLast),
        at: notice.lastFailedAt ? formatTurnTime(notice.lastFailedAt) : "",
      }),
    );
  }
  if (notice.passwordReset) {
    lines.push(
      t("governance.security.passwordWasReset", {
        by: notice.passwordReset.by ?? "Root",
        at: formatTurnTime(notice.passwordReset.at),
      }),
    );
  }
  return lines;
}

export class GovernanceAccountSecurity extends OpenClawLightDomElement {
  /** The page's API client factory. */
  @property({ attribute: false }) api?: () => GovernanceApi;
  /** True when the session holds a temporary password and can do nothing else until it changes. */
  @property({ type: Boolean }) forced = false;
  /** What the sign-in said about the time since the last one (AM-30, AM-25). */
  @property({ attribute: false }) notice?: GovernanceSignInNotice;
  /** Told when the password changed, so the page can reload as a normal session. */
  @property({ attribute: false }) onPasswordChanged?: () => void;
  /**
   * Told once the forced page's Sign out has ended the session. The forced page hides the Identity
   * panel and its Sign out, so it offers its own (OWASP SCP SM-6; found in the live QA of
   * 2026-12-09: the page had no way out but changing the password).
   */
  @property({ attribute: false }) onSignedOut?: () => void;

  @state() private current = "";
  @state() private next = "";
  @state() private confirm = "";
  @state() private busy = false;
  @state() private message: { text: string; error: boolean } | null = null;
  @state() private noticeDismissed = false;

  private async changePassword(): Promise<void> {
    if (!this.api || this.busy) {
      return;
    }
    if (this.next !== this.confirm) {
      this.message = { text: t("governance.login.passwordMismatch"), error: true };
      return;
    }
    this.busy = true;
    this.message = null;
    try {
      const result = await this.api().changePassword(this.current, this.next);
      this.current = "";
      this.next = "";
      this.confirm = "";
      this.message = {
        text:
          result.endedSessions > 0
            ? t("governance.security.passwordChangedEnded", { count: String(result.endedSessions) })
            : t("governance.security.passwordChanged"),
        error: false,
      };
      this.onPasswordChanged?.();
    } catch (err) {
      this.message = {
        text: err instanceof GovernanceApiError ? err.message : t("governance.security.failed"),
        error: true,
      };
    } finally {
      this.busy = false;
    }
  }

  private field(
    id: string,
    label: string,
    value: string,
    autocomplete: string,
    set: (value: string) => void,
  ) {
    return html`<input
      id=${id}
      class="input"
      type="password"
      autocomplete=${autocomplete}
      aria-label=${label}
      placeholder=${label}
      .value=${value}
      @input=${(event: Event) => set((event.target as HTMLInputElement).value)}
      @keydown=${(event: KeyboardEvent) => {
        if (event.key === "Enter") {
          event.preventDefault();
          void this.changePassword();
        }
      }}
    />`;
  }

  private renderNotice() {
    const lines = this.noticeDismissed ? [] : signInNoticeLines(this.notice);
    if (lines.length === 0) {
      return nothing;
    }
    const warn = (this.notice?.failedSinceLast ?? 0) > 0 || Boolean(this.notice?.passwordReset);
    return html`<div class="settings-empty" role=${warn ? "alert" : "status"}>
      ${lines.map((line) => html`<div>${line}</div>`)}
      <button
        class="btn"
        style="margin-top:0.5rem"
        @click=${() => {
          this.noticeDismissed = true;
        }}
      >
        ${t("governance.security.dismiss")}
      </button>
    </div>`;
  }

  override render() {
    return html`${this.renderPassword()}${this.forced
      ? nothing
      : html`<openclaw-governance-mfa .api=${this.api}></openclaw-governance-mfa>`}`;
  }

  private renderPassword() {
    return renderSettingsSection(
      {
        title: this.forced
          ? t("governance.security.forcedTitle")
          : t("governance.security.passwordTitle"),
      },
      [
        this.renderNotice(),
        this.forced
          ? html`<div class="settings-empty" role="alert">
              ${t("governance.security.forcedHint")}
            </div>`
          : nothing,
        this.message
          ? html`<div class="settings-empty" role=${this.message.error ? "alert" : "status"}>
              ${this.message.text}
            </div>`
          : nothing,
        renderSettingsRow({
          title: t("governance.security.changePassword"),
          description: t("governance.security.passwordRules"),
          stacked: true,
          control: html`<div style="display:flex;gap:0.5rem;flex-wrap:wrap">
            ${this.field(
              "governance-current-password",
              t("governance.security.currentPassword"),
              this.current,
              "current-password",
              (value) => {
                this.current = value;
              },
            )}
            ${this.field(
              "governance-new-password",
              t("governance.security.newPassword"),
              this.next,
              "new-password",
              (value) => {
                this.next = value;
              },
            )}
            ${this.field(
              "governance-confirm-new-password",
              t("governance.login.confirmPassword"),
              this.confirm,
              "new-password",
              (value) => {
                this.confirm = value;
              },
            )}
            <button
              class="btn primary"
              ?disabled=${this.busy || !this.current || !this.next || !this.confirm}
              @click=${() => void this.changePassword()}
            >
              ${t("governance.security.changePasswordButton")}
            </button>
          </div>`,
        }),
        this.forced && this.onSignedOut ? this.renderSignOut() : nothing,
      ],
    );
  }

  private renderSignOut() {
    return renderSettingsRow({
      title: t("governance.identity.signOut"),
      control: html`<button class="btn" ?disabled=${this.busy} @click=${() => void this.signOut()}>
        ${t("governance.identity.signOutButton")}
      </button>`,
    });
  }

  private async signOut(): Promise<void> {
    if (!this.api || this.busy) {
      return;
    }
    this.busy = true;
    try {
      await this.api().logout();
      this.onSignedOut?.();
    } catch (err) {
      this.message = { text: err instanceof Error ? err.message : String(err), error: true };
    } finally {
      this.busy = false;
    }
  }
}

if (!customElements.get("openclaw-governance-account-security")) {
  customElements.define("openclaw-governance-account-security", GovernanceAccountSecurity);
}
