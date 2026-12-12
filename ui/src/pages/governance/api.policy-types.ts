// The policy document and its rules as the dashboard reads them. Moved from `api.ts` on
// 2026-12-09 to keep that file within its line limit; `api.ts` re-exports every name.

/**
 * A rule that binds an agent, and why it does.
 *
 * `scope` is not presentation. It is the difference between "removing this
 * affects every agent" and "removing this affects one workload", which an
 * operator needs before they act rather than after.
 */
export type GovernanceAppliedRule = {
  rule: GovernancePolicyRule;
  scope: "global" | "agent";
};

export type GovernanceAgentPosture = {
  agentId: string;
  mode: GovernancePolicyDocument["mode"];
  modeIsOverride: boolean;
  ask: GovernancePolicyDocument["ask"];
  askIsOverride: boolean;
  lockedDown: boolean;
};

export type GovernanceAgentPolicyView = {
  posture: GovernanceAgentPosture;
  rules: GovernanceAppliedRule[];
  summary: {
    total: number;
    global: number;
    agentSpecific: number;
    denies: number;
    allows: number;
  };
};

export type GovernanceRuleTargets = {
  scope: "global" | "agent";
  agentIds: string[];
  /** A global rule also binds agents nobody has created yet. */
  bindsFutureAgents: boolean;
  /** True when the list was narrowed to the caller's assigned agents. */
  scopedToAssignment: boolean;
};

export type GovernancePolicyRule = {
  id: string;
  resourceKind: "command" | "path" | "network" | "url";
  pattern: string;
  /** Why the rule exists. Every stored rule carries one (T70); it is the rule's title. */
  description: string;
  createdAt: string;
  expiresAt?: string;
  createdBy?: string;
  /** Absent = global rule binding every agent. */
  agentId?: string;
  /** Absent means `allow`. A deny rule forbids, and outranks every allowance. */
  effect?: "allow" | "deny";
  /** Absent means both directions. Only meaningful on a `path` rule. */
  access?: "read" | "write";
  /**
   * Which shipped tier the rule belongs to; absent means an operator wrote it.
   *
   * `core` rules are immutable at runtime, so the page must not offer a delete
   * control that the server is going to refuse.
   */
  tier?: "core" | "baseline" | "admin";
};

export type GovernancePolicyDocument = {
  /** 2 since every rule gained a required description (T70); 3 since the baseline hosts (T86 D3). */
  version: 3;
  mode: "enforce" | "monitor";
  ask: "off" | "on-miss";
  /** Per-agent overrides of `ask`; absent key means the agent uses the default. */
  agentAsk: Record<string, "off" | "on-miss">;
  /**
   * Per-**account** overrides of `ask`, keyed by canonical account name.
   *
   * **The server has always sent this and this type never declared it**
   * (finding 140), so the dashboard could not display per-user overrides, let
   * alone set one. Keyed canonically because folding lowercases: a check on the
   * raw name would pass `__PROTO__` and store `__proto__`.
   */
  userAsk: Record<string, "off" | "on-miss">;
  /**
   * Per-agent posture overrides; absent key means the agent follows `mode`. Never
   * `off`: the server refuses it and drops a hand-edited one on load (T86 D4).
   */
  agentMode: Record<string, "enforce" | "monitor">;
  hitlTimeoutSeconds: number;
  /**
   * Per-agent approval timeouts in seconds; absent key means the installation value.
   * Sent by the server all along and never declared here, so no screen showed one
   * (finding 413); scoped to the reader's agents since finding 412.
   */
  agentHitlTimeout?: Record<string, number>;
  rules: GovernancePolicyRule[];
  lockedAgents: string[];
  /** Core rule ids Root has switched off. Self-protecting rules never appear. */
  disabledCoreRules?: string[];
  /** Those rules whole, so the page can name them and switch them back on (finding 367). */
  switchedOffCoreRules?: GovernancePolicyRule[];
};

export type GovernanceRuleConflict = {
  kind:
    | "already-permanent"
    | "duplicate"
    | "covered-by-catch-all"
    | "narrower-than-global"
    /** A deny rule refuses this already, and denials are evaluated first. */
    | "overridden-by-deny"
    /** An identical temporary rule exists, and this one outlives it (Kimi QA 1, bug 8). */
    | "extends-time-limited";
  existingRuleId: string;
  existingPattern: string;
  message: string;
};
