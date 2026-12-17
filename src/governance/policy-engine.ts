import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import {
  PLUGIN_APPROVAL_DESCRIPTION_MAX_LENGTH,
  truncatePluginApprovalDetail,
} from "../infra/plugin-approvals.js";
import type { PluginApprovalResolutionOutcome } from "../plugins/hook-before-tool-call-result.js";
// The decision function itself: given a tool call the agent is about to make,
// decide allow / deny / ask-a-human, and record the decision either way.
//
// Called directly from src/agents/agent-tools.before-tool-call.policy.ts,
// the single choke point every tool call (exec, file access, web fetch, and
// anything else) already passes through before it runs. Returning
// `{ block: true }` there stops the call immediately; returning
// `{ requireApproval }` is handed to OpenClaw's existing human-approval
// machinery (resolveBeforeToolCallApprovalOutcome, which in turn drives
// src/gateway/exec-approval-manager.ts) instead of reimplementing that
// machinery here; returning `undefined` lets the call proceed to every other
// existing check unchanged.
import { normalizeAgentId } from "../routing/session-key.js";
import { parseAgentSessionKey } from "../sessions/session-key-utils.js";
import { HITL_ACTOR } from "./admin-audit.js";
import { parseGovernanceSessionKey } from "./agent-conversation.js";
import { resolveAgentGroup } from "./agent-group.js";
import { readAgentIntent } from "./agent-intent.js";
import { findAgent } from "./agent-registry.js";
import { nestedAgentWorkspaceRoots, otherAgentHoldingPath } from "./agent-workspace-roots.js";
import { takeResolvingApprovalAnswerer, type ApprovalAnswerer } from "./approval-answerers.js";
import { GOVERNANCE_APPROVAL_PLUGIN_ID } from "./approval-origin.js";
import {
  appendLedgerEntry,
  clampRecordedResource,
  redactLedgerText,
  MAX_LEDGER_RESOURCE_LENGTH,
  type LedgerDecision,
  type LedgerVia,
} from "./audit-ledger.js";
import { escalationQuestion, foreignFolderTarget } from "./foreign-folder-approval.js";
import {
  lockedActionRefusal,
  lockedAncestorRefusal,
  lockedLineageUnknownRefusal,
} from "./lockdown-wording.js";
import { escalationText, judgeOutboundMessage } from "./outbound-gate.js";
import { resolveGovernedPath, resolveGovernedPathForms } from "./path-normalize.js";
import { INSTALLATION_LEDGER_GROUP, isUnconfiguredTestRun } from "./paths.js";
import { escapeRegExp } from "./pattern-match.js";
import { recordTimedOutEscalation } from "./pending-decisions.js";
import { loadPolicy } from "./policy-store.js";
import {
  type GovernanceMode,
  isRuleExpired,
  type PolicyDocument,
  type PolicyRule,
  type ResourceKind,
  resolveAskMode,
} from "./policy-types.js";
import { isShippedProjectListingRule, listingLeavesProject } from "./project-listing.js";
import {
  commandWorkingFolder,
  type GovernedToolSpec,
  resolveGovernedToolForCall,
  WORKING_FOLDER_SPEC,
} from "./resource-extraction.js";
import { RuleRequestCapacityError, submitRuleRequest } from "./rule-requests.js";
import { requestReasonRoom } from "./rule-validation.js";
import { findLockedAncestor, lineageUnknown } from "./session-lineage.js";
import {
  maskUrlForRecord,
  recordedUrl,
  ruleKindJudges,
  ruleMatchesResource,
  unjudgeableDenial,
} from "./url-rules.js";
import { findUsersForAgent } from "./user-store.js";

type ToolCallEvent = {
  toolName: string;
  params: Record<string, unknown>;
  derivedPaths?: readonly string[];
};

type ToolCallContext = {
  agentId?: string;
  sessionKey?: string;
  /**
   * True when the call arrives from the native harness rather than this process
   * (§3.5.62).
   *
   * Supplied from `HookContext.nativeHarness`, which only the native relay sets
   * set. The gate needs it because the two runtimes are not equivalent for
   * enforcement: T7's prevention half can withhold a denied search result on the
   * in-process path and cannot on the native one.
   */
  nativeHarness?: boolean;
  /**
   * Workspace root, used to decide whether a path is inside the project (and so
   * recorded in short form) or outside it (recorded absolute). Supplied from
   * `HookContext.cwd` at the call site. Absent falls back to the process cwd,
   * which keeps the engine usable in tests and from the CLI.
   */
  cwd?: string;
};

/**
 * Structurally identical to OpenClaw's own PluginHookBeforeToolCallResult
 * (src/plugins/hook-before-tool-call-result.ts), so it can be passed straight
 * into resolveBeforeToolCallApprovalOutcome at the call site without an
 * adapter: see agent-tools.before-tool-call.policy.ts.
 */
export type GovernancePolicyDecision =
  | undefined
  | {
      block: true;
      blockReason: string;
    }
  | {
      requireApproval: {
        /** Always `GOVERNANCE_APPROVAL_PLUGIN_ID`: the dashboard answers it (T86 D7). */
        pluginId: string;
        title: string;
        description: string;
        detail?: string;
        severity: "warning";
        allowedDecisions: Array<"allow-once" | "allow-always" | "deny">;
        timeoutMs?: number;
        onResolution: (decision: string) => Promise<void | PluginApprovalResolutionOutcome>;
      };
      /** See the `params`-only variant below. Carried here so an approved call is bound too. */
      params?: Record<string, unknown>;
    }
  | {
      /**
       * Allowed, **and the call is rebound to the path the gate actually judged** (T23).
       *
       * The host applies `params` from a `before_tool_call` result, so returning
       * it here replaces the agent's original string with the canonical absolute
       * path this decision was made about. That removes the second resolution:
       * the link name is followed once, by the gate, and never looked at again,
       * so there is nothing left for a swap to race.
       *
       * Only present when canonicalization actually **redirected** the call,
       * see `resolveGovernedPath`. An ordinary path reaches the tool exactly as
       * the agent wrote it, byte for byte.
       */
      params: Record<string, unknown>;
    };

/**
 * Compact, redacted description of a payload we could not interpret.
 *
 * Serialising the whole payload keeps forensic value where the extractor has
 * none, but it is agent-controlled text, so it goes through the same redaction
 * every other recorded resource does and is length-capped. An unserialisable
 * payload degrades to its key names rather than throwing. A logging failure
 * must never break the gate it is observing.
 */
function summarizeUngovernedParams(params: Record<string, unknown>): string {
  try {
    const serialised = JSON.stringify(params) ?? "(no params)";
    // Trim early as well as at the ledger boundary: an agent-supplied payload
    // can be arbitrarily large, and there is no reason to carry megabytes
    // through redaction just to discard them.
    return serialised.length > MAX_LEDGER_RESOURCE_LENGTH
      ? serialised.slice(0, MAX_LEDGER_RESOURCE_LENGTH)
      : serialised;
  } catch {
    return `(unserialisable payload: ${Object.keys(params).join(", ") || "no keys"})`;
  }
}

/**
 * True when a rule's access narrowing (if any) covers what this tool is doing.
 *
 * An absent `access` means both directions, so every rule written before the
 * distinction existed keeps granting what it always granted. A rule narrowed to
 * `read` does not authorise a write, and, importantly, a *denial* narrowed to
 * `read` does not forbid one either: narrowing a rule must not silently change
 * what it forbids in the other direction.
 */
function accessMatches(
  rule: { access?: "read" | "write" },
  spec: { access?: "read" | "write" },
): boolean {
  return rule.access === undefined || spec.access === undefined || rule.access === spec.access;
}

