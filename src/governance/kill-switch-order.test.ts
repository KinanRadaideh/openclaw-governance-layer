// T47 finding K (2026-12-08): the kill switch saved the lock to the policy file before the stop
// signal, and near the end of a long reply that save took 4.4 s and 8.7 s on the VPS. The lock
// is now marked in memory first, the runs are stopped, and the lock is saved after.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAgentTerminator, registerAgentTerminator } from "./agent-terminator.js";
import { tailLedger } from "./audit-ledger.js";
import { lockDownAgent, releaseAgentLockdown } from "./kill-switch.js";
import { evaluateGovernancePolicy } from "./policy-engine.js";
import * as store from "./policy-store.js";
import { defaultPolicyDocument } from "./policy-types.js";
import { seedGroupWithAgents } from "./test-group.js";

const ACTOR = { name: "test-operator", role: "root" } as const;
let dir: string;
let group: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-kill-order-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  group = await seedGroupWithAgents(["agent-a", "agent-b"]);
  await store.savePolicy(group, { ...defaultPolicyDocument(), mode: "enforce" });
  // `ls` allowed, so a refusal below is the lockdown's and nothing else's.
  await store.addRule(
    group,
    { description: "test rule", resourceKind: "command", pattern: "^ls$" },
    ACTOR,
  );
  clearAgentTerminator();
  store.resetLockMarksForTests();
});

afterEach(async () => {
  vi.restoreAllMocks();
  clearAgentTerminator();
  store.resetLockMarksForTests();
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  await rm(dir, { recursive: true, force: true });
});

/** The locked agents the policy file itself holds, read past the store. */
async function lockedInFile(): Promise<string[]> {
  const raw = JSON.parse(await readFile(store.policyFilePathForTests(group), "utf8")) as {
    lockedAgents?: string[];
    document?: { lockedAgents?: string[] };
  };
  return raw.lockedAgents ?? raw.document?.lockedAgents ?? [];
}

const ls = { toolName: "exec", params: { command: "ls" } };

describe("the kill switch stops first and saves the lock after (finding K)", () => {
  it("signals the stop before the lock is saved, with the agent already refused", async () => {
    let fileWhenSignalled: string[] | undefined;
    let refusedWhenSignalled: boolean | undefined;
    registerAgentTerminator(async () => {
      fileWhenSignalled = await lockedInFile();
      const verdict = await evaluateGovernancePolicy(ls, { agentId: "agent-a" });
      refusedWhenSignalled = Boolean(verdict && "block" in verdict);
      return { abortedRunIds: [] };
    });

    await lockDownAgent(group, "agent-a", ACTOR);

    expect(fileWhenSignalled, "the save comes after the signal").not.toContain("agent-a");
    expect(refusedWhenSignalled, "and the agent is refused from the mark on").toBe(true);
    expect(await lockedInFile(), "then the lock is saved").toContain("agent-a");
  });

  it("keeps the agent locked and says so when the save fails", async () => {
    registerAgentTerminator(() => ({ abortedRunIds: [] }));
    vi.spyOn(store, "lockAgent").mockRejectedValueOnce(new Error("disk full"));

    const result = await lockDownAgent(group, "agent-a", ACTOR);

    expect(result.saveError).toBe("disk full");
    expect((await store.loadPolicy(group)).lockedAgents).toContain("agent-a");
    const entries = await tailLedger(group, 20);
    const lock = entries.findLast((entry) => entry.toolName === "governance.agent.lock");
    expect(lock?.resource).toContain("policy lock NOT saved (disk full)");
  });

  it("a release clears an unsaved lock too", async () => {
    registerAgentTerminator(() => ({ abortedRunIds: [] }));
    vi.spyOn(store, "lockAgent").mockRejectedValueOnce(new Error("disk full"));
    await lockDownAgent(group, "agent-a", ACTOR);

    await releaseAgentLockdown(group, "agent-a", ACTOR);

    expect((await store.loadPolicy(group)).lockedAgents).not.toContain("agent-a");
    expect(await lockedInFile()).not.toContain("agent-a");
  });

  it("nothing else changes: other agents stay free, and a saved lock needs no mark", async () => {
    registerAgentTerminator(() => ({ abortedRunIds: [] }));
    await lockDownAgent(group, "agent-a", ACTOR);
    // The mark is gone once saved: forgetting every mark leaves the saved lock in force.
    store.resetLockMarksForTests();

    const policy = await store.loadPolicy(group);
    expect(policy.lockedAgents).toEqual(["agent-a"]);
    expect(await evaluateGovernancePolicy(ls, { agentId: "agent-b" })).toBeUndefined();
    expect(await evaluateGovernancePolicy(ls, { agentId: "agent-a" })).toHaveProperty("block");
  });
});
