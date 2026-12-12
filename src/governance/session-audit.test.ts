// OWASP SCP EL-19 (2026-12-09): a request presenting a session the server no longer honours is
// recorded, once per token per window, within a cap, and never with the token itself.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADMIN_ACTIONS, UNAUTHENTICATED_ACTOR } from "./admin-audit.js";
import { tailLedger, verifyLedgerChain, type LedgerEntry } from "./audit-ledger.js";
import { resetLedgerKeyCacheForTests } from "./ledger-key.js";
import { INSTALLATION_LEDGER_GROUP } from "./paths.js";
import {
  auditRejectedSession,
  MAX_SESSION_REJECTION_ENTRIES_PER_WINDOW,
  resetSessionAuditForTests,
  SESSION_REJECTION_WINDOW_MS,
} from "./session-audit.js";
import { seedGroupWithAgents } from "./test-group.js";

let dir: string;
let group: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-session-audit-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  group = await seedGroupWithAgents([]);
  resetLedgerKeyCacheForTests();
  resetSessionAuditForTests();
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  resetLedgerKeyCacheForTests();
  resetSessionAuditForTests();
  await rm(dir, { recursive: true, force: true });
});

async function rejected(groupId: string): Promise<LedgerEntry[]> {
  return (await tailLedger(groupId, 5000)).filter(
    (entry) => entry.toolName === ADMIN_ACTIONS.authSessionRejected,
  );
}

const TOKEN = "a".repeat(64);

describe("refused sessions reach the ledger", () => {
  it("records an idle session in the account's organisation, naming the account and not the token", async () => {
    await auditRejectedSession(TOKEN, {
      reason: "idle",
      userId: "u-1",
      username: "alice",
      groupId: group,
    });
    const [entry] = await rejected(group);
    expect(entry?.resource).toContain('session for "alice" refused: ended after inactivity');
    expect(entry?.ruleId).toBe("u-1");
    expect(entry?.actor).toBe(UNAUTHENTICATED_ACTOR);
    expect(entry?.decision).toBe("deny");
    expect(JSON.stringify(entry)).not.toContain(TOKEN);
  });

  it("records an unknown token in the installation trail", async () => {
    await auditRejectedSession(TOKEN, { reason: "unknown" });
    const entries = await rejected(INSTALLATION_LEDGER_GROUP);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.resource).toContain("unrecognized session token refused");
  });

  it("states each reason distinctly", async () => {
    const base = { userId: "u-1", username: "alice", groupId: group };
    await auditRejectedSession("t1", { ...base, reason: "expired" });
    await auditRejectedSession("t2", { ...base, reason: "replaced" });
    const texts = (await rejected(group)).map((entry) => entry.resource);
    expect(texts.some((t) => t.includes("past its 12-hour limit"))).toBe(true);
    expect(texts.some((t) => t.includes("ended by a later sign-in"))).toBe(true);
  });
});

describe("the record is bounded", () => {
  it("records one token once per window, however often it is presented", async () => {
    for (let i = 0; i < 20; i++) {
      await auditRejectedSession(TOKEN, { reason: "unknown" });
    }
    expect(await rejected(INSTALLATION_LEDGER_GROUP)).toHaveLength(1);
  });

  it("records the same token again in a later window", async () => {
    const now = Date.now();
    await auditRejectedSession(TOKEN, { reason: "unknown" }, now);
    await auditRejectedSession(TOKEN, { reason: "unknown" }, now + SESSION_REJECTION_WINDOW_MS + 1);
    expect(await rejected(INSTALLATION_LEDGER_GROUP)).toHaveLength(2);
  });

  it("caps distinct tokens per window and writes the overflow as one count", async () => {
    const now = Date.now();
    const total = MAX_SESSION_REJECTION_ENTRIES_PER_WINDOW + 7;
    for (let i = 0; i < total; i++) {
      await auditRejectedSession(`token-${i}`, { reason: "unknown" }, now);
    }
    expect(await rejected(INSTALLATION_LEDGER_GROUP)).toHaveLength(
      MAX_SESSION_REJECTION_ENTRIES_PER_WINDOW,
    );
    // The next window's first refusal flushes the count first.
    await auditRejectedSession(
      "later",
      { reason: "unknown" },
      now + SESSION_REJECTION_WINDOW_MS + 1,
    );
    const entries = await rejected(INSTALLATION_LEDGER_GROUP);
    expect(entries.some((e) => e.resource.startsWith("7 further refused session token(s)"))).toBe(
      true,
    );
    expect((await verifyLedgerChain(INSTALLATION_LEDGER_GROUP)).ok).toBe(true);
  });
});
