// Deleting an organisation "the way OpenClaw does" (decision C13) when OpenClaw keeps some of
// its agents (T47-OWASP finding AI, VPS, 2026-12-14).
//
// On the VPS the deletion met `main` third in the organisation's agent list. OpenClaw's own
// `agents.delete` never deletes `main`, nor its default agent, so it refused, and the deletion
// stopped with two agents already gone and the organisation still standing. The message then
// said both "2 agents were deleted before this one" and "Nothing was changed".
//
// Decided by Mohammad the same day: those agents are removed from OpenClaw's agent list only,
// as OpenClaw itself leaves them, and the deletion finishes; every other refusal that can be
// known in advance is asked of every agent before the first is deleted.
//
// OpenClaw's delete is a stand-in here that refuses `main` the way the real handler does;
// `src/gateway/governance-host-agent-deletion.test.ts` runs the real handler.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const deleteAgentConfigEntryMock = vi.hoisted(() => vi.fn());
const runtimeConfigMock = vi.hoisted(() => vi.fn());

vi.mock("../gateway/server-methods/agents-config-mutations.js", () => ({
  deleteAgentConfigEntry: deleteAgentConfigEntryMock,
}));
vi.mock("../config/config.js", () => ({
  loadConfig: () => runtimeConfigMock(),
  getRuntimeConfig: () => runtimeConfigMock(),
}));

import { clearActiveSessionsSupplier, registerActiveSessionsSupplier } from "./active-sessions.js";
import { resetAgentGroupCacheForTests } from "./agent-group.js";
import {
  clearHostAgentDeleter,
  registerHostAgentDeleter,
  type HostAgentDeletion,
} from "./agent-host-deletion.js";
import { listAgents, registerAgent } from "./agent-registry.js";
import { tailLedger } from "./audit-ledger.js";
import { resetLedgerKeyCacheForTests } from "./ledger-key.js";
import { deleteOrganisation } from "./organisation-deletion.js";
import { savePolicy } from "./policy-store.js";
import { defaultPolicyDocument } from "./policy-types.js";
import { createUser, listUsers, newGroupId } from "./user-store.js";

const PASSWORD = "correct-horse-battery";
const SEED_ACTOR = { name: "seed", role: "root" as const };
const ROOT_ACTOR = { name: "root-acct", role: "root" as const };

let dir: string;
let groupId: string;

/** Refuses `main` as OpenClaw's `agents.delete` does; deletes every other agent. */
const hostDeleter = vi.fn(async (agentId: string): Promise<HostAgentDeletion> => {
  if (agentId === "main") {
    return { ok: false, code: "reserved", message: '"main" cannot be deleted' };
  }
  return { ok: true, movedToTrash: [`/state/workspace-${agentId}`], notMoved: [] };
});

async function seedOrganisation(agentIds: readonly string[]) {
  const root = await createUser(
    { username: "root-acct", password: PASSWORD, role: "root", groupId },
    SEED_ACTOR,
  );
  const admin = await createUser(
    { username: "admin-acct", password: PASSWORD, role: "administrator", groupId },
    SEED_ACTOR,
  );
  for (const agentId of agentIds) {
    await registerAgent(
      { id: agentId, displayName: agentId, groupId, adminId: admin.id },
      SEED_ACTOR,
    );
  }
  resetAgentGroupCacheForTests();
  return { rootId: root.id, rootUsername: root.username };
}

function deletedOnHost(): string[] {
  return hostDeleter.mock.calls.map(([agentId]) => agentId);
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-org-delete-host-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  resetLedgerKeyCacheForTests();
  resetAgentGroupCacheForTests();
  groupId = newGroupId();
  await savePolicy(groupId, { ...defaultPolicyDocument(), mode: "enforce" });
  // `main` first and OpenClaw's default, as on a real installation.
  runtimeConfigMock.mockReturnValue({
    agents: { list: [{ id: "main", default: true }, { id: "scout" }, { id: "other" }] },
  });
  deleteAgentConfigEntryMock.mockResolvedValue(undefined);
  hostDeleter.mockClear();
  registerHostAgentDeleter(hostDeleter);
});

