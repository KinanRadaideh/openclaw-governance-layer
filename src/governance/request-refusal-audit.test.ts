// OWASP SCP EL-15 and EL-17 (2026-12-09): refused requests reach the ledger, once each per
// window, within a cap whose overflow is counted.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADMIN_ACTIONS, UNAUTHENTICATED_ACTOR } from "./admin-audit.js";
import { tailLedger } from "./audit-ledger.js";
import { resetLedgerKeyCacheForTests } from "./ledger-key.js";
import { INSTALLATION_LEDGER_GROUP } from "./paths.js";
import {
  auditRefusedRequest,
  MAX_REFUSAL_ENTRIES_PER_WINDOW,
  REFUSAL_WINDOW_MS,
  resetRefusalAuditForTests,
} from "./request-refusal-audit.js";
import { seedGroupWithAgents } from "./test-group.js";

let dir: string;
let group: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-refusal-audit-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  group = await seedGroupWithAgents([]);
  resetLedgerKeyCacheForTests();
  resetRefusalAuditForTests();
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  resetLedgerKeyCacheForTests();
  resetRefusalAuditForTests();
  await rm(dir, { recursive: true, force: true });
});

const entries = async (groupId: string, action: string) =>
  (await tailLedger(groupId, 5000)).filter((e) => e.toolName === action);

describe("auditRefusedRequest", () => {
  it("records a 403 in the account's organisation, naming the account and tier", async () => {
    await auditRefusedRequest({
      kind: "access",
      request: "GET users",
      status: 403,
      detail: "Requires the root role",
      actor: { name: "alice", role: "administrator", groupId: group, userId: "u-1" },
    });
    const [entry] = await entries(group, ADMIN_ACTIONS.requestForbidden);
    expect(entry?.resource).toBe("GET users refused, not permitted (403): Requires the root role");
    expect(entry?.actor).toBe("alice");
    expect(entry?.actorRole).toBe("administrator");
    expect(entry?.decision).toBe("deny");
  });

  it("records an anonymous invalid request in the installation trail", async () => {
    await auditRefusedRequest({ kind: "validation", request: "POST kill", status: 415 });
    const [entry] = await entries(INSTALLATION_LEDGER_GROUP, ADMIN_ACTIONS.requestInvalid);
    expect(entry?.actor).toBe(UNAUTHENTICATED_ACTOR);
    expect(entry?.resource).toContain("POST kill refused, invalid request (415)");
  });

  it("records the same refusal once per window, and again in the next", async () => {
    const now = Date.now();
    const refusal = { kind: "access" as const, request: "GET users", status: 403 };
    for (let i = 0; i < 10; i++) {
      await auditRefusedRequest(refusal, now);
    }
    expect(await entries(INSTALLATION_LEDGER_GROUP, ADMIN_ACTIONS.requestForbidden)).toHaveLength(
      1,
    );
    await auditRefusedRequest(refusal, now + REFUSAL_WINDOW_MS + 1);
    expect(await entries(INSTALLATION_LEDGER_GROUP, ADMIN_ACTIONS.requestForbidden)).toHaveLength(
      2,
    );
  });

  it("caps distinct refusals and writes the overflow as one count", async () => {
    const now = Date.now();
    for (let i = 0; i < MAX_REFUSAL_ENTRIES_PER_WINDOW + 4; i++) {
      await auditRefusedRequest({ kind: "validation", request: `POST r${i}`, status: 400 }, now);
    }
    expect(await entries(INSTALLATION_LEDGER_GROUP, ADMIN_ACTIONS.requestInvalid)).toHaveLength(
      MAX_REFUSAL_ENTRIES_PER_WINDOW,
    );
    await auditRefusedRequest(
      { kind: "validation", request: "POST later", status: 400 },
      now + REFUSAL_WINDOW_MS + 1,
    );
    const [summary] = await entries(INSTALLATION_LEDGER_GROUP, ADMIN_ACTIONS.requestRefused);
    expect(summary?.resource).toMatch(/^4 further refused request\(s\)/);
  });

  it("collapses whitespace and bounds the detail", async () => {
    await auditRefusedRequest({
      kind: "validation",
      request: "POST x",
      status: 400,
      detail: `a\n\n${"b".repeat(1000)}`,
    });
    const [entry] = await entries(INSTALLATION_LEDGER_GROUP, ADMIN_ACTIONS.requestInvalid);
    expect(entry?.resource).not.toContain("\n");
    expect(entry!.resource.length).toBeLessThan(400);
  });
});
