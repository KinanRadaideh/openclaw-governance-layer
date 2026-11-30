// T73 over HTTP: the witness round trip a dashboard makes, the alerts an
// Administrator is shown, and Root's acknowledgement, through the real router.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendLedgerEntry, resetLedgerCursorForTests } from "../governance/audit-ledger.js";
import { resetLedgerAlertIndexForTests } from "../governance/ledger-alerts.js";
import { resetLedgerKeyCacheForTests } from "../governance/ledger-key.js";
import {
  ensureLedgerSigning,
  resetLedgerSigningForTests,
  setLedgerSigningPeriodMsForTests,
} from "../governance/ledger-signing.js";
import { ledgerCheckpointFilePath, ledgerFilePath } from "../governance/paths.js";
import type { GovernanceRole } from "../governance/roles.js";
import type { GovernanceSession } from "../governance/session-tokens.js";
import { seedGroupWithAgents } from "../governance/test-group.js";
import { handleGovernanceApiRequest } from "./governance-dashboard-api.js";

let dir: string;
let GROUP: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-integrity-routes-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  GROUP = await seedGroupWithAgents(["agent-a"]);
  resetLedgerKeyCacheForTests();
  resetLedgerCursorForTests();
  resetLedgerAlertIndexForTests();
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  resetLedgerKeyCacheForTests();
  resetLedgerCursorForTests();
  resetLedgerAlertIndexForTests();
  await rm(dir, { recursive: true, force: true });
});

function session(role: GovernanceRole): GovernanceSession {
  return {
    token: `token-${role}`,
    userId: `id-${role}`,
    username: `${role}1`,
    role,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    assignedAgents: ["agent-a"],
    groupId: GROUP,
  };
}

async function call(
  method: "GET" | "POST",
  route: string,
  actor: GovernanceSession,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const path = `/control-ui/governance/${route}`;
  const req = Readable.from(
    body === undefined ? [] : [JSON.stringify(body)],
  ) as unknown as IncomingMessage;
  Object.assign(req, {
    method,
    url: path,
    headers: body === undefined ? {} : { "content-type": "application/json" },
  });
  let status = 0;
  let text = "";
  const res = {
    statusCode: 200,
    setHeader() {},
    getHeader() {
      return undefined;
    },
    writeHead(code: number) {
      status = code;
      return this;
    },
    end(chunk?: unknown) {
      if (typeof chunk === "string") {
        text += chunk;
      } else if (chunk instanceof Uint8Array) {
        text += Buffer.from(chunk).toString("utf8");
      }
      return this;
    },
  } as unknown as ServerResponse;
  expect(await handleGovernanceApiRequest(req, res, path, actor)).toBe(true);
  return {
    status: status || (res as { statusCode: number }).statusCode,
    body: text ? JSON.parse(text) : undefined,
  };
}

async function append(resource: string): Promise<void> {
  await appendLedgerEntry(GROUP, {
    agentId: "agent-a",
    toolName: "exec",
    resourceKind: "command",
    resource,
    ruleId: "default-deny",
    decision: "deny",
  });
}

async function lines(): Promise<string[]> {
  return (await readFile(ledgerFilePath(GROUP), "utf8")).split("\n").filter(Boolean);
}

describe("the witness round trip", () => {
  it("hands a Viewer the head and its receipt, and accepts it back as consistent", async () => {
    await append("one");
    const first = await call("POST", "integrity/witness", session("viewer"), {});
    expect(first.status).toBe(200);
    expect(first.body.status).toBe("none");
    expect(first.body.head).toMatchObject({ groupId: GROUP, seq: 1 });
    expect(first.body.head.receipt).toMatch(/^[0-9a-f]{64}$/);
    await append("two");
    const second = await call("POST", "integrity/witness", session("viewer"), {
      receipt: first.body.head,
    });
    expect(second.body).toMatchObject({ status: "consistent", head: { seq: 2 } });
  });

  it("answers null while the ledger is empty, and ignores a receipt that is not one", async () => {
    const answer = await call("POST", "integrity/witness", session("viewer"), {
      receipt: { groupId: GROUP, seq: "1" },
    });
    // T89 added the signing half beside these two; it is asserted in its own tests below.
    expect(answer.body).toMatchObject({ status: "none", head: null });
    expect(answer.body.signing.head).toBeNull();
  });

  it("records a contradiction a Viewer's browser proves, and raises it for Administrators", async () => {
    await append("one");
    await append("two");
    const held = (await call("POST", "integrity/witness", session("viewer"), {})).body.head;
    // Cut and rewind the checkpoint, so only the witness can tell.
    const [first] = await lines();
    await writeFile(ledgerFilePath(GROUP), `${first}\n`);
    const checkpoints = JSON.parse(await readFile(ledgerCheckpointFilePath(), "utf8"));
    const kept = JSON.parse(first as string);
    checkpoints[GROUP] = { seq: kept.seq, hash: kept.hash, updatedAt: new Date().toISOString() };
    await writeFile(ledgerCheckpointFilePath(), JSON.stringify(checkpoints));
    resetLedgerCursorForTests();

    const answer = await call("POST", "integrity/witness", session("viewer"), { receipt: held });
    expect(answer.body.status).toBe("contradicted");
    expect(answer.body.alertSeq).toBe(2);

    const alerts = await call("GET", "integrity/alerts", session("administrator"));
    expect(alerts.body.alerts).toEqual([
      expect.objectContaining({ seq: 2, summary: expect.stringContaining("viewer1 (viewer)") }),
    ]);
  });
});

