// Every tool call the agent makes reaches the audit ledger, including the ones the host
// answers without running (audit L13, 2026-12-17; Requirement 5, which Kinan decided on
// 2026-12-17 to argue as met: "an agent action is a tool call, and every one is recorded").
//
// The governance gate runs inside each tool's `execute`. The agent loop answers some calls
// before it gets there, with an error the model reads and nothing in the ledger:
//
//   - a tool name the run does not have;
//   - arguments that fail the tool's schema (`errorKind: "argument-validation"`) or its
//     argument preparation;
//   - a batch the loop detector vetoes before any call in it starts (the single-call veto
//     is already recorded, `recordLoopDetectorBlock`);
//   - an extension's `tool_call` handler blocking it, or the run stopped before it started.
//
// Agent core reports every finished call, run or not, to `afterToolOutcome` with
// `executionStarted`. A call that never started never met the gate, so it is recorded here,
// as a `deny` whose rule id names what stopped it (the loop detector's precedent: the host
// refused it, not a policy). A call that started is the gate's to record, and is left alone.
// The result the model reads is never changed.
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { recordHostRefusal } from "../../../governance/policy-engine.js";
import type { AfterToolOutcomeContext, Agent } from "../../runtime/index.js";

/** What stopped a call that never ran, as the ledger's rule id. */
export function unrunCallRuleId(context: AfterToolOutcomeContext, aborted: boolean): string {
  const details = isRecord(context.result.details) ? context.result.details : {};
  if (details.deniedReason === "tool-loop") {
    return "loop-detector";
  }
  if (context.errorKind === "argument-validation") {
    return "invalid-arguments";
  }
  const name = context.toolCall.name;
  if (!(context.context.tools ?? []).some((tool) => tool.name === name)) {
    return "unknown-tool";
  }
  return aborted ? "run-stopped" : "not-run";
}

export function installGovernanceUnrunCallRecorder(params: {
  agent: Agent;
  agentId?: string;
  sessionKey?: string;
}): void {
  const previous = params.agent.afterToolOutcome?.bind(params.agent);
  params.agent.afterToolOutcome = async (context, signal) => {
    const prior = await previous?.(context, signal);
    if (!context.executionStarted) {
      await recordHostRefusal({
        toolName: context.toolCall.name || "tool",
        params: isRecord(context.args) ? context.args : { arguments: context.args ?? null },
        ...(params.agentId ? { agentId: params.agentId } : {}),
        ...(params.sessionKey ? { sessionKey: params.sessionKey } : {}),
        ruleId: unrunCallRuleId(context, signal?.aborted === true),
      });
    }
    return prior;
  };
}