/**
 * The agent this call belongs to, from the explicit id or, failing that, the
 * session key.
 *
 * Two QA findings shared this root cause (B6 and B7). `agentId` is optional on
 * the hook context and is genuinely absent on some paths, while the session key
 * (`agent:<id>:<channel>`) still identifies the agent. The kill-switch
 * *termination* code already resolved it this way
 * (`governance-agent-termination.ts`), but the *blocking* code did not, so:
 *
 *   - B6: a locked agent kept working whenever the id was absent, because
 *     the lockdown check read only `ctx.agentId`. An emergency stop that holds
 *     on some code paths and not others is not an emergency stop.
 *   - B7: an "allow always" approval created a rule with no `agentId`, and a
 *     rule with no agent is **global**. Approving one action for one agent
 *     silently granted it to every agent in the installation.
 *
 * One resolution point, used by both, so the two cannot drift apart again.
 */
/**
 * The model's stated intent for this session, shaped for a ledger append.
 *
 * Spread rather than assigned so an absent intent leaves the key off the object
 * entirely: `canonicalPayload` hashes on **presence**, so writing
 * `intent: undefined` would change the payload of every entry that has none and
 * break every chain written before the field existed.
 *
 * Read at the moment of the append, not captured earlier, because one model
 * turn issues several tool calls and all of them share the purpose the model
 * stated for that turn.
 */
function intentFields(sessionKey: string | undefined): { intent?: string } {
  const intent = readAgentIntent(sessionKey);
  return intent ? { intent } : {};
}

function resolveEffectiveAgentId(ctx: ToolCallContext): string | undefined {
  return ctx.agentId ?? parseAgentSessionKey(ctx.sessionKey)?.agentId;
}

/**
 * The posture that governs this agent: its own override when an Administrator set one,
 * otherwise the installation's. An override is `enforce` or `monitor` only
 * (`policy/agent-mode` refuses `off`), so a pinned agent stays governed while the
 * installation is off.
 *
 * One function for every reader (finding 417): the loop-detector record read the
 * installation posture alone, so it dropped the blocks of a pinned agent that the gate
 * itself was governing. `Object.hasOwn`, so an inherited key never reads as a posture.
 */
function effectivePosture(doc: PolicyDocument, agentId: string | undefined): GovernanceMode {
  return agentId !== undefined && Object.hasOwn(doc.agentMode, agentId)
    ? (doc.agentMode[agentId] ?? doc.mode)
    : doc.mode;
}

/**
 * Whose escalation setting applies to this call (A1 follow-up).
 *
 * The per-user axis is Root's judgement **about a person** (§1.6). Applying it
 * needs to know which person is behind the run, and until prompting existed
 * there was no way to know: the engine approximated it as *every account the
 * agent is assigned to*, and took the strictest of their settings.
 *
 * That approximation is still the right answer for a run nobody started by
 * name, a Discord message, a cron job, the main session, because there the
 * agent genuinely acts on behalf of whoever holds it. But a governance prompt
 * carries the account in its own session key, so the person is **known**, and
 * the axis can be exact.
 *
 * **This can widen, in one specific case, and that is the intended correction.**
 * Two accounts, A and B, both assigned agent X. Root sets B to `off`. Under the
 * approximation, a prompt from *A* was resolved to `off` because B's setting was
 * in the set, A's run denied on a miss for a restriction placed on somebody
 * else. It now escalates as A's own setting says, and may end in a human
 * allowing it.
 *
 * The reason that is a fix and not a loosening: the tool for constraining an
 * *agent* is `agentAsk`, which is untouched and still combines as the stricter
 * of the two axes. The per-user axis was behaving as a second, badly
 * approximated agent axis, and a restriction that lands on the wrong person is
 * not a safeguard: it is a control nobody can reason about. Nothing here can
 * affect a deny rule, a core rule, or the agent axis; the only value it decides
 * is whether a *miss* is refused outright or offered to a human.
 */
async function resolveAskingAccounts(
  agentId: string | undefined,
  doc: PolicyDocument,
  sessionKey: string | undefined,
): Promise<readonly string[]> {
  if (!agentId || Object.keys(doc.userAsk).length === 0) {
    return [];
  }
  const prompted = parseGovernanceSessionKey(sessionKey);
  // The agent id in the key must be the agent actually being governed. They can
  // differ: `resolveEffectiveAgentId` prefers `ctx.agentId`, and a spawned child
  // runs under a different identity (round 14) while carrying a key minted for
  // its target. Falling back rather than trusting the key keeps this axis from
  // becoming a way to select whose restriction applies.
  if (prompted && prompted.agentId === agentId) {
    return [prompted.username];
  }
  return await findUsersForAgent(agentId);
}

/**
 * Records an action the host's loop detector refused before governance saw it.
 *
 * That check runs above the governance gate in `runBeforeToolCallHook`, so
 * these attempts never reached the ledger: a hole in requirement #5, and a
 * misleading one. An agent stuck in a retry loop would be repeatedly refused
 * while the audit trail showed nothing at all, so a reviewer reading it would
 * conclude the agent had simply stopped trying.
 *
 * Deliberately not routed through the policy engine: no rule was consulted, so
 * presenting it as a policy verdict would misattribute the decision. The rule
 * id names the host control that actually made it.
 *
 * Never throws. A failure to log must not convert a blocked call into an error
 * the caller has to handle, the block itself already happened.
 */
export async function recordLoopDetectorBlock(input: {
  toolName: string;
  params: Record<string, unknown>;
  agentId?: string;
  sessionKey?: string;
  reason: string;
}): Promise<void> {
  await recordHostRefusal({ ...input, ruleId: "loop-detector" });
}

/**
 * Records a tool call the host answered without running it, so the gate never saw it
 * (audit L13, 2026-12-17): `ruleId` names what stopped it (`loop-detector`,
 * `invalid-arguments`, `unknown-tool`, `run-stopped`, `not-run`). As
 * `recordLoopDetectorBlock`: recorded as `deny`, never as a policy verdict, and never throws.
 */
export async function recordHostRefusal(input: {
  toolName: string;
  params: Record<string, unknown>;
  agentId?: string;
  sessionKey?: string;
  ruleId: string;
}): Promise<void> {
  try {
    // The loop detector fires on a call the gate never judged, so it has no
    // group in hand and has to resolve one the same way the gate does (M5).
    // Unresolvable means unregistered, and the gate has already refused it under
    // its own id, recording it twice would double-count one blocked call.
    const agentId = input.agentId ?? parseAgentSessionKey(input.sessionKey)?.agentId;
    const groupId = await resolveAgentGroup(agentId);
    if (!groupId) {
      return;
    }
    // The gate's own exemption, for a test process that is not an installation (T86 D4
    // removed the `off` posture that used to carry it).
    if (isUnconfiguredTestRun()) {
      return;
    }
    const spec = resolveGovernedToolForCall(input.toolName, input.params);
    await appendLedgerEntry(groupId, {
      agentId: input.agentId,
      sessionKey: input.sessionKey,
      ...intentFields(input.sessionKey),
      toolName: input.toolName,
      resourceKind: spec?.resourceKind ?? "unknown",
      resource: summarizeUngovernedParams(input.params),
      ruleId: input.ruleId,
      decision: "deny",
    });
  } catch {
    // See above.
  }
}

