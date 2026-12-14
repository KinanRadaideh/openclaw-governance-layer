// The choice between two ways of deleting an agent from OpenClaw (decision C13, finding 372).
//
// **Why a dialog with two explained options rather than one button.** The two deletions
// leave very different things on the server: the roster-only delete keeps the agent's files,
// history, scheduled tasks and approvals, and the next agent given the same name inherits all
// of them; OpenClaw's own delete removes them and moves the files to its trash. Neither is
// the default, and each option says what it does, when to choose it, what it costs and what
// happens to the audit ledger, because an operator choosing between two irreversible acts
// needs the difference in words.
//
// **Its own module** so the two panels that ask the question, one agent and a whole
// organisation, ask it in the same words, and so `agent-registry-panels.ts` stays under the
// 700-line limit.
import { showChoiceDialog } from "../../../components/confirm-dialog.ts";
import { t } from "../../../i18n/index.ts";
import type {
  GovernanceDeprovisionResult,
  GovernanceHostDeletionMode,
  GovernanceHostLeftovers,
  GovernanceNestedFolderChoice,
  GovernanceNestedFolderOutcome,
} from "../api.ts";
import { pluralizeCounts } from "../plural.ts";

/**
 * The question, with what neither answer removes (finding 416): when this agent's folder
 * sits inside another agent's workspace, OpenClaw leaves it in place under both deletions
 * (measured: the full delete moved only the session records), and the agent around it
 * then reads those files unasked. Said in the question, because it holds for both choices.
 */
export function deletionChoiceMessage(message: string, insideWorkspaceOf?: string): string {
  return insideWorkspaceOf
    ? `${message}\n\n${t("governance.agents.deleteNested", { agent: insideWorkspaceOf })}`
    : message;
}

/**
 * Asks which deletion to run. Resolves `null` when the operator keeps the agent, or the
 * organisation: `cancelLabel` names what is kept (finding AI: the organisation's dialog said
 * "Keep this agent").
 */
export function chooseHostDeletion(
  message: string,
  insideWorkspaceOf?: string,
  cancelLabel: string = t("governance.agents.cancelRemove"),
): Promise<GovernanceHostDeletionMode | null> {
  return showChoiceDialog<GovernanceHostDeletionMode>({
    title: t("governance.confirm.title"),
    message: deletionChoiceMessage(message, insideWorkspaceOf),
    choices: [
      {
        value: "roster",
        label: t("governance.agents.deleteRosterLabel"),
        description: t("governance.agents.deleteRosterExplain"),
      },
      {
        value: "full",
        label: t("governance.agents.deleteFullLabel"),
        description: t("governance.agents.deleteFullExplain"),
        danger: true,
      },
    ],
    cancelLabel,
  });
}

/**
 * Asks what happens to a folder that sits inside another agent's workspace (option C of
 * finding 416, Kinan, 2026-10-08), after the deletion has been chosen. Neither answer is
 * the default, and each says what it does, when to choose it and what it costs, as the
 * deletion choice does. Resolves `null` when the operator keeps the agent.
 */
export function chooseNestedFolder(
  name: string,
  enclosedBy: string,
): Promise<GovernanceNestedFolderChoice | null> {
  return showChoiceDialog<GovernanceNestedFolderChoice>({
    title: t("governance.confirm.title"),
    message: t("governance.agents.nestedFolderMessage", { name, agent: enclosedBy }),
    choices: [
      {
        value: "trash",
        label: t("governance.agents.nestedFolderTrashLabel"),
        description: t("governance.agents.nestedFolderTrashExplain", { agent: enclosedBy }),
      },
      {
        value: "keep",
        label: t("governance.agents.nestedFolderKeepLabel"),
        description: t("governance.agents.nestedFolderKeepExplain", { agent: enclosedBy }),
      },
    ],
    cancelLabel: t("governance.agents.cancelRemove"),
  });
}

/** What became of a nested folder, and whether that is a problem the operator must act on. */
function nestedFolderNotice(
  outcome: GovernanceNestedFolderOutcome | undefined,
): { text: string; problem: boolean } | undefined {
  if (!outcome) {
    return undefined;
  }
  const agent = outcome.enclosedBy;
  if (outcome.choice === "keep") {
    return { text: t("governance.agents.nestedKept", { agent }), problem: false };
  }
  if (outcome.movedTo) {
    return {
      text: t("governance.agents.nestedMoved", { agent, path: outcome.movedTo }),
      problem: false,
    };
  }
  if (outcome.absent) {
    return { text: t("governance.agents.nestedAbsent", { agent }), problem: false };
  }
  return {
    text: t("governance.agents.nestedFailed", { agent, reason: outcome.error ?? "" }),
    problem: true,
  };
}

/** What the row says after a deletion: what happened, and anything that did not finish. */
export function deletionNotice(result: GovernanceDeprovisionResult): {
  text: string;
  warning: boolean;
} {
  const folder = nestedFolderNotice(result.nestedFolder);
  const problems = [
    folder?.problem ? folder.text : "",
    result.auditError
      ? t("governance.agents.removeAuditFailed", { reason: result.auditError })
      : "",
    result.clearError
      ? t("governance.agents.removeClearFailed", { reason: result.clearError })
      : "",
    result.cleanupError
      ? t("governance.agents.removeCleanupFailed", { reason: result.cleanupError })
      : "",
    result.notMoved?.length
      ? t("governance.agents.deletedFullIncomplete", { paths: result.notMoved.join("; ") })
      : "",
    // Reported beside the success, because OpenClaw says nothing about what it left
    // (finding 376) and the operator was otherwise promised a clean end.
    result.hostResidue
      ? t("governance.agents.deletedFullResidue", { what: leftoverParts(result.hostResidue) })
      : "",
  ].filter(Boolean);
  const outcome =
    result.hostDeletion === "full"
      ? [
          pluralizeCounts(
            t("governance.agents.deletedFull", { count: String(result.movedToTrash?.length ?? 0) }),
          ),
          result.attachmentsKept
            ? pluralizeCounts(
                t("governance.agents.deletedFullKept", {
                  attachments: String(result.attachmentsKept),
                }),
              )
            : "",
        ]
          .filter(Boolean)
          .join(" ")
      : result.hostDeletion === "roster"
        ? t("governance.agents.deletedRoster")
        : "";
  return {
    text: [outcome, folder && !folder.problem ? folder.text : "", ...problems]
      .filter(Boolean)
      .join(" "),
    warning: problems.length > 0,
  };
}

/** The clause a creation notice carries when the new agent inherited a deleted agent's leftovers. */
/** What a set of leftovers holds, in the operator's words, for either notice. */
function leftoverParts(leftovers: GovernanceHostLeftovers): string {
  const parts = [
    leftovers.workspaceFiles ? t("governance.agents.leftoverWorkspace") : "",
    leftovers.sessionHistory ? t("governance.agents.leftoverHistory") : "",
    leftovers.scheduledJobs > 0
      ? pluralizeCounts(
          t("governance.agents.leftoverJobs", { count: String(leftovers.scheduledJobs) }),
        )
      : "",
    leftovers.approvalSettings ? t("governance.agents.leftoverApprovals") : "",
    leftovers.agentFolder ? t("governance.agents.leftoverAgentFolder") : "",
  ].filter(Boolean);
  return parts.join(", ");
}

export function leftoversClause(
  leftovers: GovernanceHostLeftovers | undefined,
): string | undefined {
  if (!leftovers) {
    return undefined;
  }
  const what = leftoverParts(leftovers);
  return what ? t("governance.agents.leftovers", { what }) : undefined;
}
