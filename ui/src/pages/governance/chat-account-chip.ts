// Who is signed in to Governance, and a way to sign out, on OpenClaw's Chat page (OWASP Secure
// Coding Practices SM-6: "logout should be available from all pages protected by authorization";
// 2026-12-09).
//
// The Chat page is gated by the governance session since 2026-12-01, so it is a protected page,
// and until now signing out meant going to the Governance page. This chip reads `whoami` once
// when shown and again whenever the browser signs in or out, and signs out with the same client
// call the Governance page makes, which announces the change so the Chat page reconnects.
//
// While it shows an account it also reads `whoami` again once a minute (T47-OWASP 3.6 on the VPS,
// 2026-12-13): a session that ends by itself, after the idle limit or 12 hours, announces nothing,
// and the chip went on naming an account that was no longer signed in. A read is not activity
// (SM-7), so this check never keeps a session alive.
//
// The minute check skips a hidden page, and a browser counts a window covered by another as hidden.
// So it also checks the moment the page is shown again (VPS retest of 2026-12-13: the session was
// ended by signing in from Edge, which covered the window; on return the chip still named the
// account until a reload).
import { consume } from "@lit/context";
import { html, nothing } from "lit";
import { state } from "lit/decorators.js";
import { applicationContext, type ApplicationContext } from "../../app/context.ts";
import { i18n, t } from "../../i18n/index.ts";
import { enGovernance } from "../../i18n/locales/en-governance.ts";
import { onGovernanceSessionChanged } from "../../lib/governance-session-signal.ts";
import { OpenClawLightDomElement } from "../../lit/openclaw-element.ts";
import { governanceApiFor } from "./api.page.ts";
import type { GovernanceIdentity } from "./api.ts";

// English governance strings live in their own module, which only the Governance page registered;
// the Chat page loads this chip without that page, so the chip registers them itself, as
// `governance-page.ts` does at module load (found live, 2026-12-09: the chip showed raw keys).
i18n.registerLocaleStrings("en", enGovernance);

/** How often the chip checks that the account it shows is still signed in. */
export const CHAT_ACCOUNT_RECHECK_MS = 60_000;

export class GovernanceChatAccountChip extends OpenClawLightDomElement {
  @consume({ context: applicationContext, subscribe: true })
  private context?: ApplicationContext;

  @state() private identity: GovernanceIdentity | null = null;
  @state() private busy = false;
  private stopWatch?: () => void;
  private recheck?: ReturnType<typeof setInterval>;
  private readonly onVisible = () => {
    if (this.identity && !document.hidden) {
      void this.load();
    }
  };

  private api() {
    return governanceApiFor(this.context!, () => undefined);
  }

  private async load(): Promise<void> {
    if (!this.context) {
      return;
    }
    try {
      this.identity = await this.api().whoami();
    } catch {
      this.identity = null;
    }
  }

  override connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    this.stopWatch = onGovernanceSessionChanged(() => void this.load());
    this.recheck = setInterval(() => {
      if (this.identity && !document.hidden) {
        void this.load();
      }
    }, CHAT_ACCOUNT_RECHECK_MS);
    document.addEventListener("visibilitychange", this.onVisible);
  }

  override disconnectedCallback(): void {
    this.stopWatch?.();
    this.stopWatch = undefined;
    clearInterval(this.recheck);
    this.recheck = undefined;
    document.removeEventListener("visibilitychange", this.onVisible);
    super.disconnectedCallback();
  }

  private async signOut(): Promise<void> {
    this.busy = true;
    try {
      await this.api().logout();
      this.identity = null;
    } finally {
      this.busy = false;
    }
  }

  override render() {
    if (!this.identity) {
      return nothing;
    }
    return html`<span
      class="governance-chat-account"
      style="display:inline-flex;gap:0.4rem;align-items:center;font-size:0.85em"
    >
      <span title=${t("governance.chatAccount.hint")}
        >${t("governance.chatAccount.signedInAs", {
          username: this.identity.username,
          role: this.identity.role,
        })}</span
      >
      <button class="btn btn--sm" ?disabled=${this.busy} @click=${() => void this.signOut()}>
        ${t("governance.identity.signOutButton")}
      </button>
    </span>`;
  }
}

if (!customElements.get("openclaw-governance-chat-account")) {
  customElements.define("openclaw-governance-chat-account", GovernanceChatAccountChip);
}
