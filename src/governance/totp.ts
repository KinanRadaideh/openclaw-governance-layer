// Time-based one-time passwords for governance sign-in (OWASP Secure Coding Practices AM-34:
// multi-factor authentication for high-value accounts; added 2026-12-09).
//
// RFC 6238 with the parameters every authenticator app defaults to: HMAC-SHA1, six digits, a
// thirty-second step. Built on `node:crypto` rather than a package, because the algorithm is a
// dozen lines and the project adds no dependency it can avoid (Requirement 9's open-source-only
// rule is met either way; the smaller surface is the reason).
//
// A code is accepted one step either side of now, the usual allowance for clock drift, and a
// code already used is refused for as long as it could otherwise be replayed (`lastUsedStep`).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const STEP_SECONDS = 30;
const DIGITS = 6;
const DRIFT_STEPS = 1;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32[(value << (5 - bits)) & 31];
  }
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.replaceAll(/[\s=-]/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) {
      throw new Error("invalid base32");
    }
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new 160-bit secret, base32-encoded as authenticator apps expect. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpStep(nowMs = Date.now()): number {
  return Math.floor(nowMs / 1000 / STEP_SECONDS);
}

/** The code for one time step (RFC 4226 dynamic truncation). */
export function totpCode(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    (digest[offset + 1]! << 16) |
    (digest[offset + 2]! << 8) |
    digest[offset + 3]!;
  return String(binary % 10 ** DIGITS).padStart(DIGITS, "0");
}

/**
 * The step a submitted code matches, within the drift allowance and after `lastUsedStep`, or
 * `undefined`. Compared in constant time.
 */
export function matchTotp(
  secret: string,
  code: string,
  opts: { nowMs?: number; lastUsedStep?: number } = {},
): number | undefined {
  const submitted = code.replaceAll(/\s/g, "");
  if (!/^\d{6}$/.test(submitted)) {
    return undefined;
  }
  const current = totpStep(opts.nowMs);
  for (let delta = -DRIFT_STEPS; delta <= DRIFT_STEPS; delta++) {
    const step = current + delta;
    if (opts.lastUsedStep !== undefined && step <= opts.lastUsedStep) {
      continue;
    }
    const expected = Buffer.from(totpCode(secret, step));
    if (timingSafeEqual(expected, Buffer.from(submitted))) {
      return step;
    }
  }
  return undefined;
}

/** The `otpauth://` address an authenticator app reads (typed in, or as a QR code elsewhere). */
export function totpUri(
  secret: string,
  accountName: string,
  issuer = "OpenClaw Governance",
): string {
  const label = encodeURIComponent(`${issuer}:${accountName}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}
