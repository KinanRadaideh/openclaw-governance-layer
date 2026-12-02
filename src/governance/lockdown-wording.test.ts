// The gate's refusal of a locked agent's action must read as a refusal (2026-12-02, T47 6k).
//
// On OpenClaw's Chat page, Mohammad asked a locked zebra-quill to read /etc/issue. The gate
// refused it with `governance: agent "zebra-quill" is locked down`, and the agent told him the
// file "contains" that line and that it "was able to read it". The model reads a refusal as the
// tool's result, so the refusal has to say that it is one and that nothing was done.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lockedPromptLedgerTarget, lockedPromptRefusal } from "./lockdown-wording.js";
import { evaluateGovernancePolicy } from "./policy-engine.js";
import { lockAgent } from "./policy-store.js";
import { seedNamedGroup } from "./test-group.js";

const GROUP = "group-lockdown-wording";
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-lockdown-wording-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  await seedNamedGroup(GROUP, ["zebra-quill"]);
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  await rm(dir, { recursive: true, force: true });
});

async function refusalOfRead(): Promise<string> {
  await lockAgent(GROUP, "zebra-quill");
  const decision = await evaluateGovernancePolicy(
    { toolName: "read", params: { path: "/etc/issue" } },
    { agentId: "zebra-quill" },
  );
  if (!decision || !("block" in decision) || !decision.block) {
    throw new Error(`expected a refusal, got ${JSON.stringify(decision)}`);
  }
  return decision.blockReason;
}

describe("the gate's refusal of a locked agent's action", () => {
  it("still begins with the phrase every check of it matches", async () => {
    expect(await refusalOfRead()).toMatch(/^governance: agent "zebra-quill" is locked down/);
  });

  it("says it is a refusal and that nothing was read, so it is not taken for the file", async () => {
    const reason = await refusalOfRead();
    expect(reason).toContain("This is a refusal, not a result");
    expect(reason).toContain("nothing was read, written or run");
    expect(reason).toContain("Do not describe this text as the contents of a file");
  });

  it("tells the model what to tell the person, and who can release it", async () => {
    const reason = await refusalOfRead();
    expect(reason).toContain("Tell the user the agent is locked down");
    expect(reason).toContain("an Administrator can release it under Emergency kill switch");
  });
});

describe("the message refusal shared by the governance page and the Chat page", () => {
  it("is the governance page's sentence, unchanged", () => {
    expect(lockedPromptRefusal("zebra-quill")).toBe(
      'Agent "zebra-quill" is locked down. An Administrator can release it under Emergency kill switch; then you can prompt it again.',
    );
    expect(lockedPromptLedgerTarget("zebra-quill")).toBe(
      'prompt refused: agent "zebra-quill" is locked down',
    );
  });
});
