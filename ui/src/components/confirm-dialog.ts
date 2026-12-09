// Control UI helper presents Promise-based confirmation without relying on a native dialog bridge.
import { html, nothing, render } from "lit";
import { t } from "../i18n/index.ts";
import "./modal-dialog.ts";

export type ConfirmDialogOptions = {
  title?: string;
  message: string;
  details?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  signal?: AbortSignal;
};

let confirmationActive = false;

// The message boxes keep line breaks (`white-space: pre-line`), so their text is set as
// `.textContent` rather than written between the tags: the template's own line break before
// it was drawn too, and every dialog opened with an empty line above its message.

function presentConfirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  if (options.signal?.aborted) {
    return Promise.resolve(false);
  }
  const host = document.createElement("div");
  document.body.append(host);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (confirmed: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      options.signal?.removeEventListener("abort", handleAbort);
      render(nothing, host);
      host.remove();
      resolve(confirmed);
    };
    const handleAbort = () => finish(false);
    options.signal?.addEventListener("abort", handleAbort, { once: true });
    const title = options.title ?? t("common.confirm");
    render(
      html`
        <openclaw-modal-dialog
          label=${title}
          description=${options.message}
          @modal-cancel=${() => finish(false)}
        >
          <div class="exec-approval-card">
            <div class="exec-approval-header">
              <div>
                <div class="exec-approval-title">${title}</div>
                <div
                  class="exec-approval-sub"
                  style="white-space: pre-line"
                  .textContent=${options.message}
                ></div>
              </div>
            </div>
            ${options.details
              ? html`<div class="exec-approval-command mono">${options.details}</div>`
              : nothing}
            <div class="exec-approval-actions">
              <button
                type="button"
                class="btn ${options.danger ? "danger" : "primary"}"
                @click=${() => finish(true)}
              >
                ${options.confirmLabel ?? t("common.confirm")}
              </button>
              <button type="button" class="btn" autofocus @click=${() => finish(false)}>
                ${options.cancelLabel ?? t("common.cancel")}
              </button>
            </div>
          </div>
        </openclaw-modal-dialog>
      `,
      host,
    );
  });
}

/** Native confirms block reentrancy; reject a second request instead of replaying it later. */
export function showConfirmDialog(options: ConfirmDialogOptions): Promise<boolean> {
  if (confirmationActive) {
    return Promise.resolve(false);
  }
  confirmationActive = true;
  return presentConfirmDialog(options).finally(() => {
    confirmationActive = false;
  });
}

/** One option in a choice dialog: what it is called, and what choosing it means. */
export type ChoiceDialogChoice<T extends string> = {
  value: T;
  label: string;
  /** Shown above the option's button, line breaks kept. */
  description: string;
  danger?: boolean;
};

export type ChoiceDialogOptions<T extends string> = {
  title?: string;
  message: string;
  choices: readonly ChoiceDialogChoice<T>[];
  cancelLabel?: string;
  signal?: AbortSignal;
};

function presentChoiceDialog<T extends string>(options: ChoiceDialogOptions<T>): Promise<T | null> {
  if (options.signal?.aborted) {
    return Promise.resolve(null);
  }
  const host = document.createElement("div");
  document.body.append(host);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (choice: T | null) => {
      if (settled) {
        return;
      }
      settled = true;
      options.signal?.removeEventListener("abort", handleAbort);
      render(nothing, host);
      host.remove();
      resolve(choice);
    };
    const handleAbort = () => finish(null);
    options.signal?.addEventListener("abort", handleAbort, { once: true });
    const title = options.title ?? t("common.confirm");
    render(
      html`
        <openclaw-modal-dialog
          label=${title}
          description=${options.message}
          @modal-cancel=${() => finish(null)}
        >
          <!-- Scrolls within the screen (T47 6k.25, 2026-12-08): two explained choices ran past
               the bottom at 100% zoom, and the second button could only be reached zoomed out. -->
          <div class="exec-approval-card" style="max-height: calc(100dvh - 48px); overflow-y: auto">
            <div class="exec-approval-header">
              <div>
                <div class="exec-approval-title">${title}</div>
                <div
                  class="exec-approval-sub"
                  style="white-space: pre-line"
                  .textContent=${options.message}
                ></div>
              </div>
            </div>
            ${options.choices.map(
              (choice) => html`
                <div
                  class="exec-approval-command"
                  style="white-space: pre-line"
                  .textContent=${choice.description}
                ></div>
                <div class="exec-approval-actions">
                  <button
                    type="button"
                    class="btn ${choice.danger ? "danger" : "primary"}"
                    @click=${() => finish(choice.value)}
                  >
                    ${choice.label}
                  </button>
                </div>
              `,
            )}
            <div class="exec-approval-actions">
              <button type="button" class="btn" autofocus @click=${() => finish(null)}>
                ${options.cancelLabel ?? t("common.cancel")}
              </button>
            </div>
          </div>
        </openclaw-modal-dialog>
      `,
      host,
    );
  });
}

/**
 * Asks the operator to pick one of several consequential options, or none.
 *
 * Shares the confirm dialog's re-entrancy guard, so a choice and a confirmation can never be
 * on screen together. Resolves `null` when cancelled.
 */
export function showChoiceDialog<T extends string>(
  options: ChoiceDialogOptions<T>,
): Promise<T | null> {
  if (confirmationActive) {
    return Promise.resolve(null);
  }
  confirmationActive = true;
  return presentChoiceDialog(options).finally(() => {
    confirmationActive = false;
  });
}
