// *Active agent sessions*: what is running right now, and the controls for it.
//
// Moved out of `agent-panels.ts` on 2026-09-11, when T63 pushed that file past
// its 700-line limit — finding 136's rule, and T16's precedent for splitting by
// section. T63 is also why the section changed: it now lists prompt runs this
// account started from the dashboard, with the same Cancel control the
// conversation shows, through `prompt-run-controls.ts`.
import { html, nothing, type TemplateResult } from "lit";
import {
  renderSettingsRow,
  renderSettingsSection,
  renderSettingsStatus,
} from "../../../components/settings-ui.ts";
import { t } from "../../../i18n/index.ts";
import type { GovernancePromptRun } from "../api.ts";
import { renderPostureToggle, type ActiveSessionsProps } from "./agent-panels.ts";
import { formatDuration, startedByFromSessionKey } from "./format.ts";
import {
  renderPromptRunControl,
  renderPromptRunNotices,
  renderPromptRunRows,
} from "./prompt-run-controls.ts";

/** A conversation of OpenClaw's Chat page: `agent:<id>:chat-<account>[:<chat>]`. */
function isChatPageConversation(sessionKey: string): boolean {
  return /^agent:[^:]+:chat-[^:]+/i.test(sessionKey);
}

/** A Chat-page task as the Cancel control reads a Talk task. */
function chatPageRun(entry: {
  runId: string;
  agentId: string;
  runningForSeconds: number;
}): GovernancePromptRun {
  return {
    runId: entry.runId,
    agentId: entry.agentId,
    username: "",
    startedAt: Date.now() - entry.runningForSeconds * 1000,
    ownedByRequester: false,
  };
}

export function renderActiveSessionsSection(
  props: ActiveSessionsProps,
): TemplateResult | typeof nothing {
  const view = props.activeSessions;
  const sessionRunIds = new Set(view?.sessions.map((entry) => entry.runId) ?? []);
  const unmatchedPromptControls = props.promptRunControls
    ? {
        ...props.promptRunControls,
        runs: props.promptRunControls.runs.filter((run) => !sessionRunIds.has(run.runId)),
      }
    : undefined;
  const promptRows = renderPromptRunRows(unmatchedPromptControls);
  const promptNotices = renderPromptRunNotices(props.promptRunControls);
  if (
    !view &&
    (!props.promptRunControls ||
      (props.promptRunControls.runs.length === 0 &&
        !props.promptRunControls.error &&
        !props.promptRunControls.notice))
  ) {
    return nothing;
  }
  if (!view) {
    return renderSettingsSection({ title: t("governance.sessions.title") }, [
      promptNotices,
      ...promptRows,
    ]);
  }
  if (!view.supported) {
    // Distinguish "cannot see" from "nothing running". They mean very
    // different things to somebody deciding whether to intervene.
    return renderSettingsSection({ title: t("governance.sessions.title") }, [
      promptNotices,
      ...promptRows,
      renderSettingsRow({
        title: t("governance.sessions.unavailable"),
        description: t("governance.sessions.unavailableHint"),
      }),
    ]);
  }
  const canStop = props.canManageAnyAgent;
  return renderSettingsSection({ title: t("governance.sessions.title") }, [
    promptNotices,
    ...promptRows,
    view.sessions.length === 0 && promptRows.length === 0 && !props.promptRunControls?.error
      ? renderSettingsRow({
          title: t("governance.sessions.idle"),
          description: t("governance.sessions.idleHint"),
        })
      : nothing,
    ...view.sessions
      .filter((entry) => !props.retiredRunIds?.includes(entry.runId))
      .map((entry) =>
        renderSettingsRow({
          // **The agent is the subject; the run id is a correlation handle.** It
          // used to sit unlabelled beside the agent id, two opaque tokens in a
          // row, and the fact an operator actually wants on this panel — *who
          // started this* — was reachable only by decoding the session key by
          // eye.
          title: html`<code>${entry.agentId}</code>`,
          description: [
            `${t("governance.sessions.runningFor")} ${formatDuration(entry.runningForSeconds)}`,
            // Present only for a run started through governance, where the key
            // encodes the account (`agent:<id>:governance:<account>`). A host
            // run's key names no account and this is simply omitted rather than
            // guessed at.
            startedByFromSessionKey(entry.sessionKey)
              ? t("governance.sessions.startedBy", {
                  username: startedByFromSessionKey(entry.sessionKey) ?? "",
                })
              : "",
            entry.sessionKey,
          ]
            .filter(Boolean)
            .join(" · "),
          control: html`
            <div class="settings-row__control" style="gap:0.5rem">
              ${(() => {
                const run = props.promptRunControls?.runs.find(
                  (candidate) => candidate.runId === entry.runId,
                );
                if (run && props.promptRunControls) {
                  return renderPromptRunControl(run, props.promptRunControls);
                }
                // A task sent from OpenClaw's Chat page has Talk's Cancel too, through the same
                // route, so stopping it does not take Stop agent's lock (T47 finding X).
                return props.promptRunControls && isChatPageConversation(entry.sessionKey)
                  ? renderPromptRunControl(chatPageRun(entry), props.promptRunControls)
                  : nothing;
              })()}
              ${
                // Monitor on the row for the agent it applies to. The policy
                // panel also carries a control, but it asks for an agent id
                // typed into a box, and the moment somebody wants to observe an
                // agent is the moment they are looking at it running. A control
                // that exists and is not where the decision is made is only
                // marginally better than one that does not exist, which is the
                // state this feature was found in.
                //
                // **Administrator and above only (QA of 2026-09-14).** Setting one
                // agent's posture moved to the Administrator floor with T4, and
                // `policy/agent-mode` refuses a User. This row still gated on
                // `canStop`, which a User holds for their own agents, so a User was
                // offered Observe and every press was refused. The Policy section
                // had already hidden its twin below Administrator; a User asks for
                // the change from Rule requests instead (A11). A Viewer sees neither.
                props.canAdminister ? renderPostureToggle(entry.agentId, props) : nothing
              }
              ${renderSettingsStatus({
                kind: entry.lockedDown ? "warn" : "ok",
                label: entry.lockedDown
                  ? t("governance.sessions.lockedDown")
                  : t("governance.sessions.running"),
              })}
              ${canStop && !entry.lockedDown
                ? html`<button
                    class="btn danger"
                    @click=${() =>
                      // Never disabled by the page's `busy` (finding 384): the stop has to
                      // be pressable while something slow, such as creating an agent, runs.
                      props.confirmThen(
                        {
                          message: t("governance.confirm.stopAgent"),
                          details: entry.agentId,
                          confirmLabel: t("governance.sessions.stop"),
                        },
                        () => props.engageKillSwitch(entry.agentId),
                      )}
                  >
                    ${t("governance.sessions.stop")}
                  </button>`
                : nothing}
              ${
                // The release control used to live only in the kill-switch
                // section, which is Administrator-gated, so a User could stop
                // their own agent and then had to find an administrator to
                // start it again. Whoever is trusted to stop an agent is
                // trusted to undo that.
                canStop && entry.lockedDown
                  ? html`<button
                      class="btn"
                      ?disabled=${props.busy}
                      @click=${() => props.run(() => props.api().setLockdown(entry.agentId, false))}
                    >
                      ${t("governance.kill.release")}
                    </button>`
                  : nothing
              }
            </div>
          `,
        }),
      ),
  ]);
}