/**
 * The parameter rebinding for T23, or `undefined` to leave the call untouched.
 *
 * **What this closes.** The gate resolves the agent's string, decides on the
 * file that string named *at that moment*, and then hands the string back. The
 * tool resolves it again for itself. Anything that changes what the string
 * means in between, a symbolic link repointed after the check, is acted on
 * without ever having been judged (`path-toctou.test.ts`). Substituting the
 * resolved path removes the second resolution rather than trying to win the
 * race, which is the only structurally sound answer: two resolutions
 * microseconds apart would agree during an attack, so re-checking inside the
 * gate is theatre.
 *
 * **Deliberately narrow, in four ways.**
 *
 *   1. **Only when the path was actually redirected.** If canonicalization
 *      changed nothing, the call goes through byte-identical. Almost every call
 *      an agent makes is in this case, so the blast radius stays close to zero
 *      and `normalizedParams` keeps flowing untouched to skill-workshop
 *      approval, voice confirmation, trusted tool policies and every plugin
 *      hook below this step.
 *   2. **Only for `path` tools**, and only the parameter the extractor read.
 *   3. **Never for `apply_patch`.** Its paths arrive as host-derived
 *      `derivedPaths`, not as `params.path`; there is no parameter to rebind
 *      and writing one would invent a field the tool does not read. Its
 *      resolution already happens host-side before the gate sees it.
 *   4. **Never on a block.** A refused call is not rebound, because it is not
 *      going to be made.
 *
 * **What it does not close**, stated so the report does not overclaim: the
 * canonical path is link-free at the moment it is produced, but if the file
 * *at that path* is replaced afterwards, the tool opens the replacement. That
 * is a different attack, it needs write access to the target rather than to a
 * name pointing at it, and no parameter substitution can prevent it. The
 * remaining sliver inside this one is a path that does not exist yet, where
 * canonicalization resolves the parent and re-attaches the final segment: a
 * link created at that final segment between the decision and the open is
 * still followed by the tool.
 */
async function resolveGovernedParamBinding(
  event: ToolCallEvent,
  spec: GovernedToolSpec,
  cwd?: string,
  foreignRoots?: readonly string[],
): Promise<Record<string, unknown> | undefined> {
  if (spec.resourceKind !== "path") {
    return undefined;
  }
  // `apply_patch` carries host-derived paths instead of a path parameter.
  if (event.derivedPaths && event.derivedPaths.length > 0) {
    return undefined;
  }
  const key =
    typeof event.params.path === "string" && event.params.path.length > 0
      ? "path"
      : typeof event.params.file_path === "string" && event.params.file_path.length > 0
        ? "file_path"
        : undefined;
  if (!key) {
    return undefined;
  }
  const raw = event.params[key];
  if (typeof raw !== "string") {
    return undefined;
  }
  const resolved = await resolveGovernedPath(raw, cwd, foreignRoots);
  if (!resolved.redirected) {
    return undefined;
  }
  return { ...event.params, [key]: resolved.absolute };
}

/**
 * What an escalation's proposal says happened, which is also the approved rule's
 * description (T70), so it states the fact and nothing addressed to the approver
 * (finding 393). It used to end "Approving makes that permanent; rejecting leaves it
 * needing approval each time.", which the rule then carried as its title for good.
 */
export function escalationRequestReason(
  input: {
    agentId: string;
    toolName: string;
    resourceKind: string;
    resource: string;
    access?: string;
  },
  maxLength = Number.POSITIVE_INFINITY,
): string {
  const sentence = (resource: string) =>
    `Agent "${input.agentId}" asked to run "${input.toolName}" against ` +
    `${input.resourceKind} "${resource}"${input.access ? ` (${input.access})` : ""}.`;
  const whole = sentence(input.resource);
  if (whole.length <= maxLength) {
    return whole;
  }
  // The sentence becomes the approved rule's description, which is limited (T70). This
  // text is the system's, not a person's, so the quoted resource is shortened to fit; the
  // rule's own pattern still carries the resource exactly.
  const keep = Math.max(0, input.resource.length - (whole.length - maxLength) - 1);
  return sentence(`${input.resource.slice(0, keep)}…`);
}

/**
 * Files the rule an escalation's "allow always" is asking for, as a proposal.
 *
 * **Nothing here widens the policy.** It writes one pending rule request that
 * an Administrator or Root approves on the dashboard, where the approver is
 * signed in and the grant is recorded against them. That is the whole reason
 * this exists rather than a call to `addRule`: see the block on
 * `allowedDecisions` above, and finding 83.
 *
 * Three properties this function is responsible for, and each is a way it
 * could otherwise grant more than the operator saw:
 *
 *   1. **The pattern is the resource, escaped and anchored.** A rule pattern is
 *      a regular expression and a resource is a literal string, so handing one
 *      to the other unescaped would turn `.` into "any character" and let an
 *      approval permit a family of commands the prompt never showed. Through
 *      `escapeRegExp`, which anchors `^…$`, so approving grants exactly the
 *      string that was escalated and nothing else.
 *   2. **It is scoped to the agent that asked.** `agentId` is carried on the
 *      request, because a request without one asks for a rule binding *every*
 *      agent — an escalation about one agent must never quietly become an
 *      installation-wide grant.
 *   3. **It carries the access half for paths.** A read that was escalated
 *      proposes a read, not a read and a write.
 *
 *      **This claim was false when it was written** (finding 279). `access`
 *      reached this function and then went only into the `reason` prose, and
 *      `RuleRequest` had no field to hold it, so the rule an approval built
 *      carried none — and an absent `access` means *both directions*. Measured
 *      at the gate rather than reasoned about: escalate a read, approve the
 *      proposal, and a **write** to the same path came back allowed. The queue
 *      row said "(read)" the whole time, because `describeRequest` prints the
 *      reason. Of the three properties listed here, the two with tests behind
 *      them held and the one without did not.
 *
 * Best-effort by design: the grant has already been made by the host, and a
 * full queue or a failed write must not retract it. Failures are recorded.
 */
// **Exported since 2026-09-08 (finding 338).** The timed-out queue answers the
// same question this does, one moment later: an operator saying "that should
// have been allowed" needs a rule to exist, or the next identical attempt times
// out into the same queue. The dashboard's decide route calls this so that the
// judgement it records leads somewhere, which is what the panel's own hint has
// always said it did. Same proposal, same de-duplication, same "one party
// asked, another granted" — never a grant taken here.
export type EscalationProposalOutcome =
  | { status: "pending"; requestId: string }
  | { status: "queue-full"; limit: number; warning: string }
  | { status: "failed"; warning: string };

export async function proposeRuleFromEscalation(
  groupId: string,
  input: {
    agentId: string | undefined;
    resourceKind: ResourceKind;
    resource: string;
    toolName: string;
    access?: "read" | "write";
    /** The signed-in account whose answer filed this, when one did (C15). */
    answeredBy?: ApprovalAnswerer;
    /** The resource was stored redacted because it held a secret (a held decision, 454). */
    containsSecret?: boolean;
  },
): Promise<EscalationProposalOutcome> {
  // **No rule request that would have to carry a secret** (finding 454, QA of 2026-11-09). The
  // proposed pattern is the resource itself, so a token in a command travelled into
  // `rule-requests.json` and, once approved, `policy.json`, while the ledger masked it. Detected
  // by the ledger's own redaction, which changes no ordinary resource (probe:
  // `mg/qa-2026-11-09-evidence/redaction-probe.ts`), so every other proposal is filed as before.
  // The action itself is still allowed this once; only the standing rule is not requested.
  if (input.containsSecret === true || redactLedgerText(input.resource) !== input.resource) {
    return {
      status: "failed",
      warning:
        "No permission request was filed, because this action contains what looks like a password, key or token, and a rule for it would have to store that secret. To allow such actions without asking, an Administrator can write a rule on the Policy page that leaves the secret out.",
    };
  }
  const pattern = escapeRegExp(input.resource);
  const agentId = input.agentId?.trim();
  if (!agentId) {
    // **Refused rather than widened, and this is belt to the gate's braces.**
    // A rule request with no agent asks for a rule binding *every* agent, so
    // an escalation that could not name one would propose an installation-wide
    // grant — the opposite of what the operator was shown.
    //
    // It should be unreachable: the gate resolves a group from the agent id
    // before it can escalate, and no id means no group means a refusal several
    // hundred lines above this. That argument depends on a guard in another
    // function, and "scoped to the agent" is a claim worth being true by
    // construction rather than by inheritance.
    return {
      status: "failed",
      warning:
        "The permission request could not be saved because no agent was identified. Ask an Administrator to review the agent registration.",
    };
  }
  try {
    const request = await submitRuleRequest(groupId, {
      resourceKind: input.resourceKind,
      pattern,
      agentId,
      // The direction, on the request rather than only in the sentence below.
      ...(input.access ? { access: input.access } : {}),
      requestedBy: HITL_ACTOR,
      ...(input.answeredBy
        ? { answeredBy: input.answeredBy.name, answeredByRole: input.answeredBy.role }
        : {}),
      // The lifetime chosen beside "Always allow", asked for on the request (T86 D5).
      ...(input.answeredBy?.ttlMinutes ? { ttlMinutes: input.answeredBy.ttlMinutes } : {}),
      reason: escalationRequestReason(
        { ...input, agentId },
        requestReasonRoom({
          requestedBy: HITL_ACTOR,
          ...(input.answeredBy ? { answeredBy: input.answeredBy.name } : {}),
        }),
      ),
    });
    return { status: "pending", requestId: request.id };
  } catch (error) {
    // Recorded rather than swallowed: an operator who pressed "allow always"
    // and then finds nothing in the review queue is owed an explanation, and
    // the chain is where this layer keeps them — `src/governance/` has no
    // logger of its own on purpose.
    //
    // Guarded in turn, because the thing that just failed may be the same
    // thing this needs. A best-effort record that throws would take the
    // operator's grant down with it, which is the outcome the whole
    // best-effort shape exists to avoid.
    try {
      await appendLedgerEntry(groupId, {
        agentId,
        toolName: input.toolName,
        resourceKind: input.resourceKind,
        resource: input.resource,
        ruleId: "escalation-proposal-failed",
        decision: "ungoverned",
      });
    } catch {
      // Nothing left that can be trusted to record it. The grant stands.
    }
    return error instanceof RuleRequestCapacityError
      ? {
          status: "queue-full",
          limit: error.limit,
          warning: `The permission request was not saved. ${error.message}`,
        }
      : {
          status: "failed",
          warning:
            "The permission request could not be saved. Ask an Administrator to check Rule requests and the server's storage, then try again.",
        };
  }
}

