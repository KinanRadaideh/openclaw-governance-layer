// Asking for the signed-in person's password again before a critical operation (OWASP Secure
// Coding Practices AM-33; 2026-12-09).
//
// The server answers a critical request with `reauth_required` when the session has not entered
// its password in the last ten minutes. The API client then calls `requestReauthentication`, which
// asks here, sends the password to `session/reauth`, and lets the client retry the request once.
// A native dialog element, created on demand, so no page has to host it and every panel's critical
// action gets the same prompt without knowing about it.
import { t } from "../../i18n/index.ts";
import { GovernanceApiError } from "./api.errors.ts";
import { MFA_REQUIRED_TYPE, REAUTH_FAILED_TYPE, REAUTH_REQUIRED_TYPE } from "./api.security.ts";

/**
 * Runs `attempt`; if the server answers that the password must be entered again, asks for it,
 * sends it through `reauthenticate`, and runs `attempt` once more. A cancelled prompt rethrows the
 * original refusal, so the panel shows it as any refusal.
 *
 * A wrong password asks again, with the server's "Your password is incorrect." in the dialog
 * (OWASP row 1.7 on the VPS, 2026-12-13: the dialog used to close and the page jumped to its top
 * to show the error, so the person had to scroll back and press the button again). Every wrong
 * password still counts toward the account's lockout, whose refusal ends the asking.
 */
export async function withReauthentication<T>(
  attempt: () => Promise<T>,
  reauthenticate: (password: string) => Promise<unknown>,
  prompt: (error?: string) => Promise<string | null> = (error) =>
    promptForPassword(document, error),
): Promise<T> {
  try {
    return await attempt();
  } catch (err) {
    if (!(err instanceof GovernanceApiError) || err.errorType !== REAUTH_REQUIRED_TYPE) {
      throw err;
    }
    let error: string | undefined;
    for (;;) {
      const password = await prompt(error);
      if (!password) {
        throw err;
      }
      try {
        await reauthenticate(password);
        break;
      } catch (wrong) {
        if (!(wrong instanceof GovernanceApiError) || wrong.errorType !== REAUTH_FAILED_TYPE) {
          throw wrong;
        }
        error = wrong.message;
      }
    }
    return attempt();
  }
}

/**
 * Signs in, asking for the authenticator code when the account has two-factor sign-in on
 * (OWASP SCP AM-34, 2026-12-09): the first attempt sends no code; a `mfa_required` answer asks for
 * one and tries once more with it. A cancelled prompt rethrows the original answer.
 */
export async function withSecondFactor<T>(
  attempt: (code?: string) => Promise<T>,
  prompt: () => Promise<string | null> = () => promptForCode(),
): Promise<T> {
  try {
    return await attempt();
  } catch (err) {
    if (!(err instanceof GovernanceApiError) || err.errorType !== MFA_REQUIRED_TYPE) {
      throw err;
    }
    const code = await prompt();
    if (!code) {
      throw err;
    }
    return attempt(code);
  }
}

/**
 * Shows a modal asking for the password. Resolves with what was typed, or `null` if cancelled.
 * Only one prompt is open at a time; a second request while one is open waits for the same answer.
 */
let open: Promise<string | null> | undefined;

export function promptForPassword(
  doc: Document = document,
  error?: string,
): Promise<string | null> {
  return promptForSecret(doc, {
    title: t("governance.security.reauthTitle"),
    hint: t("governance.security.reauthHint"),
    label: t("governance.security.currentPassword"),
    type: "password",
    autocomplete: "current-password",
    error,
  });
}

/** Asks for the six-digit code from the account's authenticator app (AM-34). */
export function promptForCode(doc: Document = document): Promise<string | null> {
  return promptForSecret(doc, {
    title: t("governance.security.mfaPromptTitle"),
    hint: t("governance.security.mfaPromptHint"),
    label: t("governance.security.mfaCode"),
    type: "text",
    autocomplete: "one-time-code",
  });
}

function promptForSecret(
  doc: Document,
  text: {
    title: string;
    hint: string;
    label: string;
    type: string;
    autocomplete: string;
    /** The previous answer was wrong: say so above the box. */
    error?: string;
  },
): Promise<string | null> {
  open ??= new Promise<string | null>((resolve) => {
    const dialog = doc.createElement("dialog");
    dialog.className = "governance-reauth-dialog";
    dialog.setAttribute("aria-labelledby", "governance-reauth-title");
    const title = doc.createElement("h3");
    title.id = "governance-reauth-title";
    title.textContent = text.title;
    const hint = doc.createElement("p");
    hint.textContent = text.hint;
    const input = doc.createElement("input");
    input.type = text.type;
    input.className = "input";
    input.autocomplete = text.autocomplete as AutoFill;
    input.setAttribute("aria-label", text.label);
    input.placeholder = text.label;
    const confirm = doc.createElement("button");
    confirm.className = "btn primary";
    confirm.textContent = t("governance.security.reauthConfirm");
    const cancel = doc.createElement("button");
    cancel.className = "btn";
    cancel.textContent = t("governance.security.reauthCancel");
    const row = doc.createElement("div");
    row.style.cssText = "display:flex;gap:0.5rem;margin-top:0.75rem;justify-content:flex-end";
    row.append(cancel, confirm);
    dialog.append(title, hint);
    if (text.error) {
      const error = doc.createElement("p");
      error.className = "governance-reauth-dialog__error";
      error.setAttribute("role", "alert");
      error.textContent = text.error;
      dialog.append(error);
    }
    dialog.append(input, row);
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) {
        return;
      }
      settled = true;
      open = undefined;
      dialog.close();
      dialog.remove();
      resolve(value);
    };
    confirm.addEventListener("click", () => finish(input.value || null));
    cancel.addEventListener("click", () => finish(null));
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        finish(input.value || null);
      }
    });
    dialog.addEventListener("cancel", () => finish(null));
    doc.body.append(dialog);
    if (typeof dialog.showModal === "function") {
      dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
    input.focus();
  });
  return open;
}
