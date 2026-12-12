import { MIN_PASSWORD_LENGTH, PasswordTooShortError } from "./account-file.js";
// What a governance password must be (OWASP Secure Coding Practices AM-16 and AM-17;
// added 2026-12-09).
//
// Before this, length was the only rule, so `password`, `12345678` and a password equal to the
// account's own name were all accepted. The rules below follow the current guidance the checklist
// defers to ("complexity requirements established by policy"): OWASP ASVS and NIST SP 800-63B ask
// for a minimum length, a check against commonly used and context-specific passwords, and no
// composition rules (no "one capital, one digit, one symbol"), because those push people toward
// predictable patterns without adding strength. So:
//
//   - at least 8 characters (unchanged) and at most 1,024, which bounds the hashing work one
//     request can cause;
//   - not one of the most common passwords, compared without case;
//   - not the account name, and not containing it;
//   - not one character repeated, and not a straight run such as `abcdefgh` or `12345678`;
//   - not built on the product's own name.
//
// Every rule says which one failed, in words the person can act on. Saying why a chosen password
// was refused discloses nothing: the person refused is the one choosing it.
import { canonicalAccountName } from "./account-name.js";

export const MAX_PASSWORD_LENGTH = 1024;

/** A password refused by a rule other than the minimum length. */
export class PasswordRejectedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "PasswordRejectedError";
  }
}

/**
 * Commonly used passwords of eight characters or more (the shorter ones already fail on length),
 * lower-cased. Drawn from the published breach-frequency lists; small on purpose, since the
 * point is the passwords people actually try first.
 */
const COMMON_PASSWORDS: ReadonlySet<string> = new Set([
  "password",
  "password1",
  "password12",
  "password123",
  "password1234",
  "password!",
  "passw0rd",
  "p@ssw0rd",
  "p@ssword",
  "12345678",
  "123456789",
  "1234567890",
  "0123456789",
  "87654321",
  "987654321",
  "11111111",
  "00000000",
  "12341234",
  "11223344",
  "qwertyui",
  "qwertyuiop",
  "qwerty123",
  "qwerty12",
  "1q2w3e4r",
  "1q2w3e4r5t",
  "1qaz2wsx",
  "zaq12wsx",
  "asdfghjkl",
  "asdfasdf",
  "zxcvbnm1",
  "iloveyou",
  "iloveyou1",
  "sunshine",
  "princess",
  "football",
  "baseball",
  "superman",
  "starwars",
  "whatever",
  "trustno1",
  "letmein1",
  "welcome1",
  "welcome123",
  "changeme",
  "changeme1",
  "computer",
  "internet",
  "admin123",
  "administrator",
  "rootroot",
  "root1234",
  "toor1234",
  "test1234",
  "testtest",
  "qazwsxedc",
  "michael1",
  "jennifer",
  "charlie1",
  "abc12345",
  "abcd1234",
  "aa123456",
  "a1b2c3d4",
  "secret123",
  "master123",
  "dragon12",
  "monkey12",
  "shadow12",
  "default1",
  "password2026",
  "spring2026",
  "summer2026",
  "winter2026",
]);

/** Words a password for this product must not be built on (ASVS: context-specific words). */
const CONTEXT_WORDS = ["openclaw", "governance"];

const ALPHABET_RUN = "abcdefghijklmnopqrstuvwxyz";
const DIGIT_RUN = "01234567890";
const KEYBOARD_RUN = "qwertyuiopasdfghjklzxcvbnm";

function isStraightRun(lower: string): boolean {
  for (const run of [ALPHABET_RUN, DIGIT_RUN, KEYBOARD_RUN]) {
    // The runs are ASCII constants, so splitting by code unit is exact.
    const reversed = run.split("").toReversed().join("");
    if (run.includes(lower) || reversed.includes(lower)) {
      return true;
    }
  }
  return false;
}

/**
 * Throws when `password` may not be used for the account named `username`: `PasswordTooShortError`
 * for the length minimum (the error callers already handle), `PasswordRejectedError` otherwise.
 */
export function assertPasswordAcceptable(password: string, username?: string): void {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new PasswordTooShortError();
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw new PasswordRejectedError(`password must be at most ${MAX_PASSWORD_LENGTH} characters`);
  }
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) {
    throw new PasswordRejectedError(
      "password is one of the most commonly used passwords; choose another",
    );
  }
  if (new Set(lower).size === 1) {
    throw new PasswordRejectedError("password must not be one character repeated");
  }
  if (isStraightRun(lower)) {
    throw new PasswordRejectedError(
      "password must not be a straight run of letters, digits or keys (such as abcdefgh or 12345678)",
    );
  }
  const name = username ? canonicalAccountName(username) : "";
  if (name.length >= 3 && canonicalAccountName(password).includes(name)) {
    throw new PasswordRejectedError("password must not contain the account name");
  }
  if (CONTEXT_WORDS.some((word) => lower.replaceAll(/[^a-z]/g, "").includes(word))) {
    throw new PasswordRejectedError("password must not be built on the product's name");
  }
}
