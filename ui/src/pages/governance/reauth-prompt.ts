// Asking for the signed-in person's password again before a critical operation (OWASP Secure
// Coding Practices AM-33; 2026-12-09).
//
// The server answers a critical request with `reauth_required` when the session has not entered
// its password in the last ten minutes. The API client then calls `requestReauthentication`, which
// asks here, sends the password to `session/reauth`, and lets the client retry the request once.
// A native `<dialog>`, created on demand, so no page has to host it and every panel's critical
// action gets the same prompt without knowing about it.
import { t } from "../../i18n/index.ts";
import { GovernanceApiError } from "./api.errors.ts";
import { MFA_REQUIRED_TYPE, REAUTH_REQUIRED_TYPE } from "./api.security.ts";

/**
 * Runs `attempt`; if the server answers that the password must be entered again, asks for it,
 * sends it through `reauthenticate`, and runs `attempt` once more. A cancelled prompt rethrows the
 * original refusal, so the panel shows it as any refusal.
 */
export async function withReauthentication<T>(
  attempt: () => Promise<T>,
  reauthenticate: (password: string) => Promise<unknown>,
  prompt: () => Promise<string | null> = () => promptForPassword(),
): Promise<T> {
  try {
    return await attempt();
  } catch (err) {
    if (!(err instanceof GovernanceApiError) || err.errorType !== REAUTH_REQUIRED_TYPE) {
      throw err;
    }
    const password = await prompt();
    if (!password) {
      throw err;
    }
    await reauthenticate(password);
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

export function promptForPassword(doc: Document = document): Promise<string | null> {
  return promptForSecret(doc, {
    title: t("governance.security.reauthTitle"),
    hint: t("governance.security.reauthHint"),
    label: t("governance.security.currentPassword"),
    type: "password",
    autocomplete: "current-password",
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
  text: { title: string; hint: string; label: string; type: string; autocomplete: string },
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
    dialog.append(title, hint, input, row);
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
