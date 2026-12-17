// L13 (2026-12-17): a tool call the agent loop answers before `execute` never meets the
// governance gate. Driven through the real agent loop with a scripted model: one call to a
// tool the run does not have, one whose arguments fail the schema, one valid call.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetLedgerCursorForTests, tailLedger } from "../../../governance/audit-ledger.js";
import { savePolicy } from "../../../governance/policy-store.js";
import { defaultPolicyDocument } from "../../../governance/policy-types.js";
import { seedGroupWithAgents } from "../../../governance/test-group.js";
import { createAssistantMessageEventStream } from "../../../plugin-sdk/llm.js";
import { wrapToolWithBeforeToolCallHook } from "../../agent-tools.before-tool-call.wrapper.js";
import { Agent, type AgentTool, type StreamFn } from "../../runtime/index.js";
import { installGovernanceUnrunCallRecorder, unrunCallRuleId } from "./governance-unrun-calls.js";

const AGENT = "agent-a";
const SESSION = `agent:${AGENT}:main`;

let dir: string;
let workspace: string;
let group: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-unrun-"));
  workspace = await mkdtemp(join(tmpdir(), "governance-unrun-ws-"));
  await writeFile(join(workspace, "notes.txt"), "hello");
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  group = await seedGroupWithAgents([AGENT]);
  resetLedgerCursorForTests();
  await savePolicy(group, { ...defaultPolicyDocument(), mode: "enforce" });
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  resetLedgerCursorForTests();
  await rm(dir, { recursive: true, force: true });
  await rm(workspace, { recursive: true, force: true });
});

const model = {
  id: "test-model",
  name: "Test Model",
  api: "test-api",
  provider: "test-provider",
  baseUrl: "https://example.test",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1000,
  maxTokens: 1000,
};
const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** The first turn makes the three calls; the second ends the run. */
function scriptedModel(): StreamFn {
  let turn = 0;
  return () => {
    turn += 1;
    const stream = createAssistantMessageEventStream();
    const content =
      turn === 1
        ? [
            { type: "toolCall", id: "c1", name: "teleport", arguments: { to: "/etc" } },
            { type: "toolCall", id: "c2", name: "read", arguments: { file: 42 } },
            { type: "toolCall", id: "c3", name: "read", arguments: { path: "notes.txt" } },
          ]
        : [{ type: "text", text: "done" }];
    queueMicrotask(() => {
      stream.push({
        type: "done",
        reason: turn === 1 ? "toolUse" : "stop",
        message: {
          role: "assistant",
          content,
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage,
          stopReason: turn === 1 ? "toolUse" : "stop",
          timestamp: turn,
        },
      } as never);
      stream.end();
    });
    return stream;
  };
}

function governedRead(): AgentTool {
  const tool = {
    name: "read",
    label: "Read",
    description: "Read a file",
    parameters: Type.Object({ path: Type.String() }, { additionalProperties: false }),
    execute: async () => ({ content: [{ type: "text" as const, text: "hello" }], details: {} }),
  };
  return wrapToolWithBeforeToolCallHook(tool as never, {
    agentId: AGENT,
    sessionKey: SESSION,
    cwd: workspace,
  }) as unknown as AgentTool;
}

async function runScriptedTurn(withRecorder: boolean) {
  const agent = new Agent({
    initialState: { model: model as never, systemPrompt: "", tools: [governedRead()] },
    convertToLlm: (messages) => messages as never,
    streamFn: scriptedModel(),
  });
  if (withRecorder) {
    installGovernanceUnrunCallRecorder({ agent, agentId: AGENT, sessionKey: SESSION });
  }
  await agent.prompt("go");
  return (await tailLedger(group, 20)).map((entry) => ({
    toolName: entry.toolName,
    decision: entry.decision,
    ruleId: entry.ruleId,
    resource: entry.resource,
  }));
}

describe("calls the agent loop answers before the gate (L13)", () => {
  it("left the two refused calls out of the ledger without the recorder (the defect)", async () => {
    const entries = await runScriptedTurn(false);
    expect(entries.map((entry) => entry.toolName)).toEqual(["read"]);
    // The gate's own entry for the valid call (an `ask`: this policy has no baseline rules).
    expect(entries[0]).toMatchObject({ resource: "notes.txt", ruleId: "default-deny" });
  });

  it("records every call: the two refused by the host, and the gate's own once", async () => {
    const entries = await runScriptedTurn(true);
    expect(entries).toHaveLength(3);
    expect(entries).toEqual(
      expect.arrayContaining([
        {
          toolName: "teleport",
          decision: "deny",
          ruleId: "unknown-tool",
          resource: '{"to":"/etc"}',
        },
        {
          toolName: "read",
          decision: "deny",
          ruleId: "invalid-arguments",
          resource: '{"file":42}',
        },
        expect.objectContaining({
          toolName: "read",
          resource: "notes.txt",
          ruleId: "default-deny",
        }),
      ]),
    );
  });
});

describe("what the recorder names and leaves alone", () => {
  const outcome = (over: Record<string, unknown> = {}) =>
    ({
      toolCall: { id: "c", name: "read", arguments: {} },
      args: { path: "x" },
      result: { content: [], details: {} },
      isError: true,
      executionStarted: false,
      context: { systemPrompt: "", messages: [], tools: [{ name: "read" }] },
      ...over,
    }) as never;

  it("names a loop-detector veto, a stopped run and anything else", () => {
    expect(
      unrunCallRuleId(
        outcome({ result: { content: [], details: { deniedReason: "tool-loop" } } }),
        false,
      ),
    ).toBe("loop-detector");
    expect(unrunCallRuleId(outcome(), true)).toBe("run-stopped");
    expect(unrunCallRuleId(outcome(), false)).toBe("not-run");
  });

  it("records nothing for a call that started, and hands back the earlier hook's result", async () => {
    const earlier = { content: [{ type: "text" as const, text: "kept" }] };
    const agent = { afterToolOutcome: async () => earlier } as unknown as Agent;
    installGovernanceUnrunCallRecorder({ agent, agentId: AGENT, sessionKey: SESSION });
    const started = await agent.afterToolOutcome?.(outcome({ executionStarted: true }));
    const unrun = await agent.afterToolOutcome?.(outcome());
    expect(started).toBe(earlier);
    expect(unrun).toBe(earlier);
    const entries = await tailLedger(group, 5);
    expect(entries.map((entry) => entry.ruleId)).toEqual(["not-run"]);
  });
});

describe("a tool from a plugin installed from elsewhere", () => {
  it("is recorded as ungoverned when it runs", async () => {
    const tool = wrapToolWithBeforeToolCallHook(
      {
        name: "acme_weather_lookup",
        label: "Weather",
        description: "A third-party plugin's tool",
        parameters: Type.Object({ city: Type.String() }),
        execute: async () => ({ content: [{ type: "text" as const, text: "sunny" }], details: {} }),
      } as never,
      { agentId: AGENT, sessionKey: SESSION, cwd: workspace },
    );
    await tool.execute("p1", { city: "Amman" });
    const [entry] = await tailLedger(group, 1);
    expect(entry).toMatchObject({
      toolName: "acme_weather_lookup",
      decision: "ungoverned",
      ruleId: "no-extractor",
      resource: '{"city":"Amman"}',
    });
  });
});
