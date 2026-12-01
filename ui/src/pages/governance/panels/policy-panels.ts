// The policy panels: the rule list and its filter, the authoring form, the
// agent-to-policy lookup, and the two notices a write can produce.
//
// ## Why these belong together
//
// The fourth and last seam the HTTP routes were split along. What remains in
// `governance-dashboard-api.ts` after that split is "the policy document, and
// the dispatcher", and this file is its view. Everything here reads or edits
// the same object: the rules, their scope, their lifetime, the posture that
// frames them, and the two answers `policy-projection.ts` gives about them,
// *what binds this agent?* and *which agents does this rule bind?*
//
// It is the largest panel module, and deliberately not split further. The rule
// list, the filter above it and the form below it are one screen an operator
// works in a single motion: write a rule, see it appear, narrow the list to
// check it. Splitting a workflow across files to even out line counts is the
// mistake the T16 write-up warns about. The seam is the subject, not the size.
//
// ## The two notices, and why they live here rather than at the top of the page
//
// `renderConflictNotice` and `renderRuleWarnings` are rendered near the top of
// the page but belong to this module because they are *produced by* authoring a
// rule and mean nothing without it. A conflict names the earlier rule that
// already decides the pattern; a warning names what a rule would grant. Keeping
// them beside the form that raises them is what stops the wording drifting
// away from the control it describes. The failure mode the "Add an allow rule"
// heading had after R5 made denials authorable, found by writing the first
// component tests.
//
// `renderRuleWarnings` takes its data directly rather than the whole props
// object: it reads exactly one field, and saying so in the signature is worth
// more than consistency with its neighbours.
import { html, nothing, type TemplateResult } from "lit";
import {
  renderSettingsEmpty,
  renderSettingsRow,
  renderSettingsSection,
  renderSettingsSegmented,
  renderSettingsValue,
} from "../../../components/settings-ui.ts";
import { t } from "../../../i18n/index.ts";
import { MAX_RULE_DESCRIPTION_LENGTH } from "../api.policy-writes.ts";
import type {
  GovernanceAgentAccess,
  GovernanceAgentPolicyView,
  GovernanceIdentity,
  GovernancePolicyDocument,
  GovernancePolicyRule,
  GovernanceRuleTargets,
  GovernanceUserRecord,
} from "../api.ts";
import { canManageAgent, canRemoveRule, canWritePolicy, hasAgentToGovern } from "../identity.ts";
import {
  EMPTY_RULE_FILTER,
  filterRules,
  isRuleFilterEmpty,
  ruleScopes,
  type RuleFilter,
} from "../rule-filter.ts";
import { patternPlaceholderFor, renderKindOptions, RULE_KINDS } from "../rule-kind-hints.ts";
import type { PanelEffects } from "./account-panels.ts";
import { renderRuleTargets } from "./agent-policy-lookup.ts";
import { type CodexBackendState, renderCodexBackendPanel } from "./codex-backend-panel.ts";
import { renderFolderGrantPanel } from "./folder-grant-panel.ts";
import { accessSuffix, formatDuration, ruleSubject, unassignedAgentsHint } from "./format.ts";
import { currentRuleTitle, earlierRuleTitle } from "./grant-title.ts";
import { renderAgentAskRow, renderObserveAgentRow } from "./policy-agent-overrides.ts";
import { renderAgentTimeoutOverrides, renderAgentTimeoutRow } from "./policy-agent-timeout.ts";
import type { PolicyDrafts } from "./policy-drafts.ts";
import {
  adminOnly,
  renderAuthoringWithheldNote,
  renderPolicyReadingNotes,
} from "./policy-reading-notes.ts";
import { renderRootPolicySettings } from "./policy-root-settings.ts";
import {
  addRuleAfterCheck,
  noticesAfterRemoval,
  ruleHasExpired,
  ruleNoticesFor,
  type ConflictNotice,
  type RuleNotices,
  type WarningNotice,
} from "./rule-check.ts";

/**
 * Core rules Root may not switch off, matched by id fragment.
 *
 * Mirrored by hand from `selfProtecting` in `src/governance/baseline-policy.ts`
 * for the same reason every type in `api.ts` is: the dashboard bundle does not
 * import from `src/`. The server refuses these regardless. This list only
 * decides whether a *button* appears, so the worst case of it drifting is a
 * control that produces an honest 403 rather than a silent failure. Pinned by
 * `src/governance/core-rule-mirror.contract.test.ts` all the same.
 */
const CORE_RULES_ROOT_CANNOT_DISABLE = [
  "the-governance-layer-s-own-policy",
  "naming-the-governance-state-director",
  "the-governance-command-line",
  "the-governance-directory-in-use",
  "naming-the-governance-directory-in-u",
] as const;

/**
 * Describes a rule's lifetime in words. "Indefinite" is stated outright rather
 * than implied by an absent date, so an operator scanning the list can tell a
 * permanent grant from a temporary one without inferring anything.
 */
