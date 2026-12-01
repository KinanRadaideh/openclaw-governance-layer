// "Which policies bind this agent?". The operator-facing half of T26's
// bidirectional policy view, and the roster of who can reach the agent (M2).
//
// ## Why this is not part of `policy-panels.ts`
//
// It reads the same policy document, so grouping by *data* would have kept them
// together. It is grouped by **question** instead, and the two questions are
// genuinely different jobs:
//
//  - `policy-panels.ts` shows the policy **document**. What has been written,
//    and the form for writing more. It is where an operator edits.
//  - This file answers a **lookup** about one agent: what is in force for it,
//    who holds it, and which agents a given rule reaches. It is where an
//    operator investigates, and it changes nothing.
//
// The distinction is the same one §3.5.20 (T26) drew when the projection was
// built: the flat rule list is right for the engine and answers neither
// question an operator actually asks, because an absent `agentId` means "binds
// everyone" rather than "binds nobody". A file that both edits the document and
// interprets it invites the two to drift.
//
// It also keeps `policy-panels.ts` under the line limit, which is the immediate
// reason the cut happened here rather than somewhere else, but the seam was
// available because the subjects really are distinct, not because a number
// needed reducing. Where those two things disagree, the subject wins: see the
// T16 write-up on why the rule list, its filter and its form stayed together
// despite being the largest remaining block.
import { html, nothing, type TemplateResult } from "lit";
import {
  renderSettingsEmpty,
  renderSettingsRow,
  renderSettingsSection,
  renderSettingsStatus,
  renderSettingsValue,
} from "../../../components/settings-ui.ts";
import { t } from "../../../i18n/index.ts";
import { includesAgentId } from "../agent-directory.ts";
import {
  GovernanceApiError,
  type GovernanceAgentAccess,
  type GovernanceAgentPolicyView,
  type GovernanceApi,
} from "../api.ts";
import { canonicalAgentQuery } from "../identity.ts";
import { unassignedAgentsHint } from "./format.ts";
import type { PolicyPanelProps } from "./policy-panels.ts";

/**
 * Policies → agents, rendered inline beside the rule it answers about.
 *
 * The global case leads with the fact that it is global and *then* lists the
 * known agents, rather than the other way round. A reader shown three ids and
 * a footnote has already concluded "three agents"; a global rule binds those
 * three, every agent this account cannot see, and every agent created
 * tomorrow.
 */
export function renderRuleTargets(
  ruleId: string,
  props: PolicyPanelProps,
): TemplateResult | typeof nothing {
  const targets = props.ruleTargets[ruleId];
  if (!targets) {
    return nothing;
  }
  if (targets.scope === "agent") {
    return html`<span class="governance-rule__targets"
      >${t("governance.policy.bindsOne", { agent: targets.agentIds[0] ?? "?" })}</span
    >`;
  }
  // A narrowed reader with none of their own agents in the list is told that, not that no
  // agents are known: the installation may hold many (T47 4.2).
  const noneOfYours = targets.agentIds.length === 0 && targets.scopedToAssignment;
  return html`<span class="governance-rule__targets">
    ${t("governance.policy.bindsAll")}
    ${targets.agentIds.length > 0
      ? t("governance.policy.bindsKnown", { agents: targets.agentIds.join(", ") })
      : noneOfYours
        ? t("governance.policy.bindsNoneAssigned")
        : t("governance.policy.bindsNoneKnown")}
    ${targets.scopedToAssignment && !noneOfYours ? t("governance.policy.bindsScoped") : ""}
  </span>`;
}

/**
 * Agent → policies.
 *
 * Separate from the rule list rather than folded into it, because the two
 * answer different questions. The rule list is the policy *document*: what
 * has been written. This is what is in *force* for one workload, which is the
 * question anyone actually has when they open the page, and it cannot be
 * read off the document by eye, because an absent agent id means "binds
 * everyone" rather than "binds nobody".
 */
/**
 * The sentence under the agent picker, for the tier actually reading it.
 *
 * Three cases, because there are three answers and the panel used to give two.
 * `canManageAnyAgent` is a **tier** question — "does this tier act on agents at
 * all" — and it is true for a User whose assignment is empty, so that account
 * was told to *"Pick an agent you manage"* while managing none, with a picker
 * offering nothing. That is finding 303's exact shape, one panel over: 303 was
 * the conversation picker telling the same account the same falsehood, and its
 * repair is the sentence reused here rather than a fourth spelling of it.
 *
 * The Viewer case below it is the one already handled: reading what is in force
 * is that tier's whole job, and "manage" is the one verb it never does.
 */
function pickHint(props: PolicyPanelProps): string {
  if (!props.canManageAnyAgent) {
    return t("governance.agentPolicy.pickHintReadOnly");
  }
  if (props.identity?.role === "user" && (props.identity.assignedAgents ?? []).length === 0) {
    return unassignedAgentsHint(props.identity);
  }
  return t("governance.agentPolicy.pickHint");
}

