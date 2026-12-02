// What a lockdown says, in one place (2026-12-02).
//
// A locked agent is refused at two moments, and both used to be worded where they happened:
//
//   - **A person's message to it.** The governance page refused it before the model was reached
//     (`agent-conversation.ts`); OpenClaw's Chat page did not check at all, so a locked agent
//     still talked there (T47 6k, found by Mohammad). Both now use `lockedPromptRefusal`.
//   - **An action it attempts.** The tool gate refused it with the bare phrase
//     `governance: agent "x" is locked down`. The model reads that text as the tool's result,
//     and on 2026-12-02 it told the person `/etc/issue` "contains" that line and that it "was
//     able to read it". The refusal now says that it is one, that nothing was done, and what to
//     tell the person. It still begins with the old phrase, which is what every check of it
//     matches.

/** The sentence a person sees when a message to a locked agent is refused. */
export function lockedPromptRefusal(agentId: string): string {
  return `Agent "${agentId}" is locked down. An Administrator can release it under Emergency kill switch; then you can prompt it again.`;
}

/** The ledger entry's target when a message to a locked agent is refused. */
export function lockedPromptLedgerTarget(agentId: string): string {
  return `prompt refused: agent "${agentId}" is locked down`;
}

/**
 * Added to every refusal the tool gate gives because of a lockdown, so the model cannot take the
 * refusal for the result of the action.
 */
const NOTHING_WAS_DONE =
  "This is a refusal, not a result: the action was not carried out, so nothing was read, written or run. " +
  "Tell the user the agent is locked down by the emergency kill switch and that an Administrator can " +
  "release it under Emergency kill switch on the governance page. Do not describe this text as the " +
  "contents of a file or the output of a command.";

/** The gate's refusal of an action by a locked agent. */
export function lockedActionRefusal(agentId: string | undefined): string {
  return `governance: agent "${agentId ?? "unknown"}" is locked down by the emergency kill switch. ${NOTHING_WAS_DONE}`;
}

/** The gate's refusal of an action by a session a locked agent started. */
export function lockedAncestorRefusal(ancestorAgentId: string): string {
  return `governance: this session was spawned by agent "${ancestorAgentId}", which is locked down by the emergency kill switch. ${NOTHING_WAS_DONE}`;
}

/** The gate's refusal while a lockdown is in force and the session's origin cannot be read. */
export function lockedLineageUnknownRefusal(): string {
  return (
    "governance: a kill switch is engaged and this session's origin cannot be read, " +
    "so it cannot be shown to be unrelated to the agent that was stopped, and it is locked down with it. " +
    NOTHING_WAS_DONE
  );
}