describe("acknowledging an alert", () => {
  async function raise(): Promise<number> {
    await append("one");
    await append("two");
    const [first] = await lines();
    await writeFile(ledgerFilePath(GROUP), `${first}\n`);
    resetLedgerCursorForTests();
    await append("three");
    return (await call("GET", "integrity/alerts", session("root"))).body.alerts[0].seq;
  }

  it("takes Root's reason, records it, and stops raising the alert", async () => {
    const seq = await raise();
    const answer = await call("POST", "integrity/acknowledge", session("root"), {
      seq,
      reason: "restored from Tuesday's backup",
    });
    expect(answer).toEqual({ status: 200, body: { ok: true, alerts: [] } });
    expect((await lines()).at(-1)).toContain("restored from Tuesday's backup");
  });

  it("says what to do when the reason is missing or the alert is not open", async () => {
    const seq = await raise();
    const blank = await call("POST", "integrity/acknowledge", session("root"), {
      seq,
      reason: " ",
    });
    expect(blank.status).toBe(400);
    expect(blank.body.error.message).toContain("Say why it is safe to carry on");
    const wrong = await call("POST", "integrity/acknowledge", session("root"), {
      seq: seq + 50,
      reason: "x",
    });
    expect(wrong.status).toBe(404);
    expect(wrong.body.error.message).toContain("Reload the page");
    const malformed = await call("POST", "integrity/acknowledge", session("root"), { seq: "2" });
    expect(malformed.status).toBe(400);
  });

  it("refuses an Administrator", async () => {
    const seq = await raise();
    const answer = await call("POST", "integrity/acknowledge", session("administrator"), {
      seq,
      reason: "not mine",
    });
    expect(answer.status).toBe(403);
  });
});