export function renderAgentPolicySection(props: PolicyPanelProps): TemplateResult | typeof nothing {
  const choices = props.knownAgentIds;
  // Only while the box still names the agent the answer is about: neither the refusal
  // nor a loaded answer names its agent, so under a cleared or changed box it read as
  // the answer for whatever the box held (T47 3.1, 2026-11-28).
  const current = lookupAnswersBox(props.agentPolicyFor, props.drafts.agentPolicyAgentId);
  const view = current ? props.agentPolicyView : null;
  const rows = [
    renderSettingsRow({
      title: t("governance.agentPolicy.pick"),
      // A Viewer reaches this panel — reading what is in force is their whole
      // tier — and "an agent you manage" is the one thing they do not do. The
      // conversation picker carried the same shape of falsehood for an
      // unassigned User; both were written for the tier that happened to be
      // driving the page when the string was set.
      description: pickHint(props),
      control: html`<input
          list="governance-agent-policy-ids"
          aria-label=${t("governance.agentPolicy.pick")}
          .value=${props.drafts.agentPolicyAgentId}
          @input=${(event: Event) => {
            props.onDraft({ agentPolicyAgentId: (event.target as HTMLInputElement).value });
          }}
        />
        <datalist id="governance-agent-policy-ids">
          ${choices.map(
            (agentId) => html`<option value=${agentId}>${props.agentLabel(agentId)}</option>`,
          )}
        </datalist>
        <button
          class="btn primary"
          data-enter-submits
          ?disabled=${props.busy || !props.drafts.agentPolicyAgentId.trim()}
          @click=${() =>
            props.run(() => props.loadAgentPolicy(props.drafts.agentPolicyAgentId.trim()))}
        >
          ${t("governance.agentPolicy.show")}
        </button>`,
    }),
  ];
  if (current && props.agentPolicyError) {
    rows.push(
      renderSettingsRow({
        title: t("governance.agentPolicy.failed"),
        control: renderSettingsStatus({ kind: "warn", label: props.agentPolicyError }),
      }),
    );
  }
  if (view) {
    // ----------------------------------------------------------------------
    // **The answer is complete, confident, and may be about nothing at all.**
    //
    // The projection answers for *any* id: global rules bind every agent,
    // including one that does not exist and one created tomorrow, so a typo
    // returns a full page — a posture, an escalation setting, "16 rules in
    // force", and "Nobody. No User or Viewer has been assigned this agent" —
    // with nothing anywhere saying the agent is not there. Measured on a
    // running gateway: `scoot` for `scout` renders identically to a real
    // lookup, and an operator checking what an agent may do reads a wrong
    // answer as a right one.
    //
    // Not an error, deliberately: the projection is correct, and asking about
    // an id before creating it is legitimate. So this labels the answer rather
    // than withholding it — the same judgement, and the same `isKnownAgentId`,
    // that the kill switch one section above already makes for a mistyped id.
    // The two panels take the same free text and only one of them said so.
    //
    // **Through `includesAgentId` rather than `.includes`** (2026-09-09). The
    // raw comparison made this warning fire on a *correct* lookup typed in the
    // wrong case: `SCOUT` returns the real `scout`'s projection and was then
    // labelled "no agent with this id". A false "this agent does not exist" on
    // a right answer is worse than the silence this row was added to break.
    // ----------------------------------------------------------------------
    if (!includesAgentId(props.knownAgentIds, view.posture.agentId)) {
      rows.push(
        renderSettingsRow({
          title: renderSettingsStatus({
            kind: "warn",
            label: t("governance.agentPolicy.unknownAgent"),
          }),
        }),
      );
    }
    const access = props.agentAccess;
    rows.push(
      renderSettingsRow({
        title: t("governance.agentPolicy.access"),
        description: t("governance.agentPolicy.accessHint"),
        // "Nobody" is rendered as a sentence, never as an empty space. An
        // agent with no User or Viewer assigned is a real and interesting
        // state, it is running under Administrator authority alone, and an
        // empty region would read as a section that failed to load, which is
        // exactly the confusion finding 102 was about.
        control: access
          ? access.assignedTo.length > 0
            ? html`<span>${access.assignedTo.join(", ")}</span>`
            : renderSettingsStatus({
                kind: "warn",
                label: t("governance.agentPolicy.accessNobody"),
              })
          : renderSettingsStatus({
              kind: "warn",
              label: t("governance.agentPolicy.accessUnknown"),
            }),
      }),
    );
    const { posture, summary } = view;
    rows.push(
      renderSettingsRow({
        title: t("governance.agentPolicy.posture"),
        // Whether the value is an override is shown beside the value, not
        // instead of it. "In monitor" and "in monitor because somebody chose
        // it" lead to different actions, and since the shipped default is
        // enforce, a monitor override is always a deliberate decision worth
        // seeing.
        description: posture.modeIsOverride
          ? t("governance.agentPolicy.override")
          : t("governance.agentPolicy.inherited"),
        control: renderSettingsStatus({
          kind: posture.mode === "enforce" ? "ok" : "muted",
          label: posture.mode,
        }),
      }),
      renderSettingsRow({
        title: t("governance.agentPolicy.escalation"),
        description: posture.askIsOverride
          ? t("governance.agentPolicy.override")
          : t("governance.agentPolicy.inherited"),
        control: renderSettingsValue(posture.ask),
      }),
    );
    if (posture.lockedDown) {
      rows.push(
        renderSettingsRow({
          title: t("governance.agentPolicy.locked"),
          control: renderSettingsStatus({ kind: "warn", label: t("governance.kill.engaged") }),
        }),
      );
    }
    rows.push(
      renderSettingsRow({
        title: t("governance.agentPolicy.summary"),
        control: renderSettingsValue(
          t("governance.agentPolicy.counts", {
            total: String(summary.total),
            global: String(summary.global),
            scoped: String(summary.agentSpecific),
            allows: String(summary.allows),
            denies: String(summary.denies),
          }),
        ),
      }),
    );
    if (view.rules.length === 0) {
      rows.push(renderSettingsEmpty(t("governance.agentPolicy.none")));
    }
    for (const { rule, scope } of view.rules) {
      rows.push(
        renderSettingsRow({
          // The rule's own sentence, not its regular expression. Finding 99,
          // applied here rather than rediscovered; every rule carries one since
          // T70, and the exact pattern stays on the line beneath.
          title: rule.description,
          description: `${rule.resourceKind} · ${rule.pattern}${
            rule.expiresAt ? ` · ${t("governance.rules.expires")} ${rule.expiresAt}` : ""
          }`,
          // The effect in words as well as colour (finding 391): the title is the
          // operator's free text, so it cannot be relied on to say allow or forbid.
          control: renderSettingsStatus({
            kind: rule.effect === "deny" ? "warn" : "ok",
            label: `${
              rule.effect === "deny"
                ? t("governance.policy.effectDeny")
                : t("governance.policy.effectAllow")
            } · ${
              scope === "global"
                ? t("governance.agentPolicy.viaGlobal")
                : t("governance.agentPolicy.viaAgent")
            }`,
          }),
        }),
      );
    }
  }
  return renderSettingsSection(
    {
      title: t("governance.agentPolicy.title"),
      description: t("governance.agentPolicy.hint"),
    },
    rows,
  );
}

