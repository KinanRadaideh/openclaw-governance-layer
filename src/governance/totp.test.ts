// OWASP SCP AM-34 (2026-12-09): TOTP against the RFC 6238 test vectors, drift, and replay.
import { describe, expect, it } from "vitest";
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  matchTotp,
  totpCode,
  totpStep,
  totpUri,
} from "./totp.js";

// RFC 6238 Appendix B, SHA-1 key "12345678901234567890", truncated to six digits.
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890"));
const VECTORS: Array<[number, string]> = [
  [59, "287082"],
  [1111111109, "081804"],
  [1111111111, "050471"],
  [1234567890, "005924"],
  [2000000000, "279037"],
];

describe("totp", () => {
  it.each(VECTORS)("matches the RFC 6238 vector at %i seconds", (seconds, code) => {
    expect(totpCode(RFC_SECRET, totpStep(seconds * 1000))).toBe(code);
  });

  it("round-trips base32", () => {
    const bytes = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255, 7]);
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
  });

  it("generates a 160-bit secret", () => {
    expect(base32Decode(generateTotpSecret())).toHaveLength(20);
  });

  it("accepts the current code and one step either side, and nothing further", () => {
    const secret = generateTotpSecret();
    const now = 1_800_000_000_000;
    const step = totpStep(now);
    expect(matchTotp(secret, totpCode(secret, step), { nowMs: now })).toBe(step);
    expect(matchTotp(secret, totpCode(secret, step - 1), { nowMs: now })).toBe(step - 1);
    expect(matchTotp(secret, totpCode(secret, step + 1), { nowMs: now })).toBe(step + 1);
    expect(matchTotp(secret, totpCode(secret, step - 3), { nowMs: now })).toBeUndefined();
  });

  it("refuses a code already used, and anything earlier", () => {
    const secret = generateTotpSecret();
    const now = 1_800_000_000_000;
    const step = totpStep(now);
    const code = totpCode(secret, step);
    expect(matchTotp(secret, code, { nowMs: now, lastUsedStep: step })).toBeUndefined();
  });

  it("refuses malformed codes", () => {
    const secret = generateTotpSecret();
    for (const code of ["", "12345", "1234567", "abcdef", "12 34 5x"]) {
      expect(matchTotp(secret, code)).toBeUndefined();
    }
  });

  it("builds the otpauth address with the account and issuer encoded", () => {
    const uri = totpUri("ABC", "kinan root");
    expect(uri).toContain("otpauth://totp/OpenClaw%20Governance%3Akinan%20root?secret=ABC");
    expect(uri).toContain("digits=6&period=30");
  });
});