function formatRuleLifetime(expiresAt: string | undefined): string {
  if (!expiresAt) {
    return `, ${t("governance.policy.indefinite")}`;
  }
  const remainingMs = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return `, ${t("governance.policy.expired")}`;
  }
  return `, ${t("governance.policy.expiresIn")} ${formatDuration(Math.round(remainingMs / 1000))}`;
}

function tierLabel(rule: Pick<GovernancePolicyRule, "tier" | "createdBy">): string {
  if (rule.tier === "core") {
    return t("governance.policy.tierCore");
  }
  if (rule.tier === "baseline") {
    return t("governance.policy.tierBaseline");
  }
  // Named when the rule recorded who added it (the approver, for a request), as the
  // ledger entry for the same moment does (T47 6b.3, 2026-11-28).
  return rule.createdBy
    ? t("governance.policy.tierAdminBy", { name: rule.createdBy })
    : t("governance.policy.tierAdmin");
}

/**
 * Whether this rule's protection is weaker on the Codex backend, for the agents
 * it binds.
 *
 * Three conditions, all required, because a warning shown where it does not
 * apply is a warning operators learn to skip:
 *
 *   1. It is a **path denial**. Allowances are unaffected, and command or
 *      network rules have nothing to do with search results.
 *   2. The installation **offers Codex at all**. With the backend off, the
 *      default, no agent can be on it and there is nothing to say.
 *   3. An agent it binds is **actually permitted** onto Codex. A global rule
 *      qualifies if any agent is; an agent-scoped rule only if that agent is.
 *
 * Note what it does *not* say: that the rule is unenforced. Opening the file
 * directly is still refused on Codex. Only the removal of the path from a
 * search result is unavailable there.
 */
function codexSearchCaveatApplies(rule: GovernancePolicyRule, props: PolicyPanelProps): boolean {
  if (rule.effect !== "deny" || rule.resourceKind !== "path") {
    return false;
  }
  const permitted = props.codexBackend?.agentIds ?? [];
  if (!props.codexBackend?.enabled || permitted.length === 0) {
    return false;
  }
  return rule.agentId ? permitted.includes(rule.agentId) : true;
}

export type PolicyPanelProps = PanelEffects & {
  policy: GovernancePolicyDocument | null;
  identity: GovernanceIdentity | null;
  /**
   * The accounts in this group, used only to catch a typed account name that
   * matches nobody (finding 143). Never an authorization input.
   */
  users: readonly GovernanceUserRecord[];
  busy: boolean;
  canAdminister: boolean;
  /** Whether agents may run on the Codex backend, and whether anybody chose it. */
  codexBackend: CodexBackendState | null;
  canManageAnyAgent: boolean;
  knownAgentIds: readonly string[];
  agentLabel: (agentId: string) => string;
  agentPolicyView: GovernanceAgentPolicyView | null;
  agentPolicyError: string | null;
  /** The agent id the lookup above answered for (T47 3.1). */
  agentPolicyFor: string | null;
  agentAccess: GovernanceAgentAccess | null;
  ruleTargets: Record<string, GovernanceRuleTargets>;
  conflictNotice: ConflictNotice | null;
  ruleWarnings: WarningNotice | null;
  drafts: PolicyDrafts;
  onDraft: (patch: Partial<PolicyDrafts>) => void;
  /** Clears a conflict notice the operator has read. State the page owns. */
  onDismissConflict: () => void;
  /** Shows what a write reported beyond success: clashes and over-broad patterns. */
  onRuleNotices: (notices: RuleNotices) => void;
  /**
   * Reports a change that took while its audit entry did not (finding 229).
   *
   * The page owns the notice band, and the shared `confirmThen`/`run` pair
   * discards results by design: so a panel with something to say about a
   * *success* is given a way to say it, as the organisation panel is.
   */
  onAuditWarning: (message: string) => void;
  /** Both answer questions the server projects; the page owns the request and its error. */
  loadAgentPolicy: (agentId: string) => Promise<void>;
  loadRuleTargets: (ruleId: string) => Promise<void>;
};

export function renderRuleWarnings(
  notice: WarningNotice | null,
  onDismiss: () => void,
): TemplateResult | typeof nothing {
  if (!notice || notice.warnings.length === 0) {
    return nothing;
  }
  return html`
    <div class="settings-empty governance-rule-notice" role="alert">
      <strong>${t("governance.policy.warningTitle")}</strong>
      ${renderNoticePattern(notice.pattern)}
      <ul style="margin:0.5rem 0 0.5rem 1rem">
        ${notice.warnings.map((warning) => html`<li>${warning.message}</li>`)}
      </ul>
      <button class="btn" @click=${onDismiss}>${t("governance.policy.conflictDismiss")}</button>
    </div>
  `;
}

/** Which rule a notice is about (R3): it used to say only "this rule". */
function renderNoticePattern(pattern: string): TemplateResult {
  return html`<div>${t("governance.policy.ruleNoticePattern")} <code>${pattern}</code></div>`;
}