/** What the lookup shows: one agent's rules and who can reach it, or why they did not load. */
export type AgentPolicyLookupState = {
  agentPolicyView: GovernanceAgentPolicyView | null;
  agentAccess: GovernanceAgentAccess | null;
  agentPolicyError: string | null;
  /** The id this answer is for; shown only while the box still names it (T47 3.1). */
  agentPolicyFor: string | null;
};

export const EMPTY_AGENT_POLICY_LOOKUP: AgentPolicyLookupState = {
  agentPolicyView: null,
  agentAccess: null,
  agentPolicyError: null,
  agentPolicyFor: null,
};

/** Whether the lookup's answer is about the agent the box names now. */
export function lookupAnswersBox(answeredFor: string | null, box: string): boolean {
  if (answeredFor === null) {
    return false;
  }
  const wanted = canonicalAgentQuery(box);
  return wanted !== undefined && wanted === canonicalAgentQuery(answeredFor);
}

/**
 * Reads one agent's lookup.
 *
 * Moved here from the page when T68 took the page past its line limit: these rules
 * are the lookup's own, so they sit beside the panel that shows what they return.
 */
export async function readAgentPolicyLookup(
  api: GovernanceApi,
  agentId: string,
): Promise<AgentPolicyLookupState> {
  if (!agentId) {
    return EMPTY_AGENT_POLICY_LOOKUP;
  }
  let agentPolicyView: GovernanceAgentPolicyView;
  try {
    agentPolicyView = await api.policyForAgent(agentId);
  } catch (err) {
    // Reported rather than left blank. A 403 here means "not your agent", which is a
    // different fact from "this agent has no rules", and an empty panel would say the second.
    return {
      ...EMPTY_AGENT_POLICY_LOOKUP,
      agentPolicyFor: agentId,
      agentPolicyError:
        err instanceof GovernanceApiError ? err.message : t("governance.agentPolicy.failed"),
    };
  }
  // Loaded after the policy and allowed to fail on its own. The roster is additional
  // context, not the reason the panel was opened, so losing it must not blank out the
  // rules the operator came to read.
  const agentAccess = await api.agentAccess(agentId).catch(() => null);
  return { agentPolicyView, agentAccess, agentPolicyError: null, agentPolicyFor: agentId };
}
