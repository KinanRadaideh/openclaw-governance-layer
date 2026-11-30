// This browser's memory of the ledger's signing key, and its own check of the next one (T89).
//
// The server signs, at the end of each signing period, how far the ledger had
// got, hands over to the next period's key and destroys the old one
// (`src/governance/ledger-signing.ts`). A history rebuilt from nothing, with new
// keys for every period, is consistent with itself; only a key remembered
// somewhere else can tell it from the original. This browser is one such place.
//
// **Trust on first use.** The first time this browser sees the installation it
// keeps the running period's public key. On every later visit the server sends
// the handovers from that key to today's, and **this module verifies them**:
// the remembered key must be the one the lineage names for its period, each
// later period must be signed over by the one before, and the head the server
// hands across must be signed by the key the lineage ends at.
//
// **What it is worth, said plainly.** This code is served by the server it
// checks. Somebody in full control of that server can serve a page without it,
// so the browser's check catches a rewrite by anyone who did not also replace
// the dashboard, and proves nothing against one who did. The checker that does
// not come from the server is `scripts/verify-ledger.mjs`, which keeps the same
// kind of memory in a file of its own.
//
// **Signatures need a secure context.** Ed25519 here uses the browser's own
// SHA-512, which exists only over HTTPS or on localhost. Without it the check
// falls back to comparing the remembered key with the lineage, which catches a
// lineage that names a different key and cannot catch one that forges the
// handovers after it; `checked` says which was done.
import { verifyAsync } from "@noble/ed25519";
import type {
  GovernanceSignedLedgerHead,
  GovernanceSigningAnchor,
  GovernanceSigningLineageRecord,
  GovernanceSigningWitness,
} from "./api.ledger.ts";

/** One key per browser profile and origin, as the witness receipt has. */
export const SIGNING_ANCHOR_STORAGE_KEY = "openclaw.governance.ledgerSigningAnchor";

const LINEAGE_LABEL = "openclaw-ledger-lineage/v1";
const HEAD_LABEL = "openclaw-ledger-head/v1";
const HEX_64 = /^[0-9a-f]{64}$/;

export type SigningLineageVerdict =
  /** Nothing was remembered; the running key is now. */
  | { status: "first" }
  /** The lineage runs unbroken from the remembered key to the running one. */
  | { status: "continues"; checked: "signatures" | "keys-only" }
  /** It does not. `reason` is a fixed word the notice turns into a sentence. */
  | {
      status: "broken";
      reason: "rolled-back" | "different-key" | "handover" | "not-current" | "head";
      /** The period at which the run from the remembered key stops. */
      period: number;
    };

export function readSigningAnchor(): GovernanceSigningAnchor | undefined {
  try {
    const raw = window.localStorage.getItem(SIGNING_ANCHOR_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<GovernanceSigningAnchor>) : undefined;
    if (
      !parsed ||
      typeof parsed.period !== "number" ||
      !Number.isInteger(parsed.period) ||
      parsed.period < 1 ||
      typeof parsed.publicKey !== "string" ||
      !HEX_64.test(parsed.publicKey) ||
      typeof parsed.keyReceipt !== "string"
    ) {
      return undefined;
    }
    return {
      period: parsed.period,
      publicKey: parsed.publicKey,
      keyReceipt: parsed.keyReceipt,
      seenAt: typeof parsed.seenAt === "string" ? parsed.seenAt : "",
    };
  } catch {
    return undefined;
  }
}

export function writeSigningAnchor(anchor: GovernanceSigningAnchor): void {
  try {
    window.localStorage.setItem(SIGNING_ANCHOR_STORAGE_KEY, JSON.stringify(anchor));
  } catch {
    // Storage unavailable: this browser remembers nothing, which is not an error.
  }
}

/** The running period as an anchor to keep. */
export function anchorFrom(
  signing: GovernanceSigningWitness,
  now = new Date(),
): GovernanceSigningAnchor {
  return {
    period: signing.period,
    publicKey: signing.publicKey,
    keyReceipt: signing.keyReceipt,
    seenAt: now.toISOString(),
  };
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function lineageMessage(record: GovernanceSigningLineageRecord, previousPublicKey: string): string {
  return `${LINEAGE_LABEL}\n${record.period}\n${record.publicKey}\n${record.startedAt}\n${previousPublicKey}`;
}

function headMessage(head: GovernanceSignedLedgerHead): string {
  return `${HEAD_LABEL}\n${head.groupId}\n${head.period}\n${head.seq}\n${head.hash}\n${head.signedAt}\n${head.kind}`;
}

/** Verifies one signature. Injected so a test can stand in for a browser without SHA-512. */
export type SignatureVerifier = (
  message: string,
  signature: string,
  publicKey: string,
) => Promise<boolean>;

/** `null` when this context cannot verify a signature at all (no `crypto.subtle`). */
export function browserSignatureVerifier(): SignatureVerifier | null {
  if (typeof globalThis.crypto?.subtle?.digest !== "function") {
    return null;
  }
  return async (message, signature, publicKey) => {
    if (!/^[0-9a-f]{128}$/.test(signature) || !HEX_64.test(publicKey)) {
      return false;
    }
    try {
      return await verifyAsync(
        hexToBytes(signature),
        new TextEncoder().encode(message),
        hexToBytes(publicKey),
      );
    } catch {
      return false;
    }
  };
}

/**
 * Whether the lineage the server sent continues from the key this browser remembers.
 *
 * Decides nothing about what to store or show; the controller does that.
 */
export async function checkSigningLineage(
  anchor: GovernanceSigningAnchor | undefined,
  signing: GovernanceSigningWitness,
  verifier: SignatureVerifier | null = browserSignatureVerifier(),
): Promise<SigningLineageVerdict> {
  if (!anchor) {
    return { status: "first" };
  }
  if (anchor.period > signing.period) {
    return { status: "broken", reason: "rolled-back", period: anchor.period };
  }
  const lineage = signing.lineage.toSorted((a, b) => a.period - b.period);
  const start = lineage.find((record) => record.period === anchor.period);
  if (!start || start.publicKey !== anchor.publicKey) {
    return { status: "broken", reason: "different-key", period: anchor.period };
  }
  let previous = start;
  for (let period = anchor.period + 1; period <= signing.period; period += 1) {
    const matches = lineage.filter((record) => record.period === period);
    const record = matches[0];
    if (matches.length !== 1 || !record?.handover) {
      // Missing, named twice, or begun with no handover: the run stops here.
      return { status: "broken", reason: "handover", period };
    }
    if (
      verifier &&
      !(await verifier(
        lineageMessage(record, previous.publicKey),
        record.handover,
        previous.publicKey,
      ))
    ) {
      return { status: "broken", reason: "handover", period };
    }
    previous = record;
  }
  if (previous.publicKey !== signing.publicKey) {
    return { status: "broken", reason: "not-current", period: signing.period };
  }
  // The server must hold the private half of the key the lineage ends at: the
  // head it hands across is signed with it. Public records alone can be copied.
  if (signing.head) {
    if (
      signing.head.period !== signing.period ||
      (verifier &&
        !(await verifier(headMessage(signing.head), signing.head.signature, signing.publicKey)))
    ) {
      return { status: "broken", reason: "head", period: signing.period };
    }
  }
  return { status: "continues", checked: verifier ? "signatures" : "keys-only" };
}
