// The "please wait" window shown while an agent is being created (Kinan, 2026-12-17).
//
// Creating an agent makes the Gateway rebuild its model runtime for the new workspace, and for
// several seconds it answers nothing else (measured 7 to 9 s on the laptop, 2026-12-17; the
// supervisor's comment 7 on Section 3.6.6.2). Kinan's decision: while that happens the person at
// the dashboard can do nothing else on the page, so nothing they press is left hanging on a
// Gateway that is not answering. The window closes as soon as the creation request returns,
// successfully or not, or after `PROVISION_WAIT_LIMIT_MS`, whichever comes first.
//
// It cannot be dismissed: Escape and a click on the backdrop are refused. The shared modal
// makes the rest of the page inert while it is open. After the time limit the request carries
// on, and its result arrives in the form's notice as before.
import { html, nothing, render } from "lit";
import "../../../components/modal-dialog.ts";
import { t } from "../../../i18n/index.ts";

/** The longest the window stays up, in milliseconds (Kinan: 20 seconds). */
export const PROVISION_WAIT_LIMIT_MS = 20_000;

/**
 * Shows the window for creating the agent `name`, and returns the function that closes it.
 * Closing more than once does nothing. It closes by itself after `limitMs`.
 */
export function showProvisionWait(
  name: string,
  limitMs: number = PROVISION_WAIT_LIMIT_MS,
): () => void {
  const host = document.createElement("div");
  host.className = "governance-provision-wait";
  document.body.append(host);
  let closed = false;
  const close = () => {
    if (closed) {
      return;
    }
    closed = true;
    clearTimeout(timer);
    render(nothing, host);
    host.remove();
  };
  const timer = setTimeout(close, limitMs);
  const title = t("governance.agents.creatingWaitTitle", { name });
  const hint = t("governance.agents.creatingWaitHint", {
    seconds: String(Math.round(limitMs / 1000)),
  });
  render(
    html`
      <openclaw-modal-dialog
        label=${title}
        description=${hint}
        @modal-cancel=${(event: Event) => event.preventDefault()}
      >
        <div class="exec-approval-card" role="status" aria-live="polite" aria-busy="true">
          <div class="governance-provision-wait__body">
            <div class="governance-provision-wait__spinner" aria-hidden="true"></div>
            <div>
              <div class="exec-approval-title">${title}</div>
              <div class="exec-approval-sub">${hint}</div>
            </div>
          </div>
        </div>
      </openclaw-modal-dialog>
    `,
    host,
  );
  return close;
}
