// OWASP SCP AM-33 (2026-12-09): a critical request refused for re-authentication asks for the
// password, sends it, and retries once; a wrong password asks again with the reason (2026-12-13);
// anything else passes straight through.
import { describe, expect, it, vi } from "vitest";
import { GovernanceApiError } from "./api.errors.ts";
import { promptForPassword, withReauthentication, withSecondFactor } from "./reauth-prompt.ts";

function reauthRequired(): GovernanceApiError {
  const err = new GovernanceApiError("Enter your password again to confirm this change.", 403);
  err.errorType = "reauth_required";
  return err;
}

describe("withReauthentication", () => {
  it("asks, re-authenticates, and retries once", async () => {
    const attempt = vi.fn().mockRejectedValueOnce(reauthRequired()).mockResolvedValueOnce("done");
    const reauth = vi.fn().mockResolvedValue({ ok: true });
    const prompt = vi.fn().mockResolvedValue("secret");
    await expect(withReauthentication(attempt, reauth, prompt)).resolves.toBe("done");
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(reauth).toHaveBeenCalledWith("secret");
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it("rethrows the original refusal when the prompt is cancelled", async () => {
    const refusal = reauthRequired();
    const attempt = vi.fn().mockRejectedValue(refusal);
    const reauth = vi.fn();
    await expect(withReauthentication(attempt, reauth, async () => null)).rejects.toBe(refusal);
    expect(reauth).not.toHaveBeenCalled();
  });

  it("does not ask for any other refusal", async () => {
    const other = new GovernanceApiError("no", 403);
    const prompt = vi.fn();
    await expect(withReauthentication(() => Promise.reject(other), vi.fn(), prompt)).rejects.toBe(
      other,
    );
    expect(prompt).not.toHaveBeenCalled();
  });

  it("a wrong password surfaces the re-authentication refusal", async () => {
    const wrong = new GovernanceApiError("Your password is incorrect.", 403);
    const attempt = vi.fn().mockRejectedValue(reauthRequired());
    await expect(
      withReauthentication(
        attempt,
        () => Promise.reject(wrong),
        async () => "bad",
      ),
    ).rejects.toBe(wrong);
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("a wrong password asks again with the server's message, then the right one carries on", async () => {
    // OWASP row 1.7 on the VPS (2026-12-13): the dialog closed on a wrong password and the page
    // jumped to its top; now the dialog asks again and says why.
    const wrong = new GovernanceApiError("Your password is incorrect.", 403);
    wrong.errorType = "reauth_failed";
    const attempt = vi.fn().mockRejectedValueOnce(reauthRequired()).mockResolvedValueOnce("done");
    const reauth = vi.fn().mockRejectedValueOnce(wrong).mockResolvedValueOnce({ ok: true });
    const prompt = vi.fn().mockResolvedValueOnce("bad").mockResolvedValueOnce("good");
    await expect(withReauthentication(attempt, reauth, prompt)).resolves.toBe("done");
    expect(prompt).toHaveBeenNthCalledWith(1, undefined);
    expect(prompt).toHaveBeenNthCalledWith(2, "Your password is incorrect.");
    expect(reauth).toHaveBeenNthCalledWith(2, "good");
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it("a cancel after a wrong password rethrows the original refusal", async () => {
    const refusal = reauthRequired();
    const wrong = new GovernanceApiError("Your password is incorrect.", 403);
    wrong.errorType = "reauth_failed";
    const prompt = vi.fn().mockResolvedValueOnce("bad").mockResolvedValueOnce(null);
    await expect(
      withReauthentication(
        () => Promise.reject(refusal),
        () => Promise.reject(wrong),
        prompt,
      ),
    ).rejects.toBe(refusal);
  });

  it("the lockout ends the asking", async () => {
    const wrong = new GovernanceApiError("Your password is incorrect.", 403);
    wrong.errorType = "reauth_failed";
    const locked = new GovernanceApiError("Too many failed login attempts.", 429);
    const reauth = vi.fn().mockRejectedValueOnce(wrong).mockRejectedValueOnce(locked);
    const prompt = vi.fn().mockResolvedValue("bad");
    await expect(
      withReauthentication(() => Promise.reject(reauthRequired()), reauth, prompt),
    ).rejects.toBe(locked);
    expect(prompt).toHaveBeenCalledTimes(2);
  });
});

describe("promptForPassword", () => {
  it("shows the previous answer's error inside the dialog", async () => {
    const asked = promptForPassword(document, "Your password is incorrect.");
    const dialog = document.querySelector(".governance-reauth-dialog");
    expect(dialog).not.toBeNull();
    expect(dialog!.querySelector("[role=alert]")?.textContent).toBe("Your password is incorrect.");
    const cancel = dialog!.querySelector<HTMLButtonElement>("button.btn:not(.primary)");
    expect(cancel).not.toBeNull();
    cancel!.click();
    await expect(asked).resolves.toBeNull();
  });
});

describe("withSecondFactor", () => {
  const mfaRequired = () => {
    const err = new GovernanceApiError("Enter the code from your authenticator app.", 401, true);
    err.errorType = "mfa_required";
    return err;
  };

  it("signs in without a code when none is asked for", async () => {
    const attempt = vi.fn().mockResolvedValue("signed-in");
    const prompt = vi.fn();
    await expect(withSecondFactor(attempt, prompt)).resolves.toBe("signed-in");
    expect(attempt).toHaveBeenCalledWith();
    expect(prompt).not.toHaveBeenCalled();
  });

  it("asks for the code and tries once more with it", async () => {
    const attempt = vi.fn().mockRejectedValueOnce(mfaRequired()).mockResolvedValueOnce("signed-in");
    await expect(withSecondFactor(attempt, async () => "123456")).resolves.toBe("signed-in");
    expect(attempt).toHaveBeenLastCalledWith("123456");
  });

  it("rethrows when the prompt is cancelled", async () => {
    const required = mfaRequired();
    await expect(
      withSecondFactor(
        () => Promise.reject(required),
        async () => null,
      ),
    ).rejects.toBe(required);
  });
});