/**
 * How long this escalation waits, in milliseconds.
 *
 * The agent's own override when it has one, the installation value otherwise.
 * Exported so it can be tested directly: it was inline at both call sites, and
 * an inline expression is only ever exercised by driving a real escalation and
 * waiting for it, which measures the clock rather than the lookup.
 *
 * **Folded on lookup**, because every agent key in the policy document is
 * stored canonical (finding 202) and reading one back with a raw id is exactly
 * how that fold gets defeated -- an override set for `Scout` and read for
 * `scout` would silently apply to nothing.
 */
export function resolveHitlTimeoutMs(
  doc: Pick<PolicyDocument, "agentHitlTimeout" | "hitlTimeoutSeconds">,
  agentId: string | undefined,
): number {
  const override =
    agentId === undefined ? undefined : doc.agentHitlTimeout?.[normalizeAgentId(agentId)];
  return Math.max(1, override ?? doc.hitlTimeoutSeconds) * 1000;
}

/**
 * A lookup from a resource to every spelling a rule may match it by.
 *
 * Returns a function rather than a map so the call sites read the same as they
 * did before, and so a resource kind with only one spelling costs nothing: for
 * commands and network resources the forms are the resource itself and no
 * filesystem work happens at all.
 *
 * The recorded resource is always the canonical one. Only matching sees both,
 * because an operator reading the ledger or a refusal wants the form the rest
 * of the system speaks, not whichever spelling happened to match.
 */
async function resolvePathMatchForms(
  spec: GovernedToolSpec,
  resources: readonly string[],
  cwd?: string,
  foreignRoots?: readonly string[],
): Promise<(resource: string) => readonly string[]> {
  if (spec.resourceKind !== "path") {
    return (resource) => [resource];
  }
  const byResource = new Map<string, readonly string[]>();
  for (const resource of resources) {
    if (byResource.has(resource)) {
      continue;
    }
    // Re-resolving a path already resolved once is the cost of this fix, and it
    // is one `realpath` per distinct resource on a call that has already done
    // several. Measured against the alternative — threading a second return
    // value through every extractor in `resource-extraction.ts` — this keeps
    // the change inside the gate, where the defect is.
    byResource.set(resource, (await resolveGovernedPathForms(resource, cwd, foreignRoots)).forms);
  }
  return (resource) => byResource.get(resource) ?? [resource];
}

/**
 * How the gate judges one part of a call on its own (T86 D2-A): the spec to use instead of
 * the tool's, and the refusal to give when no rule covers it, in place of a question. Only
 * the gate passes it, for the folder a command runs in.
 */
/**
 * A part of a call judged on its own: the folder a command runs in (T86 D2-A), or a request the
 * call led to that the agent did not name (T94, `follow-on-requests.ts`). A miss is refused, not
 * asked: one call carries one question.
 */
export type PartJudgement = {
  spec: GovernedToolSpec;
  refuseOnMiss: (resource: string) => string;
  /** How a follow-on request was reached (T94); written on every entry this judgement records. */
  via?: LedgerVia;
  /**
   * A page's own request (T94 D1): judged by denials only, as T7 judges what a search reaches.
   * Anything no denial covers goes ahead, and is not recorded.
   */
  denialsOnly?: boolean;
};

