// OWASP SCP AM-33 (2026-12-09): a critical request refused for re-authentication asks for the
// password once, sends it, and retries once; anything else passes straight through.
import { describe, expect, it, vi } from "vitest";
import { GovernanceApiError } from "./api.errors.ts";
import { withReauthentication, withSecondFactor } from "./reauth-prompt.ts";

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
