// OWASP SCP AM-16 / AM-17 (2026-12-09): the password rules, each refusing what it names and
// nothing a reasonable password would trip.
import { describe, expect, it } from "vitest";
import { PasswordTooShortError } from "./account-file.js";
import {
  assertPasswordAcceptable,
  MAX_PASSWORD_LENGTH,
  PasswordRejectedError,
} from "./password-policy.js";

const refused = (password: string, username?: string) => {
  try {
    assertPasswordAcceptable(password, username);
    return undefined;
  } catch (err) {
    return err as Error;
  }
};

describe("assertPasswordAcceptable", () => {
  it("keeps the 8-character minimum and its existing error", () => {
    expect(refused("Ab3$xyz")).toBeInstanceOf(PasswordTooShortError);
  });

  it("refuses a password past the maximum length", () => {
    const err = refused("Zq8!".repeat(MAX_PASSWORD_LENGTH / 4 + 1));
    expect(err).toBeInstanceOf(PasswordRejectedError);
    expect(err?.message).toContain(`at most ${MAX_PASSWORD_LENGTH}`);
  });

  it.each(["password", "PASSWORD", "Password123", "12345678", "qwerty123", "iloveyou"])(
    "refuses the common password %s whatever its case",
    (pw) => {
      expect(refused(pw)?.message).toContain("most commonly used");
    },
  );

  it.each(["aaaaaaaa", "ZZZZZZZZZZ"])("refuses one character repeated: %s", (pw) => {
    expect(refused(pw)?.message).toContain("one character repeated");
  });

  it.each(["abcdefghi", "hgfedcba", "23456789", "asdfghjkl"])(
    "refuses a straight run: %s",
    (pw) => {
      expect(refused(pw)).toBeInstanceOf(PasswordRejectedError);
    },
  );

  it("refuses a password containing the account name, folded like account lookup", () => {
    expect(refused("Kinan-2026-pass", "kinan")?.message).toContain("account name");
    expect(refused("xxＫＩＮＡＮxx99", "Kinan")?.message).toContain("account name");
  });

  it("does not apply the account-name rule to names shorter than three characters", () => {
    expect(refused("ab-Tide-Lamp-93", "ab")).toBeUndefined();
  });

  it("refuses passwords built on the product name", () => {
    expect(refused("Open-Claw-2026!")?.message).toContain("product's name");
  });

  it.each(["Tide-Lamp-Orbit-93", "correct horse battery staple", "Zq8!vN2#pL", "mañana-río-42"])(
    "accepts a reasonable password: %s",
    (pw) => {
      expect(refused(pw, "alice")).toBeUndefined();
    },
  );
});