// T89 over HTTP: the signing half of the witness exchange, the signed-history
// verdict beside the chain's, and the recorded acceptance of a changed history.
describe("the signing key in the witness exchange", () => {
  afterEach(() => {
    setLedgerSigningPeriodMsForTests(undefined);
    resetLedgerSigningForTests();
  });

  async function endPeriod(): Promise<void> {
    setLedgerSigningPeriodMsForTests(0);
    resetLedgerSigningForTests();
    await ensureLedgerSigning();
    setLedgerSigningPeriodMsForTests(3_600_000);
    resetLedgerSigningForTests();
  }

  it("hands a Viewer the running key, a signed head and the lineage, and checks the key back", async () => {
    setLedgerSigningPeriodMsForTests(3_600_000);
    await append("one");
    const first = await call("POST", "integrity/witness", session("viewer"), {});
    expect(first.body.signing).toMatchObject({ period: 1, anchor: "none" });
    expect(first.body.signing.publicKey).toMatch(/^[0-9a-f]{64}$/);
    expect(first.body.signing.head).toMatchObject({ groupId: GROUP, seq: 1, kind: "interim" });
    // Nothing secret crosses: no private key, and no ledger key.
    expect(JSON.stringify(first.body)).not.toContain("privateKey");

    await endPeriod();
    const anchor = {
      period: first.body.signing.period,
      publicKey: first.body.signing.publicKey,
      keyReceipt: first.body.signing.keyReceipt,
    };
    const second = await call("POST", "integrity/witness", session("viewer"), { anchor });
    expect(second.body.signing.anchor).toBe("consistent");
    expect(second.body.signing.lineage.map((r: { period: number }) => r.period)).toEqual([1, 2]);
    // A stored value that is not an anchor is ignored, as a receipt is.
    const junk = await call("POST", "integrity/witness", session("viewer"), { anchor: "x" });
    expect(junk.body.signing.anchor).toBe("none");
  });

  it("gives every tier the signed-history verdict beside the chain's", async () => {
    setLedgerSigningPeriodMsForTests(3_600_000);
    await append("one");
    // Before any dashboard has begun signing, verifying stays a read.
    const before = await call("POST", "ledger/verify", session("viewer"), {});
    expect(before.body.ok).toBe(true);
    expect(before.body.signing).toMatchObject({ established: false });

    await call("POST", "integrity/witness", session("viewer"), {});
    await endPeriod();
    await append("two");
    const after = await call("POST", "ledger/verify", session("viewer"), {});
    expect(after.body.signing).toMatchObject({
      established: true,
      ok: true,
      currentPeriod: 2,
      periodsChecked: 1,
      signedThroughSeq: 1,
      breaks: [],
      problems: [],
    });
  });

  it("verifying closes a period that is due before it gives the verdict", async () => {
    setLedgerSigningPeriodMsForTests(3_600_000);
    await append("one");
    await call("POST", "integrity/witness", session("viewer"), {});
    setLedgerSigningPeriodMsForTests(0);
    resetLedgerSigningForTests();
    const verdict = await call("POST", "ledger/verify", session("viewer"), {});
    expect(verdict.body.signing.currentPeriod).toBeGreaterThanOrEqual(2);
    expect(verdict.body.signing.periodsChecked).toBeGreaterThanOrEqual(1);
  });

  it("records, under the account's name, that it accepted a changed signing history", async () => {
    setLedgerSigningPeriodMsForTests(3_600_000);
    await append("one");
    const remembered = "ab".repeat(32);
    const accepted = await call("POST", "integrity/signing-accept", session("viewer"), {
      period: 4,
      publicKey: remembered,
    });
    expect(accepted.status).toBe(200);
    const entry = JSON.parse((await lines()).at(-1) as string);
    expect(entry).toMatchObject({
      entryKind: "admin",
      actor: "viewer1",
      actorRole: "viewer",
      toolName: "governance.ledger.signing-anchor-accept",
      ruleId: `signing-key:4:${remembered}`,
    });
    expect(entry.resource).toContain(
      "does not continue from the key that browser remembered (period 4",
    );

    for (const body of [{}, { period: 0, publicKey: remembered }, { period: 1, publicKey: "zz" }]) {
      const refused = await call("POST", "integrity/signing-accept", session("viewer"), body);
      expect(refused.status).toBe(400);
    }
  });
});

// Second round (2026-11-13): the signing half across the tiers.
describe("the signing half across the tiers", () => {
  afterEach(() => {
    setLedgerSigningPeriodMsForTests(undefined);
    resetLedgerSigningForTests();
  });

  it("an Administrator witnesses the signing key and gets the verdict, but never the installation's", async () => {
    setLedgerSigningPeriodMsForTests(3_600_000);
    await append("one");
    const witness = await call("POST", "integrity/witness", session("administrator"), {});
    expect(witness.body.signing).toMatchObject({ period: 1, anchor: "none" });
    const anchor = {
      period: witness.body.signing.period,
      publicKey: witness.body.signing.publicKey,
      keyReceipt: witness.body.signing.keyReceipt,
    };
    const again = await call("POST", "integrity/witness", session("administrator"), { anchor });
    expect(again.body.signing.anchor).toBe("consistent");

    const verdict = await call("POST", "ledger/verify", session("administrator"), {});
    expect(verdict.body.signing).toMatchObject({ established: true, ok: true });
    expect(verdict.body.installation).toBeUndefined();

    // And the acceptance route takes an Administrator's record like any tier's.
    const accepted = await call("POST", "integrity/signing-accept", session("administrator"), {
      period: 1,
      publicKey: "cd".repeat(32),
    });
    expect(accepted.status).toBe(200);
    const entry = JSON.parse((await lines()).at(-1) as string);
    expect(entry).toMatchObject({ actor: "administrator1", actorRole: "administrator" });
  });

  it("a cross-organisation anchor receipt proves nothing and records nothing", async () => {
    setLedgerSigningPeriodMsForTests(3_600_000);
    await append("one");
    const witness = await call("POST", "integrity/witness", session("viewer"), {});
    // The receipt is the installation's, not an organisation's, so it stays
    // valid across organisations; what matters is that a *forged* one from a
    // signed-in account of another organisation cannot raise an alert.
    const forged = {
      period: witness.body.signing.period,
      publicKey: "ef".repeat(32),
      keyReceipt: witness.body.signing.keyReceipt,
    };
    const answer = await call("POST", "integrity/witness", session("viewer"), { anchor: forged });
    expect(answer.body.signing.anchor).toBe("unverifiable");
    const all = (await lines()).map((line) => JSON.parse(line) as { toolName: string });
    expect(all.some((entry) => entry.toolName.includes("witness-contradiction"))).toBe(false);
  });
});