export function renderConflictNotice(props: PolicyPanelProps): TemplateResult | typeof nothing {
  const conflicts = props.conflictNotice?.conflicts;
  if (!props.conflictNotice || !conflicts || conflicts.length === 0) {
    return nothing;
  }
  return html`
    <div class="settings-empty governance-rule-notice" role="alert">
      <strong
        >${
          // The two kinds mean opposite things: an allowance clash says the
          // new rule adds nothing, a denial clash says it does nothing at
          // all. One heading over both would understate the second.
          // An extension is a third meaning: the new rule does something, and what it
          // does is outlive a temporary one. Named on its own when it is all there is.
          conflicts.some((conflict) => conflict.kind === "overridden-by-deny")
            ? t("governance.policy.overriddenTitle")
            : conflicts.every((conflict) => conflict.kind === "extends-time-limited")
              ? t("governance.policy.extendsTitle")
              : t("governance.policy.conflictTitle")
        }</strong
      >
      ${renderNoticePattern(props.conflictNotice.pattern)}
      <ul style="margin:0.5rem 0 0.5rem 1rem">
        ${conflicts.map(
          (conflict) =>
            html`<li>
              <code>${conflict.existingPattern}</code>${earlierRuleTitle(
                props.policy?.rules ?? [],
                conflict.existingRuleId,
              )}:
              ${conflict.message}
            </li>`,
        )}
      </ul>
      <button
        class="btn"
        @click=${() => {
          props.onDismissConflict();
        }}
      >
        ${t("governance.policy.conflictDismiss")}
      </button>
    </div>
  `;
}

/**
 * Filter controls for the rule list (Q-89).
 *
 * A shipped installation already carries the core and baseline tiers, so this
 * list is never short, and the panel is where somebody answers "what
 * actually permits this?" during an incident. A ruleset you cannot search is
 * a control you cannot audit.
 *
 * The count is always shown, including when nothing is filtered, so an
 * operator can see at a glance that the list they are reading is the whole
 * policy and not a slice they forgot they had narrowed.
 */
export function renderRuleFilter(
  rules: readonly GovernancePolicyRule[],
  props: PolicyPanelProps,
): TemplateResult {
  const matching = filterRules(rules, props.drafts.ruleFilter).length;
  const update = (patch: Partial<RuleFilter>) => {
    props.onDraft({ ruleFilter: { ...props.drafts.ruleFilter, ...patch } });
  };
  const picker = (
    label: string,
    value: string,
    options: ReadonlyArray<{ value: string; label: string }>,
    onPick: (value: string) => void,
  ) => html`<select
    class="input"
    aria-label=${label}
    .value=${value}
    @change=${(e: Event) => onPick((e.target as HTMLSelectElement).value)}
  >
    ${options.map((option) => html`<option value=${option.value}>${option.label}</option>`)}
  </select>`;
  return renderSettingsRow({
    title: t("governance.policy.filterTitle"),
    description: t("governance.policy.filterCount", {
      matching: String(matching),
      total: String(rules.length),
    }),
    stacked: true,
    control: html`
      <div class="settings-row__control" style="gap:0.5rem;flex-wrap:wrap">
        <input
          class="input"
          type="search"
          style="flex:1;min-width:12rem"
          aria-label=${t("governance.policy.filterSearchLabel")}
          placeholder=${t("governance.policy.filterSearchPlaceholder")}
          .value=${props.drafts.ruleFilter.search}
          @input=${(e: Event) => update({ search: (e.target as HTMLInputElement).value })}
        />
        ${picker(
          t("governance.policy.filterKind"),
          props.drafts.ruleFilter.kind,
          [
            { value: "all", label: t("governance.policy.filterAnyKind") },
            ...RULE_KINDS.map((kind) => ({ value: kind, label: kind })),
          ],
          (value) => update({ kind: value as RuleFilter["kind"] }),
        )}
        ${picker(
          t("governance.policy.filterTier"),
          props.drafts.ruleFilter.tier,
          [
            { value: "all", label: t("governance.policy.filterAnyTier") },
            { value: "core", label: t("governance.policy.tierCore") },
            { value: "baseline", label: t("governance.policy.tierBaseline") },
            { value: "admin", label: t("governance.policy.tierAdmin") },
          ],
          (value) => update({ tier: value as RuleFilter["tier"] }),
        )}
        ${picker(
          t("governance.policy.filterEffect"),
          props.drafts.ruleFilter.effect,
          [
            { value: "all", label: t("governance.policy.filterAnyEffect") },
            { value: "allow", label: t("governance.policy.effectAllow") },
            { value: "deny", label: t("governance.policy.effectDeny") },
          ],
          (value) => update({ effect: value as RuleFilter["effect"] }),
        )}
        ${picker(
          t("governance.policy.filterScope"),
          props.drafts.ruleFilter.scope,
          [
            { value: "all", label: t("governance.policy.filterAnyScope") },
            { value: "global", label: t("governance.policy.globalScope") },
            ...ruleScopes(rules).map((agentId) => ({ value: agentId, label: agentId })),
          ],
          (value) => update({ scope: value }),
        )}
        <button
          class="btn"
          ?disabled=${isRuleFilterEmpty(props.drafts.ruleFilter)}
          @click=${() => {
            props.onDraft({ ruleFilter: { ...EMPTY_RULE_FILTER } });
          }}
        >
          ${t("governance.policy.filterClear")}
        </button>
      </div>
    `,
  });
}