afterEach(async () => {
  clearHostAgentDeleter();
  clearActiveSessionsSupplier();
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  resetLedgerKeyCacheForTests();
  resetAgentGroupCacheForTests();
  vi.clearAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe("deleting an organisation the way OpenClaw does (finding AI)", () => {
  it("finishes when it holds main: main leaves OpenClaw's agent list only, last", async () => {
    // `main` in the middle of the list, as on the VPS.
    const { rootId, rootUsername } = await seedOrganisation(["scout", "main", "other"]);

    const result = await deleteOrganisation(
      { groupId, actingUserId: rootId, confirmation: rootUsername, hostDeletion: "full" },
      ROOT_ACTOR,
    );

    expect(result).toMatchObject({ ok: true, agentsDeleted: 3, listOnlyAgents: ["main"] });
    // OpenClaw's own delete ran for the two it deletes, and never for main.
    expect(deletedOnHost()).toEqual(["scout", "other"]);
    // main left OpenClaw's agent list, after the others.
    expect(deleteAgentConfigEntryMock).toHaveBeenCalledTimes(1);
    expect(deleteAgentConfigEntryMock.mock.calls[0]?.[0]).toMatchObject({ agentId: "main" });
    expect(await listAgents(groupId)).toEqual([]);
    expect(await listUsers(groupId)).toEqual([]);
    const ledger = JSON.stringify(await tailLedger(groupId, 40));
    expect(ledger).toContain("except main, which OpenClaw never deletes that way");
    expect(ledger).toContain("main from OpenClaw's agent list only");
  });

  it("treats OpenClaw's default agent as it treats main", async () => {
    runtimeConfigMock.mockReturnValue({
      agents: { list: [{ id: "scout", default: true }, { id: "other" }] },
    });
    const { rootId, rootUsername } = await seedOrganisation(["scout", "other"]);

    const result = await deleteOrganisation(
      { groupId, actingUserId: rootId, confirmation: rootUsername, hostDeletion: "full" },
      ROOT_ACTOR,
    );

    expect(result).toMatchObject({ ok: true, agentsDeleted: 2, listOnlyAgents: ["scout"] });
    expect(deletedOnHost()).toEqual(["other"]);
  });

  it("deletes nothing when an agent fails a check OpenClaw's delete makes first", async () => {
    const { rootId, rootUsername } = await seedOrganisation(["scout", "other"]);
    // The second agent is still working: refused before the first is deleted.
    registerActiveSessionsSupplier(() => [
      { runId: "run-1", agentId: "other", sessionKey: "agent:other:main", startedAtMs: Date.now() },
    ]);

    const result = await deleteOrganisation(
      { groupId, actingUserId: rootId, confirmation: rootUsername, hostDeletion: "full" },
      ROOT_ACTOR,
    );

    expect(result).toMatchObject({ ok: false, stage: "preflight", agentsDeleted: 0 });
    if (result.ok) {
      return;
    }
    expect(result.message).toContain('Agent "other" cannot be deleted the way OpenClaw does');
    expect(result.remedy).toMatch(/^No agent and no account was deleted\. Stop it first/u);
    expect(result.remedy).toContain("then delete the organisation again.");
    expect(deletedOnHost()).toEqual([]);
    expect((await listAgents(groupId)).map((agent) => agent.id).toSorted()).toEqual([
      "other",
      "scout",
    ]);
    expect(await listUsers(groupId)).toHaveLength(2);
  });

  it("says of the refused agent, not the organisation, that it was not changed", async () => {
    const { rootId, rootUsername } = await seedOrganisation(["scout", "other"]);
    hostDeleter.mockImplementation(async (agentId: string) =>
      agentId === "other"
        ? { ok: false, code: "reserved", message: '"other" cannot be deleted' }
        : { ok: true, movedToTrash: [], notMoved: [] },
    );

    const result = await deleteOrganisation(
      { groupId, actingUserId: rootId, confirmation: rootUsername, hostDeletion: "full" },
      ROOT_ACTOR,
    );

    expect(result).toMatchObject({ ok: false, stage: "agents", agentsDeleted: 1 });
    if (result.ok) {
      return;
    }
    // OpenClaw's refusal ends without a full stop; the remedy follows it on the same line.
    expect(result.message).toMatch(/"other" cannot be deleted\.$/u);
    expect(result.remedy).toContain("1 agent was deleted before this one.");
    expect(result.remedy).toContain('Agent "other" itself was not changed.');
    expect(result.remedy).not.toContain("Nothing was changed");
  });

  it("leaves a list-only deletion as it was: every agent from the list, none named as kept", async () => {
    const { rootId, rootUsername } = await seedOrganisation(["scout", "main"]);

    const result = await deleteOrganisation(
      { groupId, actingUserId: rootId, confirmation: rootUsername, hostDeletion: "roster" },
      ROOT_ACTOR,
    );

    expect(result).toMatchObject({ ok: true, agentsDeleted: 2, listOnlyAgents: [] });
    expect(deletedOnHost()).toEqual([]);
    expect(deleteAgentConfigEntryMock).toHaveBeenCalledTimes(2);
  });
});
