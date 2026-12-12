// Two-factor sign-in for the signed-in account (OWASP Secure Coding Practices AM-34; 2026-12-09).
//
// Off until the person turns it on. Turning it on shows a secret to type into an authenticator
// app (and its `otpauth://` address, for apps that take one), and is finished only by a code from
// that app, so nobody can lock themselves out with a secret they never stored. Turning it on or
// off asks for the password again first; the API client does that by itself (`reauth-prompt.ts`).
import { html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import { renderSettingsRow, renderSettingsSection } from "../../components/settings-ui.ts";
import { t } from "../../i18n/index.ts";
import { OpenClawLightDomElement } from "../../lit/openclaw-element.ts";
import { GovernanceApiError, type GovernanceApi, type GovernanceTotpSetup } from "./api.ts";

export class GovernanceMfaPanel extends OpenClawLightDomElement {
  @property({ attribute: false }) api?: () => GovernanceApi;

  @state() private enabled: boolean | null = null;
  @state() private setup: GovernanceTotpSetup | null = null;
  @state() private code = "";
  @state() private busy = false;
  @state() private message: { text: string; error: boolean } | null = null;

  // Loaded when the API client arrives, not on connection: the parent sets `api` as a property,
  // which can land after the element is connected, and a load before it read nothing (found in
  // the browser on 2026-12-09: the panel stayed empty).
  override updated(changed: Map<string, unknown>): void {
    super.updated(changed);
    if (changed.has("api") && this.api) {
      void this.load();
    }
  }

  private async load(): Promise<void> {
    try {
      this.enabled = (await this.api?.().mfaStatus())?.enabled ?? null;
    } catch {
      this.enabled = null;
    }
  }

  private async act(action: () => Promise<void>): Promise<void> {
    this.busy = true;
    this.message = null;
    try {
      await action();
    } catch (err) {
      this.message = {
        text: err instanceof GovernanceApiError ? err.message : t("governance.security.failed"),
        error: true,
      };
    } finally {
      this.busy = false;
    }
  }

  private renderSetup(setup: GovernanceTotpSetup) {
    return html`<div style="display:flex;flex-direction:column;gap:0.5rem">
      <span>${t("governance.security.mfaSetupHint")}</span>
      <code style="user-select:all;word-break:break-all">${setup.secret}</code>
      <code style="user-select:all;word-break:break-all;font-size:0.8em">${setup.uri}</code>
      <div style="display:flex;gap:0.5rem;flex-wrap:wrap">
        <input
          class="input"
          inputmode="numeric"
          autocomplete="one-time-code"
          aria-label=${t("governance.security.mfaCode")}
          placeholder=${t("governance.security.mfaCode")}
          .value=${this.code}
          @input=${(event: Event) => {
            this.code = (event.target as HTMLInputElement).value;
          }}
        />
        <button
          class="btn primary"
          ?disabled=${this.busy || !this.code.trim()}
          @click=${() =>
            this.act(async () => {
              await this.api!().mfaEnable(this.code.trim());
              this.setup = null;
              this.code = "";
              this.enabled = true;
              this.message = { text: t("governance.security.mfaEnabled"), error: false };
            })}
        >
          ${t("governance.security.mfaConfirm")}
        </button>
      </div>
    </div>`;
  }

  override render() {
    if (this.enabled === null) {
      return nothing;
    }
    const control = this.setup
      ? this.renderSetup(this.setup)
      : html`<button
          class="btn"
          ?disabled=${this.busy}
          @click=${() =>
            this.act(async () => {
              if (this.enabled) {
                await this.api!().mfaDisable();
                this.enabled = false;
              } else {
                this.setup = await this.api!().mfaSetup();
              }
            })}
        >
          ${this.enabled ? t("governance.security.mfaTurnOff") : t("governance.security.mfaTurnOn")}
        </button>`;
    return renderSettingsSection({ title: t("governance.security.mfaTitle") }, [
      this.message
        ? html`<div class="settings-empty" role=${this.message.error ? "alert" : "status"}>
            ${this.message.text}
          </div>`
        : nothing,
      renderSettingsRow({
        title: this.enabled ? t("governance.security.mfaOn") : t("governance.security.mfaOff"),
        description: t("governance.security.mfaHint"),
        stacked: true,
        control,
      }),
    ]);
  }
}

if (!customElements.get("openclaw-governance-mfa")) {
  customElements.define("openclaw-governance-mfa", GovernanceMfaPanel);
}