export function renderPolicySection(props: PolicyPanelProps): TemplateResult {
  const policy = props.policy;
  if (!policy) {
    return renderSettingsEmpty(t("governance.policy.loading"));
  }
  // Posture and global rules are Administrator-level; agent-scoped rule
  // editing reaches down to the User tier.
  const canEditGlobal = props.canAdminister && !props.busy;
  // The account override below is Root-only server-side; the escalation
  // timeout is Administrator and above since 2026-09-03. Hiding either for a
  // lower tier is a courtesy, never the control. See the note above the rows.
  const isRoot = props.identity?.role === "root";
  // **`canWritePolicy`, not `canManageAnyAgent`.** The second answers "does
  // this tier touch agents at all", which is the question the kill switch and
  // the prompt box ask. Authoring asks a narrower one, and T27 exists to keep
  // the two apart: Root may withhold policy authoring from a User without
  // taking away their ability to stop their own agent. Gating these controls on
  // the wider predicate meant a withheld User was still shown the add-rule
  // form, the folder-grant form and a Remove button on every rule, and learned
  // they could not use them only from the refusal.
  const canEditRules = canWritePolicy(props.identity) && !props.busy;
  // A User may write policy by tier yet have no agent to write it for, and then
  // every rule the forms submit is refused. That User is told why instead.
  const hasRuleTarget = hasAgentToGovern(props.identity);
  // **Per-agent posture and escalation overrides are Administrator and above,
  // and had stayed on the User gate after the floor moved.** Finding 218 moved
  // both routes to `requireRole(..., "administrator")` — an escalation override
  // turns a hard refusal into a request somebody might grant, which is a
  // widening the paper does not give the User tier — and `permissions.ts` says
  // so at length. The three controls here kept the old gate, so a User was
  // shown "Observe an agent" and a "Clear override" on each row, and every one
  // of them came back 403.
  const canEditPostures = canEditGlobal;
  return renderSettingsSection({ title: t("governance.policy.title") }, [
    renderSettingsRow({
      title: t("governance.policy.mode"),
      description: adminOnly(t("governance.policy.modeHint"), props.canAdminister),
      stacked: true,
      control: renderSettingsSegmented({
        value: policy.mode,
        disabled: !canEditGlobal,
        options: [
          { value: "enforce", label: t("governance.policy.modeEnforce") },
          { value: "monitor", label: t("governance.policy.modeMonitor") },
        ],
        // Two postures (T86 D4). The third, `off`, stopped every protection for every
        // agent and sat behind a confirmation (finding 87) until it was removed; `monitor`
        // still records every decision and keeps the forbid rules and the kill switch, so
        // neither choice left needs a dialog.
        onChange: (mode) => {
          void props.run(() => props.api().setMode(mode as GovernancePolicyDocument["mode"]));
        },
      }),
    }),
    renderSettingsRow({
      title: t("governance.policy.ask"),
      description: adminOnly(t("governance.policy.askHint"), props.canAdminister),
      stacked: true,
      control: renderSettingsSegmented({
        value: policy.ask,
        disabled: !canEditGlobal,
        options: [
          { value: "on-miss", label: t("governance.policy.askOnMiss") },
          { value: "off", label: t("governance.policy.askOff") },
        ],
        onChange: (ask) => {
          void props.run(() => props.api().setAsk(ask as GovernancePolicyDocument["ask"]));
        },
      }),
    }),
    // Root-only, installation-wide, and unreachable from any surface until
    // finding 140. Split into its own module when adding them took this file
    // over the 700-line limit, and the pre-commit gate refused the commit,
    // which is that gate doing its job on the first change after it was built.
    ...renderRootPolicySettings({
      api: props.api,
      run: props.run,
      confirmThen: props.confirmThen,
      policy,
      isRoot,
      canAdminister: props.canAdminister,
      busy: props.busy,
      users: props.users,
      drafts: props.drafts,
      onDraft: props.onDraft,
    }),
    // The same job as the add-rule form above, expressed as an intention rather
    // than as two regular expressions. Placed immediately after it, because an
    // operator looking for one is looking at the other, and its explainer says
    // in as many words that it is a shortcut to rules they could write by hand.
    canEditRules && hasRuleTarget
      ? renderFolderGrantPanel({
          api: props.api,
          run: props.run,
          busy: props.busy,
          canAdminister: props.canAdminister,
          draft: props.drafts.folderGrant,
          onDraft: (patch) =>
            props.onDraft({ folderGrant: { ...props.drafts.folderGrant, ...patch } }),
          written: props.drafts.folderGrant.written,
          onRuleNotices: props.onRuleNotices,
        })
      : nothing,
    // Which backend agents may run on, and the gap that comes with one of them.
    // Beside the posture controls because it answers the same question they do,
    // what this installation's governance can enforce, and in its own module
    // for the reason the row above gives about the 700-line limit.
    renderCodexBackendPanel({
      api: props.api,
      run: props.run,
      confirmThen: props.confirmThen,
      state: props.codexBackend,
      isRoot,
      busy: props.busy,
      onAuditWarning: props.onAuditWarning,
    }),
    ...Object.entries(policy.agentAsk ?? {}).map(([agentId, ask]) =>
      renderSettingsRow({
        title: `${t("governance.policy.agentOverride")}: ${agentId}`,
        description: t("governance.policy.agentOverrideHint"),
        control: html`
          <!--
            The min-width is load-bearing, and T38 found out why by opening the
            page. settings-row__control carries min-width:0, which is right for
            the row's own control cell and wrong for a second one nested inside
            it: the inner box shrank below its contents, and the mode name
            rendered one letter per line, 11px wide and 112px tall. Both
            per-agent override rows have this shape and both were broken.
            Typecheck, lint and the jsdom component tests all passed, because
            jsdom does no layout: the assertion "the row says Monitor" is true
            of a column of seven letters.
          -->
          <div class="settings-row__control" style="gap:0.5rem;min-width:max-content">
            ${renderSettingsValue(
              ask === "off" ? t("governance.policy.askOff") : t("governance.policy.askOnMiss"),
            )}
            ${canEditPostures
              ? html`<button
                  class="btn"
                  ?disabled=${props.busy}
                  @click=${() => props.run(() => props.api().setAgentAsk(agentId, null))}
                >
                  ${t("governance.policy.clearOverride")}
                </button>`
              : nothing}
          </div>
        `,
      }),
    ),
    // Per-agent posture. Monitor stopped being the shipped default when the
    // tier model landed and became an opt-in observation tool, but the only
    // way to turn it on was a store function nothing called, so the tool the
    // supervisor's brief describes could not be used. Design requirement #2
    // asks for a dashboard that configures policy, and a setting reachable
    // only from a test does not meet it.
    ...Object.entries(policy.agentMode ?? {}).map(([agentId, mode]) =>
      renderSettingsRow({
        title: `${t("governance.policy.agentPosture")}: ${agentId}`,
        description: t("governance.policy.agentPostureHint"),
        control: html`
          <!--
            The min-width is load-bearing, and T38 found out why by opening the
            page. settings-row__control carries min-width:0, which is right for
            the row's own control cell and wrong for a second one nested inside
            it: the inner box shrank below its contents, and the mode name
            rendered one letter per line, 11px wide and 112px tall. Both
            per-agent override rows have this shape and both were broken.
            Typecheck, lint and the jsdom component tests all passed, because
            jsdom does no layout: the assertion "the row says Monitor" is true
            of a column of seven letters.
          -->
          <div class="settings-row__control" style="gap:0.5rem;min-width:max-content">
            ${renderSettingsValue(
              mode === "monitor"
                ? t("governance.policy.modeMonitor")
                : t("governance.policy.modeEnforce"),
            )}
            ${canEditPostures
              ? html`<button
                  class="btn"
                  ?disabled=${props.busy}
                  @click=${() => props.run(() => props.api().setAgentMode(agentId, null))}
                >
                  ${t("governance.policy.clearOverride")}
                </button>`
              : nothing}
          </div>
        `,
      }),
    ),
    // Setting one agent's posture or escalation directly, in their own module (A12).
    renderObserveAgentRow(props, canEditPostures),
    renderAgentAskRow(props, canEditPostures),
    renderAgentTimeoutRow(props),
    ...renderAgentTimeoutOverrides(props),
    // The three explanatory rows, in their own module: see its header for why
    // the split happened here rather than a suppression comment landing here.
    ...renderPolicyReadingNotes(isRoot),
    // The filter (Q-89). Rendered above the list rather than beside the
    // heading so it reads as belonging to the rows beneath it.
    policy.rules.length > 0 ? renderRuleFilter(policy.rules, props) : nothing,
    // Core rules first, then baseline, then operator rules, the order the
    // engine evaluates them in, so the list reads the way the system thinks.
    ...filterRules(policy.rules, props.drafts.ruleFilter).map((rule) =>
      renderSettingsRow({
        // **What the rule is for leads; the pattern it uses follows.**
        //
        // This was the other way round, and driving the page by hand is what
        // made the cost obvious: a shipped installation opens on ten core
        // denials whose titles are case-folded regular expressions up to two
        // hundred characters long, with the one human-readable sentence,
        // "Credential files (.env, private keys, .npmrc, .netrc)", buried
        // after the kind, the tier and the scope. An operator scanning for
        // "what stops the agent reading secrets?" has to parse
        // `[eE][nN][vV]` to find it.
        //
        // A regular expression is what the *engine* matches on; it is not
        // what a person recognises a rule by. So the description becomes the
        // title, and the pattern moves to a monospace line beneath it, still
        // complete and still exact. Nothing is hidden, the emphasis is
        // simply put where a human reads. Every rule has a description since
        // T70, core, baseline and operator alike, so there is no fallback: a
        // title that was sometimes a sentence and sometimes a pattern was the
        // inconsistency T70 removed.
        //
        // The deny badge stays on the title line: it is the first thing that
        // has to be true about a rule, and it was the fix for allow and deny
        // rules being indistinguishable.
        title: html`${rule.effect === "deny"
          ? html`<strong>${t("governance.policy.denyBadge")}</strong> `
          : nothing}${currentRuleTitle(rule, policy.rules)}`,
        description: html`<code class="governance-rule__pattern">${rule.pattern}</code
          ><br />${rule.resourceKind}${
            // A rule narrowed to one direction reads identically to one
            // covering both unless the list says so, and the difference is
            // the whole point of the narrowing.
            accessSuffix(rule.resourceKind, rule.access)
          }
          · ${tierLabel(rule)} ·
          ${rule.agentId
            ? `agent ${rule.agentId}`
            : t("governance.policy.globalScope")}${formatRuleLifetime(rule.expiresAt)}${
            // **Option A's requirement, and the reason it is on the row rather
            // than only in a dialog.** A denial on a path is fully enforced
            // against a direct open on every backend; what Codex cannot do is
            // remove the file from a *search result*. An operator who wrote this
            // rule weeks ago, reading the list today, is the person who needs to
            // know that. The moment of authoring is not where the
            // misunderstanding happens, which is finding 150's whole lesson.
            //
            // Shown only where it is true: a path denial, on an installation that
            // has Codex enabled, binding an agent actually permitted onto it.
            // Over-warning would train operators to ignore it.
            codexSearchCaveatApplies(rule, props)
              ? html`<br /><span class="settings-row__hint"
                    >${t("governance.policy.codexSearchCaveat")}</span
                  >`
              : nothing
          }`,
        // No delete control on a core rule: the server refuses it, and
        // offering a button that cannot work is worse than offering none.
        //
        // "Who does this affect?" sits *beside* Remove deliberately. It is
        // the question an operator should be able to answer before deleting a
        // rule, and putting the answer one click from the delete button is
        // what makes asking it the easy path rather than the diligent one.
        control: html`<button
            class="btn"
            @click=${() => props.run(() => props.loadRuleTargets(rule.id))}
          >
            ${t("governance.policy.whichAgents")}
          </button>
          ${renderRuleTargets(rule.id, props)}
          ${
            // Root may switch off a shipped core denial that is not
            // self-protecting (T24). Offered on the row itself, because the
            // decision is about *this* rule and a separate panel would
            // separate the choice from the thing it is about.
            //
            // The self-protecting ones carry no *button* rather than a
            // disabled one: the server refuses them, and a button that cannot
            // work is the shape of finding 100.
            //
            // **They do carry a sentence, and that is the point.** Rendering
            // `nothing` made a list where some core denials offer Switch off
            // and some silently do not, with no way to tell which rule you
            // were looking at or why — and "the button is missing" is
            // indistinguishable from a page that failed to render, which is
            // the exact reasoning the Root account row already uses for
            // "root (permanent, cannot be changed)". An operator reading this
            // list should be able to answer *why* without leaving the page;
            // the split core tier is a design decision, not an accident, and a
            // decision nobody can see is not one the interface has made.
            props.identity?.role === "root" && rule.tier === "core"
              ? CORE_RULES_ROOT_CANNOT_DISABLE.some((fragment) => rule.id.includes(fragment))
                ? // The same shape the Root account row uses for the role it
                  // cannot be given: a right-aligned value where the control
                  // would be, stating the fact. Short, because *why* is a
                  // property of the whole tier rather than of this one rule,
                  // and is answered once in the row above the list rather
                  // than repeated five times or hidden in a tooltip.
                  renderSettingsValue(t("governance.policy.coreRuleLocked"))
                : html`<button
                    class="btn danger"
                    ?disabled=${props.busy}
                    title=${t("governance.policy.coreRuleHint")}
                    @click=${() =>
                      props.confirmThen(
                        {
                          message: t("governance.confirm.disableCoreRule"),
                          details: rule.description,
                          confirmLabel: t("governance.policy.coreRuleDisable"),
                        },
                        () => props.api().setCoreRule(rule.id, false),
                      )}
                  >
                    ${t("governance.policy.coreRuleDisable")}
                  </button>`
              : nothing
          }
          ${canEditRules && rule.tier !== "core" && canRemoveRule(props.identity, rule)
            ? html`<button
                class="btn danger"
                ?disabled=${props.busy}
                @click=${() =>
                  props.confirmThen(
                    {
                      // Said by what removing it does (finding 441): a forbid rule's
                      // removal lets the agent through where it was stopped. An expired
                      // rule's removal changes no decision (T95-T96 D6): since T95 these
                      // stay until removed, so this is the dialog most removals now show.
                      message: ruleHasExpired(rule)
                        ? t("governance.confirm.removeExpiredRule")
                        : rule.effect === "deny"
                          ? t("governance.confirm.removeDenyRule")
                          : t("governance.confirm.removeRule"),
                      // Named by what it is for as well as what it matches,
                      // so the operator confirms the rule they meant (T70).
                      details: ruleSubject(rule.description, rule.resourceKind, rule.pattern),
                      confirmLabel: t("governance.policy.removeRule"),
                    },
                    async () => {
                      await props.api().removeRule(rule.id);
                      const left = noticesAfterRemoval(props, rule.id);
                      if (left) {
                        props.onRuleNotices(left);
                      }
                    },
                  )}
              >
                ${t("governance.policy.removeRule")}
              </button>`
            : nothing}`,
      }),
    ),
    policy.rules.length === 0
      ? renderSettingsRow({
          title: t("governance.policy.noRules"),
          description: t("governance.policy.noRulesHint"),
        })
      : // "No rules exist" and "your filter matches none of them" are
        // different facts, and a panel that shows the first when the second
        // is true tells an operator their policy is empty when it is not.
        filterRules(policy.rules, props.drafts.ruleFilter).length === 0
        ? renderSettingsRow({
            title: t("governance.policy.noMatchingRules"),
            description: t("governance.policy.noMatchingRulesHint"),
          })
        : nothing,
    renderAuthoringWithheldNote(props.identity),
    canEditRules && !hasRuleTarget
      ? renderSettingsRow({
          title: t("governance.policy.addRule"),
          description: unassignedAgentsHint(props.identity),
        })
      : nothing,
    canEditRules && hasRuleTarget
      ? renderSettingsRow({
          title: t("governance.policy.addRule"),
          stacked: true,
          control: html`
            <div class="settings-row__control" style="gap:0.5rem;flex-wrap:wrap">
              <select
                class="input"
                aria-label=${t("governance.policy.kindLabel")}
                title=${t("governance.policy.kindHint")}
                .value=${props.drafts.newRuleKind}
                @change=${(e: Event) => {
                  props.onDraft({
                    newRuleKind: (e.target as HTMLSelectElement)
                      .value as GovernancePolicyRule["resourceKind"],
                  });
                }}
              >
                ${renderKindOptions(props.drafts.newRuleKind)}
              </select>
              <select
                class="input"
                aria-label=${t("governance.policy.effectLabel")}
                title=${t("governance.policy.effectHint")}
                .value=${props.drafts.newRuleEffect}
                @change=${(e: Event) => {
                  props.onDraft({
                    newRuleEffect: (e.target as HTMLSelectElement).value as "allow" | "deny",
                  });
                }}
              >
                <option value="allow">${t("governance.policy.effectAllow")}</option>
                <option value="deny">${t("governance.policy.effectDeny")}</option>
              </select>
              ${
                // Read/write narrowing is only consulted for path rules, a
                // command is not a read or a write, it is whatever it does,
                // so the control appears only where it means something. The
                // server refuses the field on other kinds rather than
                // ignoring it, and a form offering a choice the server
                // rejects would be the worse half of that pair.
                props.drafts.newRuleKind === "path"
                  ? html`<select
                      class="input"
                      aria-label=${t("governance.policy.accessLabel")}
                      title=${t("governance.policy.accessHint")}
                      .value=${props.drafts.newRuleAccess}
                      @change=${(e: Event) => {
                        props.onDraft({
                          newRuleAccess: (e.target as HTMLSelectElement).value as
                            | ""
                            | "read"
                            | "write",
                        });
                      }}
                    >
                      <option value="">${t("governance.policy.accessBoth")}</option>
                      <option value="read">${t("governance.policy.accessRead")}</option>
                      <option value="write">${t("governance.policy.accessWrite")}</option>
                    </select>`
                  : nothing
              }
              <input
                class="input"
                type="text"
                aria-label=${t("governance.policy.patternLabel")}
                placeholder=${patternPlaceholderFor(props.drafts.newRuleKind)}
                .value=${props.drafts.newRulePattern}
                @input=${(e: Event) => {
                  props.onDraft({ newRulePattern: (e.target as HTMLInputElement).value });
                }}
              />
              ${
                // **Required (T70).** The rule's title in every policy view and
                // its reason in the ledger; without it the list falls back to a
                // regular expression nobody else can read. Wider than the other
                // fields because it is a sentence.
                html`<input
                  class="input"
                  type="text"
                  required
                  style="flex:2;min-width:16rem"
                  maxlength=${MAX_RULE_DESCRIPTION_LENGTH}
                  aria-label=${t("governance.policy.descriptionLabel")}
                  placeholder=${t("governance.policy.descriptionPlaceholder")}
                  .value=${props.drafts.newRuleDescription}
                  @input=${(e: Event) => {
                    props.onDraft({ newRuleDescription: (e.target as HTMLInputElement).value });
                  }}
                />`
              }
              ${
                // **The agent field is required for a User and optional for
                // an Administrator, and the form has to say so.**
                //
                // Leaving it blank means "global rule", which the server
                // refuses below Administrator, so for a User the empty form
                // is a guaranteed 403. That is the shape of finding 100, where
                // the account form offered a `root` role the server always
                // rejects: an interface that lets somebody complete an action
                // it knows will fail is teaching them the tool is broken.
                //
                // Their assigned agents are offered as suggestions, because
                // those are exactly the values the server will accept from
                // them and typing an id from memory is how the wrong one gets
                // used.
                html`<input
                    class="input"
                    type="text"
                    list="governance-new-rule-agents"
                    ?required=${!props.canAdminister}
                    aria-label=${t("governance.policy.ruleAgentLabel")}
                    placeholder=${props.canAdminister
                      ? t("governance.policy.agentPlaceholder")
                      : t("governance.policy.agentRequiredPlaceholder")}
                    .value=${props.drafts.newRuleAgentId}
                    @input=${(e: Event) => {
                      props.onDraft({ newRuleAgentId: (e.target as HTMLInputElement).value });
                    }}
                  />
                  <datalist id="governance-new-rule-agents">
                    ${(props.canAdminister
                      ? props.knownAgentIds
                      : (props.identity?.assignedAgents ?? [])
                    ).map(
                      (agentId) =>
                        html`<option value=${agentId}>${props.agentLabel(agentId)}</option>`,
                    )}
                  </datalist>`
              }
              <input
                class="input"
                type="number"
                min="1"
                aria-label=${t("governance.policy.ttlLabel")}
                placeholder=${t("governance.policy.ttlPlaceholder")}
                title=${t("governance.policy.ttlHint")}
                .value=${props.drafts.newRuleTtl}
                @input=${(e: Event) => {
                  props.onDraft({ newRuleTtl: (e.target as HTMLInputElement).value });
                }}
              />
              <button
                class="btn primary"
                data-enter-submits
                ?disabled=${!props.drafts.newRulePattern ||
                !props.drafts.newRuleDescription.trim() ||
                // Blank means every agent, which the server refuses below Administrator.
                (!props.canAdminister && !props.drafts.newRuleAgentId.trim()) ||
                ruleAgentNotHeld(props)}
                @click=${() =>
                  props.run(async () => {
                    const ttl = Number.parseInt(props.drafts.newRuleTtl, 10);
                    const agentId = props.drafts.newRuleAgentId.trim();
                    const rule = {
                      resourceKind: props.drafts.newRuleKind,
                      pattern: props.drafts.newRulePattern,
                      description: props.drafts.newRuleDescription.trim(),
                      ...(Number.isFinite(ttl) && ttl > 0 ? { ttlMinutes: ttl } : {}),
                      ...(agentId ? { agentId } : {}),
                      // Sent only when they carry meaning: `allow` is the
                      // server's default, and `access` is refused outright on
                      // a non-path rule.
                      ...(props.drafts.newRuleEffect === "deny" ? { effect: "deny" as const } : {}),
                      ...(props.drafts.newRuleKind === "path" && props.drafts.newRuleAccess
                        ? { access: props.drafts.newRuleAccess }
                        : {}),
                    };
                    const created = await addRuleAfterCheck(props.api(), rule, props.agentLabel);
                    // "Change it": nothing written, and the form kept for the change.
                    if (!created) {
                      return;
                    }
                    props.onDraft({ newRulePattern: "" });
                    props.onDraft({ newRuleDescription: "" });
                    props.onDraft({ newRuleTtl: "" });
                    // Effect, access and the agent deliberately survive the reset. An
                    // operator writing a denial is usually writing several,
                    // and silently reverting to `allow` between them is how
                    // somebody grants what they meant to forbid. Clearing the agent
                    // was the same trap one field over (finding 389): the next rule
                    // silently bound every agent, and the folder grant already kept it.
                    // Surface the clash rather than letting the operator walk
                    // away believing a restriction took hold that did not, and
                    // beside it a pattern that is valid but broader than it
                    // looks: both say "this is not what you probably think".
                    // **Through the page, never onto `props`**: this object is
                    // rebuilt on every render, so assigning to it drew nothing
                    // and both notices were lost.
                    const subject = { ruleIds: [created.id], pattern: created.pattern };
                    props.onRuleNotices(ruleNoticesFor(subject, created));
                  })}
              >
                ${t("governance.policy.addRuleButton")}
              </button>
              ${
                // Said in the form rather than discovered from a refusal.
                props.canAdminister || props.drafts.newRuleAgentId.trim()
                  ? nothing
                  : html`<span class="settings-row__hint"
                      >${t("governance.policy.agentRequiredHint")}</span
                    >`
              }${ruleAgentNotHeld(props)
                ? html`<span class="settings-row__hint" role="status"
                    >${t("governance.policy.ruleAgentNotHeld")}</span
                  >`
                : nothing}
              <span class="settings-row__hint governance-rule-description-count"
                >${t("governance.policy.descriptionCount", {
                  used: String(props.drafts.newRuleDescription.length),
                  max: String(MAX_RULE_DESCRIPTION_LENGTH),
                })}</span
              >
            </div>
          `,
        })
      : nothing,
  ]);
}

/**
 * A User has typed an agent that is not theirs (QA of 2026-10-07).
 *
 * `policy/rules` refuses it ("You do not manage agent …") and the form said so only
 * after the press. Compared the way the route compares, by the folded id, so "Scout"
 * is user1's `scout`; the kill switch's twin is finding 394's.
 */
function ruleAgentNotHeld(props: PolicyPanelProps): boolean {
  const typed = props.drafts.newRuleAgentId.trim();
  return Boolean(typed) && !props.canAdminister && !canManageAgent(props.identity, typed);
}