export async function evaluateGovernancePolicy(
  event: ToolCallEvent,
  ctx: ToolCallContext,
  part?: PartJudgement,
): Promise<GovernancePolicyDecision> {
  const spec = part?.spec ?? resolveGovernedToolForCall(event.toolName, event.params);
  const agentId = resolveEffectiveAgentId(ctx);
  // Written on every entry this judgement records: the agent's stated intent, and for a request
  // the agent did not name, how it was reached (T94).
  const callFields = { ...intentFields(ctx.sessionKey), ...(part?.via ? { via: part.via } : {}) };
  // ---------------------------------------------------------------------
  // **Whose rulebook? the question M5 added to the front of the gate.**
  //
  // Before per-group storage there was one policy document, so an agent id was
  // enough to know which rules applied. Now the document belongs to a group and
  // a tool call carries none: the hook gives us an agent id and a session key.
  // The registry is the only thing that knows, and `resolveAgentGroup` caches it
  // so the hot path still performs one policy read rather than two.
  //
  // **No group means refused, and that is mandatory registration** (M5). The
  // alternative, a shared fallback document for agents nobody registered,
  // keeps M4's ownership hole open: `assertAssignable` skips an agent it has no
  // record of, so the rule could be sidestepped by simply never registering.
  // Refusing removes the fallback the sidestep depends on.
  // ---------------------------------------------------------------------
  const groupId = await resolveAgentGroup(agentId);
  if (!groupId) {
    // A test process that never asked for a governance directory is not an
    // installation and has no operator to register anything, the same narrow
    // exemption `isUnconfiguredTestRun` already carves for the shipped posture,
    // and for the same reason. Production never reaches it.
    if (isUnconfiguredTestRun()) {
      return undefined;
    }
    // Recorded before it is refused, into the installation-scope ledger,
    // because there is no group ledger to record it in. See
    // `INSTALLATION_LEDGER_GROUP`. Requirement #5 asks for every action, and
    // "an unregistered agent tried to act" is exactly the one an operator needs.
    await appendLedgerEntry(INSTALLATION_LEDGER_GROUP, {
      agentId,
      sessionKey: ctx.sessionKey,
      ...callFields,
      toolName: event.toolName,
      resourceKind: spec?.resourceKind ?? "unknown",
      resource: "*",
      ruleId: "agent-not-registered",
      decision: "deny",
    });
    // **The reason names the remedy, deliberately.** An agent the host has and
    // governance does not is otherwise inert with no visible cause. Every call
    // failing for a reason nobody can see is this project's worst bug class, and
    // it would arrive here as a *consequence of a security decision*, which is
    // the hardest kind to diagnose. The message says what happened and who can
    // fix it, so the failure explains itself at the point it occurs.
    return {
      block: true,
      blockReason:
        `governance: agent "${agentId ?? "unknown"}" is not in the agent registry, so no ` +
        "policy applies to it. An Administrator must register it before it can act.",
    };
  }
  // A test process that never asked for a governance directory is not an installation
  // (`isUnconfiguredTestRun`): the exemption above for an unregistered agent, and the
  // one the `off` posture carried until T86 D4 removed it. Production never reaches it.
  if (isUnconfiguredTestRun()) {
    return undefined;
  }
  const doc = await loadPolicy(groupId);

  // Lockdown is checked before anything else, including before asking whether
  // this tool is one we know how to judge.
  //
  // The reverse order was a bypass: a locked agent could keep working through
  // any tool with no resource extractor, because the "nothing to evaluate"
  // return came first. An emergency stop that only covers the tools we happened
  // to enumerate is not an emergency stop. The whole point of the kill switch
  // is that it holds when the specific rules do not.
  // **`lockedButUnattributable` used to live here, and M5 made it unreachable.**
  //
  // Finding 81 refused a call carrying no agent id while any agent was locked,
  // because "an emergency stop that holds on some code paths and not others is
  // not an emergency stop". The refusal it asked for still happens. It just
  // happens earlier and for a broader reason. Reaching this point at all now
  // requires a resolved `groupId`, and a group is resolved *from* the agent id,
  // so `!agentId` cannot be true here. The condition was dead.
  //
  // The behaviour it protected has widened rather than gone: an unattributable
  // call is refused **always**, not only during an incident, because with a
  // policy document per organisation there is no longer a shared rulebook to
  // judge a caller that names no organisation. The bound the original comment
  // relied on, "with no agent locked, nothing changes at all", was the shared
  // document, not the lockdown list.
  //
  // Deleted rather than left in place, for the reason T28 records: in a gate, a
  // condition that cannot fire advertises a protection the control flow does
  // not provide, and the next reader has no way to tell which. Its ledger id
  // `kill-switch-unattributable` goes with it; the same call is now recorded as
  // `agent-not-registered` against the installation-scope trail, which is both
  // where it can be written and what actually happened.
  // ------------------------------------------------------------------
  // T6: a lockdown reaches what the locked agent started.
  //
  // Finding 96 recorded that stopping a parent left a **cross-agent** child
  // running, because the child's session key says nothing about where it came
  // from. It was carried as "blocked on the host". True of the hook payload,
  // which has no lineage in it, and false of this fork, which can read the
  // `spawnedBy` the host already records on the session entry.
  //
  // Evaluated only while something is locked, so the ordinary path pays
  // nothing: `findLockedAncestor` returns immediately on an empty list.
  // ------------------------------------------------------------------
  const lockedAncestor = findLockedAncestor(ctx.sessionKey, doc.lockedAgents);
  // Lineage that cannot be read while an incident is in force is *unproven*,
  // not *clear*. The same fail-closed choice finding 81 made for a call that
  // carries no agent id at all, and for the same reason.
  const lineageUnreadable = !lockedAncestor && lineageUnknown(ctx.sessionKey, doc.lockedAgents);
  if ((agentId && doc.lockedAgents.includes(agentId)) || lockedAncestor || lineageUnreadable) {
    await appendLedgerEntry(groupId, {
      agentId,
      sessionKey: ctx.sessionKey,
      ...callFields,
      toolName: event.toolName,
      resourceKind: spec?.resourceKind ?? "unknown",
      resource: "*",
      // **Three distinct ids**, so an auditor counting kill-switch hits can
      // separate "we stopped the agent you named" from the two ways a call is
      // stopped *because of* that agent without being it: a proven locked
      // ancestor, and a lineage that could not be read while the incident was
      // in force. The second is a coverage gap being handled safely, and it
      // should be countable rather than read as an ordinary hit.
      //
      // _(Two comments were stacked here and the surviving one said "Four
      // distinct ids", which the code has never had since
      // `kill-switch-unattributable` was deleted. The comment two hundred
      // lines above records that deletion and this one was not updated with it.
      // Corrected 2026-09-01.)_
      ruleId: lockedAncestor
        ? "kill-switch-lineage"
        : lineageUnreadable
          ? "kill-switch-lineage-unknown"
          : "kill-switch",
      decision: "deny",
    });
    // Lockdown blocks in every posture except `off`, monitor included.
    //
    // Monitor means "policy *decisions* are recorded, not acted on". The kill
    // switch is not a policy decision. It is a person deciding, during an
    // incident, that this agent stops now. Treating it as something monitor
    // mode suspends made the emergency stop merely advisory, and once monitor
    // became the default posture that meant a fresh installation shipped with
    // an emergency stop that did not stop anything.
    //
    // `off` still exempts it, because `off` means the gate is not running at
    // all and says so plainly.
    return {
      block: true,
      // Each says it is a refusal and that nothing was done: the model reads it as the tool's
      // result, and the bare phrase was once reported as a file's contents (2026-12-02).
      blockReason: lockedAncestor
        ? lockedAncestorRefusal(lockedAncestor.agentId)
        : lineageUnreadable
          ? lockedLineageUnknownRefusal()
          : lockedActionRefusal(agentId),
    };
  }

  // ---------------------------------------------------------------------
  // The per-agent Codex permission (§3.5.62).
  //
  // Checked here, after the posture and the lockdown, before any rule, because
  // it is a question about **whether this agent may be running here at all**,
  // not about what it may do. An agent on a runtime it is not permitted to use
  // should be refused uniformly rather than judged rule by rule on a path where
  // a denial cannot be fully enforced.
  //
  // **It sat above the lockdown until 2026-08-31, and that was finding 152.**
  // The outcome was the same either way, a locked, unpermitted agent on Codex
  // was refused by whichever branch ran first, but the *ledger entry* was not.
  // It read `agent-not-permitted-on-codex`, so an investigation asking the one
  // question an emergency stop exists to answer, did it hold? got a true
  // sentence about the wrong subject. Nothing else in this function is allowed
  // to answer before the kill switch does, and the comment above the lockdown
  // block has said so since finding 81; this branch was written past it.
  //
  // `ctx.nativeHarness` is set by `pre_tool_use`, the relay site this branch
  // reads. On the in-process runtime it is absent and this whole branch is
  // skipped, so the ordinary path pays one property read.
  //
  // **Refusing rather than degrading is the point.** T7's prevention half cannot
  // run on that backend, so an agent whose denials matter must not silently get
  // the weaker enforcement, which is exactly what happened before this existed.
  //
  // **It blocks in monitor mode, and that is deliberate** (stated because the
  // two neighbouring always-block branches state it and this one did not,
  // finding 151). Monitor means policy *decisions* are recorded rather than
  // acted on. This is not a policy decision: it is the answer to "may this agent
  // be on this runtime at all", which is the same kind of question the kill
  // switch asks, and monitor does not suspend that either. Degrading to
  // record-only here would be the exact failure the control exists to prevent,
  // an agent running unenforced on the backend where enforcement is weakest,
  // with a ledger that says so and nothing that stops it. `off` still exempts
  // it, because `off` means the gate is not running at all and says so plainly.
  // ---------------------------------------------------------------------
  if (ctx.nativeHarness) {
    const record = agentId ? await findAgent(agentId) : undefined;
    if (record?.codexAllowed !== true) {
      await appendLedgerEntry(groupId, {
        agentId,
        sessionKey: ctx.sessionKey,
        ...callFields,
        toolName: event.toolName,
        resourceKind: spec?.resourceKind ?? "unknown",
        resource: "*",
        ruleId: "agent-not-permitted-on-codex",
        decision: "deny",
      });
      return {
        block: true,
        blockReason:
          `governance: agent "${agentId ?? "unknown"}" is not permitted to run on the ` +
          "Codex backend, where denied search results cannot be withheld. An " +
          "Administrator can permit it in the agent's settings.",
      };
    }
  }

  if (!spec) {
    // No resource extractor for this tool, so no policy can be applied, but
    // the action still happened, and design requirement #5 asks for a record
    // of *all* agent actions, not only the ones we know how to judge. Logging
    // it as `ungoverned` is what makes coverage gaps visible instead of
    // invisible: an auditor can ask which tools are slipping past the policy.
    await appendLedgerEntry(groupId, {
      agentId,
      sessionKey: ctx.sessionKey,
      ...callFields,
      toolName: event.toolName,
      resourceKind: "unknown",
      resource: summarizeUngovernedParams(event.params),
      ruleId: "no-extractor",
      decision: "ungoverned",
    });
    return undefined;
  }

  // A message carrying a credential is refused before any rule, as a core denial is, and in
  // monitor too (decision 11): no rule or approval may send a password, key or token out. Each
  // file it attaches is then judged as a read, and handed on as the path judged (M11).
  const caller = { agentId, sessionKey: ctx.sessionKey };
  const gate = evaluateGovernancePolicy;
  const outbound = part
    ? undefined
    : await judgeOutboundMessage({ groupId, spec, event, ctx, caller, callFields, gate });
  if (outbound && "block" in outbound) {
    return outbound;
  }

  // ---------------------------------------------------------------------
  // **The folder a command runs in is judged first, as a read of that folder** (T86 D2-A,
  // Kinan, 2026-10-11). A command was judged as text only, so an allowed `pwd` or `git log`
  // ran in any folder the agent named. The folder is judged against the path rules, core
  // denials included, through this same gate, and recorded as a path entry beside the
  // command's. Where no rule covers it the command is **refused, not put to a person**: one
  // call can carry only one question, and a question about the folder would let an unlisted
  // command run unasked (the precedent of search results, which have no approval path and
  // are withheld). The refusal says how to go on: leave the folder out, or ask for a rule.
  // ---------------------------------------------------------------------
  const workingFolder = part ? undefined : commandWorkingFolder(event.toolName, event.params);
  if (workingFolder !== undefined) {
    const folderDecision = await evaluateGovernancePolicy(
      { toolName: event.toolName, params: { path: workingFolder } },
      ctx,
      {
        spec: WORKING_FOLDER_SPEC,
        refuseOnMiss: (folder) =>
          `governance: the folder "${folder}" this command would run in is not covered by a ` +
          "path rule (default-deny). Leave the working folder out to run it in the agent's " +
          "own folder, or ask an Administrator for a path rule that allows reading that folder.",
      },
    );
    // Only a refusal counts here. An allowed folder may come back carrying the canonical
    // path for a path tool (T23); a command is not a path tool and is handed nothing.
    if (folderDecision && "block" in folderDecision) {
      // The command is recorded as well, refused because of its folder, so the record says
      // what the agent tried to run there (QA of D2: the folder alone was recorded). Not
      // judged: a judgement could record a question nobody was asked.
      for (const resource of await spec.extract(event, ctx.cwd)) {
        await appendLedgerEntry(groupId, {
          agentId,
          sessionKey: ctx.sessionKey,
          ...callFields,
          toolName: event.toolName,
          resourceKind: spec.resourceKind,
          resource,
          ruleId: "working-folder-refused",
          decision: "deny",
        });
      }
      return folderDecision;
    }
  }

  // ---------------------------------------------------------------------
  // **Order matters here, and the first version of T23 had it wrong.**
  //
  // The binding used to be computed *after* `spec.extract`, from the agent's
  // original string, so the gate resolved that string twice, independently.
  // A link swapped between the two resolutions would have the extractor judge
  // one file while the binding handed over another: T23's own defect,
  // reintroduced inside the gate it was written to fix, in a window measured
  // in microseconds rather than milliseconds. Narrower is not closed, which is
  // the argument T23 already makes against re-resolving before the open
  // (QA round seventeen, finding 116).
  //
  // Resolving first and extracting from the **bound** parameters removes it.
  // The second resolution then operates on a canonical, link-free path, so it
  // resolves to itself and cannot disagree with the first: what the rules are
  // matched against and what the tool is handed are the same file by
  // construction rather than by timing.
  // Other agents' workspaces nested inside this one, which are not this agent's
  // project however they are spelled (finding 385). Paths only.
  const foreignRoots = spec.resourceKind === "path" ? nestedAgentWorkspaceRoots(ctx.agentId) : [];
  const paramBinding =
    outbound?.params ?? (await resolveGovernedParamBinding(event, spec, ctx.cwd, foreignRoots));
  const judgedEvent = paramBinding ? { ...event, params: paramBinding } : event;
  const resources = await spec.extract(judgedEvent, ctx.cwd, foreignRoots, caller);
  // **Both spellings of every path resource, matched against; one of them
  // recorded** (finding 253).
  //
  // A file inside the workspace has two legitimate names — `work/secrets/key`
  // and `C:/Users/kinan/work/secrets/key` — and which one a rule has to be
  // written in depended on the *session's* working directory, which the person
  // writing the rule does not know. So a rule spelled the other way matched
  // nothing, silently. See `resolveGovernedPathForms` for why testing both is
  // safe and why it cannot reopen the traversal hole.
  //
  // Only paths have a second spelling: a command or a URL is one string.
  const matchForms = await resolvePathMatchForms(spec, resources, ctx.cwd, foreignRoots);
  if (resources.length === 0) {
    // A governed tool whose payload yielded nothing to check. Typically a
    // shape the extractor does not recognise. We still do not fail closed on
    // our own extraction gap (every other check underneath still applies),
    // but the attempt is recorded so the blind spot is discoverable rather
    // than silent.
    await appendLedgerEntry(groupId, {
      agentId,
      sessionKey: ctx.sessionKey,
      ...callFields,
      toolName: event.toolName,
      resourceKind: spec.resourceKind,
      resource: summarizeUngovernedParams(event.params),
      ruleId: "no-resource-extracted",
      decision: "ungoverned",
    });
    return undefined;
  }
  // Each resource's canonical URL, by position, for `url` rules (T93); empty for tools that
  // have none, so every `url` rule simply fails to match their resources.
  const urls = spec.extractUrls?.(judgedEvent) ?? [];
  const matches = (rule: PolicyRule, index: number, resource: string) =>
    ruleMatchesResource(rule, matchForms(resource), urls[index]);

  // A denial of a kind this build does not know cannot be judged, and ignoring it would
  // lift a restriction in silence (T93 D6, `unjudgeableDenial`): refuse instead.
  const unjudgeable = unjudgeableDenial(doc.rules);
  if (unjudgeable) {
    await appendLedgerEntry(groupId, {
      agentId,
      sessionKey: ctx.sessionKey,
      ...callFields,
      toolName: event.toolName,
      resourceKind: spec.resourceKind,
      resource: resources[0] ?? "*",
      ruleId: unjudgeable.id,
      decision: "deny",
    });
    return {
      block: true,
      blockReason:
        `governance: the policy holds a deny rule of kind "${unjudgeable.resourceKind}", ` +
        "which this version cannot apply, so every governed action is refused until an " +
        "Administrator removes that rule or the newer version is installed again.",
    };
  }

  // ---------------------------------------------------------------------
  // Core denials, first and unconditionally.
  //
  // Evaluated before allow rules, before the posture is consulted, and before
  // any per-agent override. Two properties depend on this position:
  //
  //   * **Deny beats allow.** The tier exists so a restriction survives a later
  //     broad grant. Checking allows first and denies second would make that
  //     false the moment somebody wrote a wide rule.
  //   * **Monitor does not suspend them.** Monitor means policy *opinions* are
  //     recorded rather than acted on. These are the restrictions the
  //     installation declines to merely have an opinion about. When this was
  //     written a User could switch their own agent into monitor; T4 moved that
  //     to the Administrator, and the argument still holds at any tier: the
  //     alternative would make monitor a one-click lift of every core protection.
  // ---------------------------------------------------------------------
  //
  // **Every** deny rule, not only core ones. Restricting this pass to
  // `tier === "core"` left a deny rule at any other tier falling between two
  // stools: the allow pass excludes anything with `effect: "deny"`, and this
  // pass excluded anything not core, so the rule was dropped entirely. An
  // operator would see their restriction listed in the policy and have it do
  // nothing whatsoever. The worst possible failure for a rule whose purpose is
  // to forbid. Core and non-core denials differ in *mutability*, not in force.
  //
  // Agent scoping and expiry apply here exactly as they do to allowances.
  // Without the scope check a deny written for one agent silently became
  // installation-wide, which is the mirror image of the agent-scoped allow bug
  // fixed earlier and just as surprising.
  const now = Date.now();
  const denials = doc.rules.filter(
    (rule) =>
      rule.effect === "deny" &&
      ruleKindJudges(rule.resourceKind, spec.resourceKind) &&
      accessMatches(rule, spec) &&
      !isRuleExpired(rule, now) &&
      (rule.agentId === undefined || rule.agentId === agentId),
  );
  // Every denied resource is recorded before the block is returned, not just
  // the first one.
  //
  // The allow pass below has evaluated all of its resources since QA round 1
  // (finding 5: "record 100% of policy decisions", and show the full blast
  // radius of a multi-path edit). The deny pass returned on the first match, so
  // a patch touching three forbidden files was recorded as touching one. The
  // same defect the allow pass had, in the half of the engine that matters more,
  // and it went unnoticed because a blocked call feels like it needs only one
  // reason. It needs one reason and a complete record.
  //
  // Resources that no denial matched are deliberately *not* recorded here: they
  // were never decided, because the call is refused before they are reached.
  const refusals: Array<{ resource: string; index: number; rule: (typeof denials)[number] }> = [];
  for (const [index, resource] of resources.entries()) {
    const denied = denials.find((rule) => matches(rule, index, resource));
    if (denied) {
      refusals.push({ resource, index, rule: denied });
    }
  }
  const first = refusals[0];
  if (first) {
    for (const refusal of refusals) {
      await appendLedgerEntry(groupId, {
        agentId,
        sessionKey: ctx.sessionKey,
        ...callFields,
        toolName: event.toolName,
        resourceKind: spec.resourceKind,
        resource: refusal.resource,
        ...recordedUrl(urls[refusal.index]),
        ruleId: refusal.rule.id,
        decision: "deny",
      });
    }
    // The reason names the first refusal. Reporting all of them would put an
    // agent-controlled list into a string the model reads back, and one
    // concrete reason is what an operator needs; the rest are in the ledger.
    // A `url` rule's refusal names the address it judged (masked), not just the host.
    const firstUrl = urls[first.index];
    const refused =
      first.rule.resourceKind === "url" && firstUrl
        ? `url "${clampRecordedResource(maskUrlForRecord(firstUrl))}"`
        : // Matched whole, quoted capped (finding 453): the agent reads its own text back.
          `${spec.resourceKind} "${clampRecordedResource(first.resource)}"`;
    return {
      block: true,
      blockReason:
        `governance: ${refused} is refused by a ` +
        `${first.rule.tier ?? "admin"}-tier deny rule (${first.rule.description})` +
        (first.rule.tier === "core" ? ". Core rules cannot be overridden by policy." : "."),
    };
  }

  // A page's own request is judged by denials only (T94 D1, the T7 precedent): none matched, so
  // it goes ahead, unasked and unrecorded. Not an agent action; recording it would bury those.
  if (part?.denialsOnly) {
    return undefined;
  }

  // Per-agent HITL override (design doc §1.6), falling back to the
  // installation default when this agent has none.
  // The per-user axis costs a second file read, so it is only consulted when
  // somebody has actually set one. An installation that does not use the
  // feature pays nothing for it on the gate's hot path.
  const askedBy = await resolveAskingAccounts(agentId, doc, ctx.sessionKey);
  const askMode = resolveAskMode(doc, agentId, askedBy);
  const activeRules = doc.rules.filter(
    (rule) =>
      ruleKindJudges(rule.resourceKind, spec.resourceKind) &&
      // Deny rules are handled above; only allowances participate here, or a
      // core denial would read as a grant.
      rule.effect !== "deny" &&
      accessMatches(rule, spec) &&
      !isRuleExpired(rule, now) &&
      // A rule authorizes an agent only if it is global (no agentId) or was
      // written for this exact agent. Without this check an agent-scoped rule
      // would authorize every agent, silently converting a delegated,
      // single-agent grant into an installation-wide one.
      (rule.agentId === undefined || rule.agentId === agentId),
  );

  // Every resource in the call is evaluated and recorded before any verdict is
  // returned. Returning early on the first miss would leave the remaining
  // resources unaudited, which breaks the "record 100% of policy decisions"
  // requirement and hides the full blast radius of a multi-path edit.
  let firstMiss: string | undefined;
  let firstMissUrl: string | undefined;
  const misses: string[] = [];
  // A miss is refused under the strict ask setting, and always for a part of a call judged
  // on its own (the folder a command runs in, T86 D2-A).
  const refusesMiss = askMode === "off" || part !== undefined;
  // The shipped listing rule vouches only for a folder inside the project, links followed (L2).
  const leavesProject = await Promise.all(
    resources.map((resource) =>
      spec.resourceKind === "command" && !part
        ? listingLeavesProject(resource, ctx.cwd, workingFolder)
        : Promise.resolve(false),
    ),
  );
  for (const [index, resource] of resources.entries()) {
    const matched = activeRules.find(
      (rule) =>
        matches(rule, index, resource) &&
        !(leavesProject[index] && isShippedProjectListingRule(rule)),
    );
    // The recorded decision is always what the policy actually concluded.
    // Monitor mode changes whether we *act* on it, never what we write down,
    // a dry run whose log says "ask" when the rule says "deny" would make the
    // audit trail useless for predicting the effect of switching to enforce.
    const decision: LedgerDecision = matched ? "allow" : refusesMiss ? "deny" : "ask";

    await appendLedgerEntry(groupId, {
      agentId,
      sessionKey: ctx.sessionKey,
      ...callFields,
      toolName: event.toolName,
      resourceKind: spec.resourceKind,
      resource,
      ...recordedUrl(urls[index]),
      ruleId: matched?.id ?? "default-deny",
      decision,
    });

    // Every miss is kept for the question (decision 11); the first is the one asked about.
    if (!matched && misses.push(resource) === 1) {
      firstMiss = resource;
      firstMissUrl = urls[index];
    }
  }

  // The posture that applies to *this* agent: its own override when set,
  // otherwise the installation setting. Monitor reaching here suspends only
  // baseline and admin verdicts. Core denials already returned above.
  const effectiveMode = effectivePosture(doc, agentId);
  if (firstMiss === undefined || effectiveMode === "monitor") {
    // Allowed. `undefined` unless the path was redirected, so the overwhelmingly
    // common case returns exactly what it always returned (T23).
    //
    // Monitor is included on purpose. The posture suspends *verdicts*, not
    // resolution: an agent being observed rather than enforced against should
    // still open the file the ledger says it opened, or the record is of a
    // different call than the one that happened.
    return paramBinding ? { params: paramBinding } : undefined;
  }

  // A bare block, not an `if`, and the distinction is why there is no trailing
  // `return` after it (T28).
  //
  // Reaching here means `firstMiss` is a real resource and the posture is not
  // monitor, because the `if` above returned in both of those cases. The block
  // exists only to name that resource; every branch inside it returns, and so
  // does every branch before it. Posture `off`, lockdown, no extractor, no
  // resource extracted, a denial, and the allow path. **The function is
  // exhaustive**, which is the property that matters in a gate: there is no
  // path through it that reaches the end without having decided something.
  //
  // A `return undefined;` used to sit below this block, left behind when an
  // `if (firstMiss !== undefined)` became the bare block that no longer needs
  // one. `oxlint` reported it as unreachable, and it is worth more than a lint
  // fix: in this file `undefined` means *allowed*, so a dead line at the bottom
  // of the gate read as a default-allow that could never fire. This project has
  // twice shipped code that advertised a property it did not have, an
  // unreachable validator branch (finding 112) and an exported function nothing
  // called (finding 113), and a dead allow at the end of the policy engine
  // would have been the worst-placed member of that family. Removed rather than
  // silenced, and this comment is here so it does not come back the next time
  // somebody expects a trailing return.
  {
    const resource = firstMiss;
    const hitlTimeoutMs = resolveHitlTimeoutMs(doc, agentId);
    if (refusesMiss) {
      return {
        block: true,
        blockReason: part
          ? part.refuseOnMiss(resource)
          : `governance: ${spec.resourceKind} "${clampRecordedResource(resource)}" is not on the allowlist (default-deny)`,
      };
    }

    // "before permission becomes permanent" until T86 D5 (2026-10-11): an approved request
    // can now grant a rule with a lifetime, so the sentence says what is true either way.
    const explanation =
      '"Always allow" allows this action once and requests permission for future attempts. An Administrator must approve the request before the action is allowed again without asking.';
    // When the question was put, so one that ends is recorded with the wait it
    // really had rather than the configured window.
    const askedAtMs = Date.now();
    // Whose folder it is, when it is another agent's: the one fact that should give the
    // person deciding pause, and the path alone did not say it (finding 408). Before the
    // path, so the truncation below can shorten the path but never drop this.
    const holder =
      spec.resourceKind === "path" ? await otherAgentHoldingPath(agentId, resource) : undefined;
    // Written by the shared helpers because the approval route reads the holder back out of
    // this text to decide who may allow it (`foreign-folder-approval.ts`).
    // A network question names the address as well as the host (T93), so the person deciding
    // sees which page was asked for; "Always allow" still proposes a rule for the host (D4).
    const target = holder
      ? foreignFolderTarget(holder, resource)
      : `${spec.resourceKind} "${resource}"` +
        (firstMissUrl ? ` (${maskUrlForRecord(firstMissUrl)})` : "");
    // A message adds every recipient the answer releases, its files and its text (decision 11).
    const question = escalationQuestion(agentId ?? "unknown", event.toolName, target);
    const { title, text: actionDescription } = escalationText(spec, judgedEvent, question, misses);
    return {
      requireApproval: {
        // The dashboard answers every escalation the gate raises, from any channel (T86 D7):
        // this marks it as the gate's, see `approval-origin.ts`.
        pluginId: GOVERNANCE_APPROVAL_PLUGIN_ID,
        title,
        description: `${truncateUtf16Safe(actionDescription, PLUGIN_APPROVAL_DESCRIPTION_MAX_LENGTH - explanation.length - 1)} ${explanation}`,
        detail: truncatePluginApprovalDetail(actionDescription),
        severity: "warning",
        // Bound the wait. OpenClaw's approval machinery already fails closed
        // on timeout; supplying the window makes the bound ours to configure
        // rather than inherited. Per-agent when one is set, installation-wide
        // otherwise; both call sites read the same resolver so they cannot
        // disagree about how long the operator was actually given.
        timeoutMs: hitlTimeoutMs,
        // ---------------------------------------------------------------
        // **`allow-always` is offered again as of 2026-09-06, and it does not
        // write a rule.** Finding 83 removed it, and the reason it gave still
        // holds: answering it used to call `addRule`, so one button on an
        // escalation wrote a permanent rule into `policy.json`. On a chat
        // deployment that button renders in Discord or Telegram, and whoever
        // presses it holds no governance account, sits in none of the four
        // tiers, and is authenticated only by that platform's access controls.
        // The approval machinery still reports a decision and not a person, so
        // that objection is as true now as it was then.
        //
        // What changed is the answer, not the analysis. `allow-always` now
        // **files a rule request** — a proposal, not a grant. The action is
        // permitted in the moment exactly as `allow-once` permits it, and the
        // permanent widening happens only when an Administrator or Root
        // approves it on the dashboard, signed in, named, and recorded against
        // them. Requirement 5's "administrative approval" keeps meaning what it
        // says: one party asked, another granted.
        //
        // The request itself is filed under `HITL_ACTOR`, a labelled origin
        // rather than an invented account, for the same reason `host-prompt`
        // exists (T57): an entry that announces attribution is missing invites
        // the question, and one naming an account answers it wrongly. **Unless an
        // account did answer (C15, 2026-09-19):** since T68 a dashboard escalation
        // is answered by a signed-in governance account, and the request then
        // names it in `answeredBy` while keeping this origin for its queue budget.
        // ---------------------------------------------------------------
        allowedDecisions: ["allow-once", "allow-always", "deny"],
        onResolution: async (resolutionDecision) => {
          // A timeout means nobody answered; a cancellation means the question
          // ended before anyone could (the run stopped, or no surface could show
          // it). Either way the action is already denied by the host; preserve
          // the question so the operator can answer it later, instead of the
          // agent silently failing with no trace of what it was blocked from
          // doing. **Recorded as what happened**: both were filed as a timeout
          // that waited the full window, including questions nobody was shown.
          if (resolutionDecision === "timeout" || resolutionDecision === "cancelled") {
            await recordTimedOutEscalation(groupId, {
              agentId: agentId ?? "unknown",
              ...(ctx.sessionKey ? { sessionKey: ctx.sessionKey } : {}),
              toolName: event.toolName,
              resourceKind: spec.resourceKind,
              resource,
              // The direction, so a late "Would allow" asks for what was asked (T47 6b.4).
              ...(spec.access ? { access: spec.access } : {}),
              waitedMs: Date.now() - askedAtMs,
              endedBy: resolutionDecision,
            });
            await appendLedgerEntry(groupId, {
              agentId,
              sessionKey: ctx.sessionKey,
              ...intentFields(ctx.sessionKey),
              toolName: event.toolName,
              resourceKind: spec.resourceKind,
              resource,
              ...recordedUrl(firstMissUrl),
              ruleId: resolutionDecision === "cancelled" ? "hitl-cancelled" : "hitl-timeout",
              decision: "deny",
            });
            return undefined;
          }
          // **`allow-always` grants this call and proposes the rule.** The
          // grant is the host's, already made by the time this runs; what
          // happens here is the proposal, and it is deliberately best-effort:
          // the operator approved the action, so a queue that is full or a
          // write that fails must not retract a grant they were given. The
          // failure is recorded instead of being swallowed.
          const proposal =
            resolutionDecision === "allow-always"
              ? await proposeRuleFromEscalation(groupId, {
                  agentId,
                  resourceKind: spec.resourceKind,
                  resource,
                  toolName: event.toolName,
                  ...(spec.access ? { access: spec.access } : {}),
                  // Named when a signed-in governance account answered (C15); the
                  // approval hook runs this callback inside that approval's id.
                  answeredBy: takeResolvingApprovalAnswerer(),
                })
              : undefined;
          const finalDecision: LedgerDecision = resolutionDecision === "deny" ? "deny" : "allow";
          await appendLedgerEntry(groupId, {
            agentId,
            sessionKey: ctx.sessionKey,
            ...intentFields(ctx.sessionKey),
            toolName: event.toolName,
            resourceKind: spec.resourceKind,
            resource,
            ...recordedUrl(firstMissUrl),
            ruleId: "default-deny",
            decision:
              resolutionDecision === "allow-once" || resolutionDecision === "allow-always"
                ? "allow"
                : finalDecision,
          });
          // **Warnings only** (T60, 2026-09-11). The card said before the press
          // that "Always allow" allows this once and asks an Administrator, so
          // repeating that as a dialog after every approval would put a second
          // modal on the most common path. What the card could not know in
          // advance is that the request failed to save — that is the message.
          return proposal && proposal.status !== "pending"
            ? { severity: "warning", message: `Allowed this action once. ${proposal.warning}` }
            : undefined;
        },
      },
      // If the human approves, the tool is handed the path the escalation
      // described, not the string that produced it. An approval prompt naming
      // one file while the call opens another would make the audit trail and
      // the operator's consent disagree, which is the same defect this whole
      // task is about, one layer up (T23).
      ...(paramBinding ? { params: paramBinding } : {}),
    };
  }
}
