// The governance dashboard's operator-facing text, loaded with the page.
//
// **Split out of `en.ts` on 2026-09-09, decision T64.** These are ~32 KB of
// English strings, 10.5 KB gzipped, and they were being loaded at startup by
// every session because the English catalog was a single module. The page they
// belong to is lazy, and most operators never open it.
//
// **How it reaches the running page.** `pages/governance/governance-page.ts`
// imports this module directly, so it lands in that page's chunk and is
// registered into the English catalog when the chunk evaluates — before the
// element renders, so no sentence is ever briefly missing. See
// `registerLocaleStrings` in `lib/translate.ts`.
//
// **What must stay true.** Everything here hangs off the single top-level
// `governance` key. Registration merges at the top level, so a page that
// scattered its strings across keys the core also uses would silently replace
// them. One page, one namespace.
//
// The twenty translated locales are unaffected: each is one lazily-imported
// module holding every key, `governance.*` included, and `en.ts` still merges
// this back in for the translation pipeline.
import type { TranslationMap } from "../lib/types.ts";

export const enGovernance: TranslationMap = {
  governance: {
    /**
     * The deployment and network report (A7).
     *
     * **These strings lived under `quickSettings` until 2026-08-31 and nothing
     * ever read them there.** `oversight-panels.ts` looks them up as
     * `governance.deployment.*`, so every one of the panel's fifteen lookups
     * fell through to its own key and the Root-only report rendered as
     * `GOVERNANCE.DEPLOYMENT.TITLE` above a column of
     * `governance.deployment.status.pass`.
     *
     * Found by T38. Opening the page, and by nothing else. A component test
     * cannot see it: `t()` returning the key is a perfectly good string, so the
     * panel renders, the assertions about *which checks appear* still pass, and
     * only a reader notices that none of it is English. The raw-copy verifier
     * cannot see it either; it looks for hard-coded strings, which is the
     * opposite mistake.
     */
    deployment: {
      title: "Deployment and network posture",
      hint: "How this installation is deployed, checked against the architecture the design specifies. Read-only. These are changed in the gateway configuration on the host, not from here.",
      summary: "Overall",
      counts: "{fail} failed · {warn} warnings · {unknown} not determined here · {pass} passed",
      note: "note",
      status: {
        pass: "pass",
        warn: "warn",
        fail: "fail",
        unknown: "not determined here",
      },
      facts: {
        gateway: "Gateway",
        dir: "Governance directory",
        relocated: "Relocated by OPENCLAW_GOVERNANCE_DIR.",
      },
    },
    title: "Governance",
    intro:
      "Default-deny policy for autonomous agent actions, a tamper-evident audit ledger, and an emergency kill switch.",
    nav: {
      sections: "Sections",
    },
    loading: "Loading governance state…",
    login: {
      title: "Sign in to Governance",
      hint: "Governance uses its own named accounts and roles, separate from the Gateway credential.",
      sessionExpired:
        "Your session ended (after 30 minutes without activity, after 12 hours, or because this account signed in somewhere else), so the page was cleared rather than left showing out-of-date information. Sign in again to continue.",
      bootstrapTitle: "Create the Root account",
      bootstrapHint:
        "No governance account exists yet. The first account created becomes Root, the system owner. " +
        "Root is permanent and its password cannot be reset from here. If you lose it, the only way back in is to delete the accounts file on the server. Store it somewhere safe before continuing.",
      username: "Username",
      password: "Password",
      confirmPassword: "Confirm password",
      passwordMismatch: "The two passwords do not match.",
      passwordTooShort: "Password must be at least {min} characters.",
      signIn: "Sign in",
      createRoot: "Create Root account",
    },
    identity: {
      title: "Identity",
      signedInAs: "Signed in as",
      signOut: "End this governance session",
      signOutButton: "Sign out",
      // What the signed-in tier may actually do, said on the one panel whose
      // subject is "who am I". Without it the role is a bare lowercase token
      // and the rest of the page is the only clue: a Viewer sees far fewer
      // sections than a Root and nothing says why, which reads as a page that
      // failed to load rather than as a tier doing its job.
      canDoLabel: "What this account can do",
      canDoRoot:
        "Root. You own this organisation and manage its people: create accounts, set roles, and delegate agents to Administrators. You can do anything an Administrator can as well.",
      canDoAdministrator:
        "Administrator. You manage agents: register them, write their rules, stop them, and answer escalations. Root manages the accounts.",
      // Two Users, two different accounts. `canAuthorPolicy` is on the
      // identity, so this panel can say which one you are rather than
      // describing the tier and leaving you to work it out — the same
      // ambiguity the Accounts row carried until the state was printed
      // beside the button that changes it.
      canDoUser:
        "User. You operate the agents assigned to you: prompt them, stop them, read their audit trail, and write their rules.",
      canDoUserWithheld:
        "User. You operate the agents assigned to you: prompt them, stop them, and read their audit trail. Root has withheld rule editing from this account, so to change a rule you request it and an Administrator approves.",
      // **The masking promise was wider than the masking** (finding 331,
      // decided by Kinan 2026-09-09). The ledger does mask a Viewer's
      // resource details — `[redacted for viewer role]` — and one section
      // down, Rule requests shows that same Viewer the full pattern and the
      // requester's reason. Both are deliberate: reading the queue is
      // oversight, which is the tier's job, and narrowing it would remove a
      // capability to keep a sentence true. So the sentence is what changes.
      // It now says where masking applies rather than implying it is
      // everywhere, which is the honest version of the same promise.
      // "In full" meant unmasked, and read as "the whole queue": the route serves a
      // Viewer the requests for its own agents and those binding every agent, so one
      // with no agents found an empty queue that held three (finding 378).
      canDoViewer:
        "Viewer. You can read the audit trail for the agents assigned to you, with resource details masked there, and the rule requests for those agents and for rules binding every agent, unmasked. You cannot change anything or prompt an agent.",
    },
    // The Chat page's governance account and its sign-out (OWASP SCP SM-6, 2026-12-09).
    chatAccount: {
      signedInAs: "Governance: {username} ({role})",
      hint: "This page acts as your Governance account. Signing out here signs you out of the Governance page too.",
    },
    // The account's own security (OWASP Secure Coding Practices work, 2026-12-09).
    security: {
      passwordTitle: "Your password",
      forcedTitle: "Choose a new password",
      forcedHint:
        "Root set a temporary password for this account. Choose your own password to continue; until you do, nothing else on this page or the Chat page is available.",
      changePassword: "Change your password",
      passwordRules:
        "At least 8 characters. Not a commonly used password, not your account name, not one character repeated or a run such as 12345678, and not one of your last five passwords. Your other sessions end when it changes.",
      currentPassword: "Current password",
      newPassword: "New password",
      changePasswordButton: "Change password",
      passwordChanged: "Password changed.",
      passwordChangedEnded:
        "Password changed. {count} other session(s) of this account were signed out.",
      failed: "The change could not be made.",
      reauthTitle: "Confirm with your password",
      reauthHint: "This change needs your password again. It stays confirmed for 10 minutes.",
      reauthConfirm: "Confirm",
      reauthCancel: "Cancel",
      previousSignIn: "Your previous sign-in was {at}.",
      failedSince:
        "{count} failed sign-in attempt(s) on this account since then, the last at {at}. If that was not you, change your password.",
      passwordWasReset: "{by} reset your password at {at}.",
      dismiss: "Dismiss",
      // Two-factor sign-in (AM-34).
      mfaTitle: "Two-factor sign-in",
      mfaOn: "On: signing in asks for a code from your authenticator app",
      mfaOff: "Off",
      mfaHint:
        "A second check at sign-in: a six-digit code from an authenticator app on your phone. Turning it on or off asks for your password first.",
      mfaTurnOn: "Turn on",
      mfaTurnOff: "Turn off",
      mfaSetupHint:
        "Add this secret to your authenticator app (type it in, or use the otpauth address below), then enter the code the app shows to finish.",
      mfaCode: "Six-digit code",
      mfaConfirm: "Confirm",
      mfaEnabled: "Two-factor sign-in is on.",
      mfaPromptTitle: "Authenticator code",
      mfaPromptHint:
        "This account has two-factor sign-in on. Enter the six-digit code from your authenticator app.",
    },
    policy: {
      title: "Policy",
      loading: "Loading policy…",
      mode: "Posture",
      modeHint:
        "Enforce blocks or asks on unlisted actions. Monitor lets them through and records what Enforce would have decided; forbid rules and the kill switch still apply.",
      modeEnforce: "Enforce",
      modeMonitor: "Monitor",
      ask: "On an unlisted action",
      // Named in the buttons' own words (QA of 2026-10-19): it explained "Ask on miss"
      // and "Off" beside buttons labelled Ask a human and Deny.
      askHint:
        "Ask a human pauses the agent and waits for a person to approve or refuse. Deny refuses outright (strict default-deny).",
      askOnMiss: "Ask a human",
      askOff: "Deny",
      // T47 4.2, 3.4.7: the two switches above were dimmed below Administrator with no reason.
      adminOnlyHint: "Only an Administrator or Root can change this.",
      // T47 5.3: with rule editing withheld, the forms vanished from Policy with no note here.
      authoringWithheldHint:
        "Root has withheld rule editing from your account, so the forms to add and remove rules are not shown. To change a rule, request it under Rule requests, and an Administrator approves it.",
      noRules: "No allow rules yet",
      noRulesHint: "With no rules, every governed action is unlisted and will be denied or asked.",
      noMatchingRules: "No rules match this filter",
      noMatchingRulesHint:
        "The policy is not empty. This filter matches none of it. Clear the filter to see everything.",
      filterTitle: "Find a rule",
      filterCount: "Showing {matching} of {total} rules",
      filterSearchLabel: "Search rules",
      filterSearchPlaceholder: "Pattern, description or agent…",
      filterKind: "Filter by kind",
      filterAnyKind: "any kind",
      filterTier: "Filter by tier",
      filterAnyTier: "any tier",
      filterEffect: "Filter by effect",
      filterAnyEffect: "allow or forbid",
      filterScope: "Filter by scope",
      filterAnyScope: "any scope",
      filterClear: "Clear",
      addRule: "Add a rule",
      addRuleButton: "Add rule",
      folderGrantTitle: "Allow a folder, except…",
      folderGrantHint:
        "Writes the allow rule and the deny rules for you. Everything it creates appears below as ordinary rules you can edit or remove one at a time.",
      folderGrantFolderLabel: "Folder to allow",
      folderGrantFolderPlaceholder: "e.g. src: the agent may read and write everything below it",
      folderGrantPurposeLabel: "Why this folder is allowed (required)",
      folderGrantPurposePlaceholder:
        "Purpose (required), e.g. The build agent compiles and tests the project",
      folderGrantExceptionsLabel: "Paths inside it that stay forbidden",
      folderGrantExceptionsPlaceholder:
        "One per line, e.g. src/secrets. Leave empty to allow the whole folder",
      folderGrantAgentLabel: "Agent",
      folderGrantAgentPlaceholder: "Agent id, or leave empty for every agent (Administrator only)",
      folderGrantButton: "Allow folder",
      folderGrantWrote: "Written as separate rules:",
      codexSearchCaveat:
        "On the Codex engine a search can still return this path; opening it directly is refused there as it is everywhere.",
      folderGrantExplainTitle: "What this does, and how it differs from search protection",
      removeRule: "Remove",
      whichAgents: "Who does this affect?",
      coreRuleDisable: "Switch off",
      coreRuleHint:
        "Stop enforcing this shipped denial. It stays declared and can be switched back on. The deployment report will report the installation as failing while it is off.",
      coreRuleLocked: "Cannot be switched off",
      // Finding 367: a switched-off core rule, named and offered back to Root.
      coreRuleEnable: "Switch on",
      coreRuleOff: "Switched off",
      coreRuleOffHint:
        "Switched off by Root. This shipped denial is not being enforced, and the deployment report fails until it is switched back on.",
      coreTierTitle: "Why some built-in rules have no Switch off",
      coreTierHint:
        "The built-in denials come in two kinds. Most are ordinary security opinions, and Root can switch those off. The rest are what stop a governed agent reaching the policy, the accounts, the audit ledger and the signing key that makes the ledger tamper-evident — switching one off would let an agent grant itself permissions and then erase the record of having done so. The server refuses that for every account, Root included, so those rows say “Cannot be switched off” instead of offering a button that could not work.",
      agentRequiredPlaceholder: "Agent id (required)",
      agentRequiredHint:
        "Pick one of your agents. Only an Administrator can write a rule that binds every agent.",
      // QA of 2026-10-07: refused only after the press before.
      ruleAgentNotHeld:
        "That agent is not assigned to you, so you cannot write its rules. Pick one of your agents from the list, or ask under Rule requests.",
      bindsOne: "Binds one agent: {agent}",
      bindsAll: "Global. Binds every agent, including ones not created yet.",
      bindsKnown: "Currently known: {agents}.",
      bindsNoneKnown: "No agents known yet.",
      // T47 4.2: for a reader narrowed to their own agents who has none.
      bindsNoneAssigned: "You have no agents assigned, so none are listed here.",
      bindsScoped: "(narrowed to the agents you manage)",
      patternPlaceholder: "Regular expression, e.g. ^ls( .*)?$",
      // Per kind (T93): a network rule names a host, a url rule a whole address with its port.
      patternPlaceholderNetwork: "Hostname, e.g. ^api[.]example[.]com$",
      patternPlaceholderUrl: "Address with port, e.g. ^https://api[.]example[.]com:443/v1(/|\\?|$)",
      kindHint:
        "network: the whole host (api.example.com), every scheme, port and page on it. url: part of a host, compared with the address written as scheme://host:port/path?query, e.g. https://api.example.com:443/v1. Both judge web fetches and browser navigation, and the redirects and links they lead to, which are refused when no rule allows them; a denial of either kind also stops a page's own requests (scripts, images, frames). A denial of either kind wins.",
      // Accessible names for controls that previously relied on their
      // placeholder. A placeholder is not a label: it is not reliably exposed
      // as an accessible name and it disappears once the field has content, so
      // the hint vanishes exactly when somebody reviewing what they typed needs
      // it. The sign-in form already said this in a comment; the rest of the
      // page did not follow it.
      kindLabel: "Resource kind",
      patternLabel: "Rule pattern",
      descriptionLabel: "Rule description (required)",
      descriptionPlaceholder: "Why this rule exists (required), e.g. Lets the agent list files",
      descriptionCount: "Description required: {used} of {max} characters",
      ruleAgentLabel: "Agent this rule applies to",
      ttlLabel: "Rule lifetime in minutes",
      agentPlaceholder: "Agent id (blank = all agents)",
      globalScope: "all agents",
      agentOverride: "Agent override",
      agentOverrideHint: "This agent ignores the installation default above.",
      agentHitlTimeout: "Approval timeout for one agent",
      agentHitlTimeoutHint:
        "Overrides the installation timeout for a single agent. An Administrator sets it for any agent in the organisation; a User sets it for the agents assigned to them. Between 5 seconds and 24 hours.",
      agentHitlTimeoutAgent: "Agent id",
      agentHitlTimeoutSeconds: "Seconds",
      agentHitlTimeoutSave: "Set for this agent",
      // Finding 413: what is set, said where it is set, and the range said before a press.
      agentTimeoutOverride: "Approval timeout",
      agentTimeoutOverrideHint:
        "This agent waits this long for an answer instead of the installation timeout.",
      agentTimeoutSeconds: "{seconds} seconds",
      agentTimeoutRange: "Enter a whole number of seconds from {min} to {max}.",
      hitlTimeout: "Approval timeout",
      hitlTimeoutHint:
        "How long an escalation waits for a human before it times out. The value is in seconds: 300 is five minutes. Between 5 (five seconds) and 86400 (24 hours). Administrator and above.",
      hitlTimeoutSave: "Set timeout",
      userAsk: "Account override",
      userAskHint:
        "Override the approval setting above for one account. Root only. Clear returns the account to the default.",
      userAskAccount: "Account name",
      userAskClear: "Clear override",
      userOverride: "Account override",
      userOverrideHint: "This account ignores the installation default above.",
      userOverrideUnknown:
        "No account of this name exists in this group. Check the spelling, or this override will do nothing until somebody with that name is created.",
      clearOverride: "Use default",
      agentPosture: "Agent posture",
      agentPostureHint: "This agent ignores the installation posture above.",
      observeAgent: "Observe one agent",
      observeAgentHint:
        "Monitor records what the policy would have decided without acting on it, for one agent, so rules can be discovered from real behaviour. Core denials and the kill switch still apply.",
      escalateAgent: "Escalation for one agent",
      escalateAgentHint:
        "What happens when this agent tries something no rule covers, overriding the setting above for this agent alone: Ask a human waits for a person to decide, Deny refuses it. Use default on the agent's row clears it.",
      escalateAgentPick: "Agent to set escalation for",
      agentSettingRequestTitle: "Change one agent's posture or escalation",
      agentSettingRequestHint:
        "An Administrator sets these. To change one for an agent assigned to you, use “Request a change for one agent” under Rule requests.",
      ttlPlaceholder: "Minutes (blank = never expires)",
      ttlHint: "Leave blank for an indefinite rule that never expires.",
      indefinite: "never expires",
      conflictTitle: "Rule added, but an earlier rule already covers it",
      overriddenTitle: "Rule added, but a deny rule overrides it. It will never take effect",
      warningTitle: "This rule is broader than it looks",
      extendsTitle: "Rule added. It extends an earlier temporary rule",
      requestPreviewTitle: "If this is approved",
      ruleCheckTitle: "Check this rule before it is added",
      ruleCheckLead: "Before this {effect} rule for {scope} is added:",
      ruleCheckScopeAll: "every agent",
      ruleCheckScopeAgent: "agent {agent}",
      ruleCheckAddAnyway: "Add anyway",
      ruleCheckChange: "Change it",
      ruleNoticePattern: "Rule pattern:",
      denyBadge: "DENY",
      effectLabel: "Allow or forbid",
      effectAllow: "allow",
      effectDeny: "forbid",
      effectHint:
        "A forbid rule is checked before every allow rule and cannot be overridden by one. Use it for something the agent must never do, whatever else permits it.",
      evaluationTitle: "How these rules are read",
      evaluationHint:
        "Forbid beats allow, always. Every forbid rule is checked first, whatever tier it belongs to, so a narrow forbid carves an exception out of a broad allow. Grant a folder, forbid one subfolder inside it, and the subfolder stays out of reach. Order in this list does not decide anything; effect does.",
      searchCaveatTitle: "Where a forbid rule reaches, and where it only records",
      searchCaveatHint:
        "A forbid rule stops a file being opened. Searches are different: grep and find are judged on the folder they start from, then read everything beneath it, so a search rooted above a forbidden path reaches that path. On the built-in runtime those results are now removed before the agent sees them, and the agent is told how many were withheld. On the Codex backend they cannot be removed, because its protocol has no way to return a corrected result. There the reach is written to the audit trail and not prevented. An agent is only on that backend if an administrator has permitted it, and each agent's permission is shown in the agent list.",
      accessLabel: "Read or write",
      accessBoth: "read + write",
      accessRead: "read only",
      accessWrite: "write only",
      accessHint: "Narrows a path rule to one direction. Leave as read + write to cover both.",
      readOnlyBadge: "read",
      writeOnlyBadge: "write",
      immutable: "built-in",
      tierCore: "core (built-in, cannot be removed)",
      tierBaseline: "baseline (shipped default)",
      tierAdmin: "added by an operator",
      tierAdminBy: "added by {name}",
      conflictDismiss: "Got it",
      expiresIn: "expires in",
      expired: "expired",
    },
    /**
     * Rule display, shared by the panels that list rules.
     *
     * **This block did not exist until 2026-09-01**, so
     * `governance.rules.expires` resolved to nothing and an expiring rule read
     * `path · ^/srv/… · governance.rules.expires 2026-09-10T…` on the one panel
     * an operator opens to find out why an agent is blocked.
     */
    rules: {
      expires: "expires",
    },
    agentPolicy: {
      access: "Who can reach this agent",
      accessHint:
        "Accounts given this agent by assignment. Administrators and Root reach every agent by role and are not listed.",
      accessNobody: "Nobody. No User or Viewer has been assigned this agent.",
      accessUnknown: "Could not load who has access.",
      title: "Agent permissions",
      hint: "Every rule in force for one agent. The global rules that bind every agent, plus any written for this one. This is what the gate consults, not just what the document lists.",
      pick: "Agent",
      pickHint: "Pick an agent you manage, or type its id.",
      // **A Viewer manages nothing** (2026-09-08). The hint above is
      // unconditional, so the one tier that can only read was told to pick
      // an agent it "manages" — the same falsehood, one panel over, as the
      // conversation picker telling an unassigned User they manage every
      // agent. This panel is genuinely useful to a Viewer: reading what is
      // in force is exactly their job.
      pickHintReadOnly:
        "Pick an agent assigned to you, or type its id. You can read the rules in force for it, not change them.",
      // The answer below is real but may be about nobody: global rules bind
      // every agent, so a mistyped id returns a full, confident page. The kill
      // switch already says this for the same free-text field.
      unknownAgent:
        "No agent with this id is registered, running, or assigned to an account. What follows is what would bind it if one existed; check the id if you meant an agent that is already there.",
      show: "Show permissions",
      posture: "Posture",
      escalation: "Ask a human on a miss",
      override: "Set for this agent",
      inherited: "Installation default",
      locked: "Emergency stop",
      summary: "Rules in force",
      counts:
        "{total} total, {global} global, {scoped} for this agent; {allows} allow, {denies} forbid",
      none: "No rules are in force for this agent. Under default-deny it can do nothing.",
      viaGlobal: "global",
      viaAgent: "this agent",
      failed: "Could not load this agent's permissions.",
    },
    ledger: {
      title: "Audit ledger",
      // T47 4.3: why a Viewer's entries are masked.
      redactedTitle: "Some details are hidden from Viewers",
      redactedHint:
        "Entries marked [redacted for viewer role] hide the pattern, path or command. A Viewer sees what happened, when and by whom; Users and Administrators see the details.",
      intent: "Agent said",
      url: "Address",
      // How a request the agent did not name was reached (T94).
      via: "Reached by",
      viaRedirect: "a redirect from an address the agent named",
      viaNavigation: "a page the agent was on (a link, a form, a script or a popup)",
      viaPage: "a request the page made by itself",
      wholeEntry: "Show the whole entry ({count} characters)",
      verify: "Verify chain integrity",
      integrity: "Chain integrity",
      integrityHow:
        "Every entry is hashed with this installation's signing key, and each one carries the hash of the entry before it. Verifying recomputes all of them and compares each link, then checks the total against a separate checkpoint file so that entries deleted from the end are detected too.",
      integrityEvidence:
        "Checked {count} entries, ending at #{headSeq}. Chain head {headHash}. Checkpoint agrees at #{checkpointSeq}. Entries are signed with this installation's key.",
      integrityEvidenceNoCheckpoint:
        "Checked {count} entries, ending at #{headSeq}. Chain head {headHash}.",
      integrityRecheck:
        "Run {command} at the terminal to recompute this independently of the dashboard; the chain head above should match.",
      kindColumn: "Kind",
      intact: "Intact, entries verified",
      tampered: "TAMPERED at entry",
      // Said always, not only when something is missing: a count that appears
      // only on truncation is a count nobody learns to look for (T56's rule).
      showing: "Showing the {shown} most recent of {total} entries",
      // When the page holds only the most recent entries the route returns, {total} is
      // what was loaded, not the size of the trail (2026-10-03).
      showingLoaded: "Showing the {shown} most recent of the {total} entries loaded",
      showMore: "Show the other {count} loaded entries",
      // Under a filter, {total} counts matches and not the trail.
      showingFiltered:
        "Showing the {shown} most recent of {total} matching, out of {held} entries loaded",
      showingCapped:
        "Older entries are on disk and are not loaded here. Run {command} at the terminal to read the whole chain.",
      // "To show", not "yet": a scoped reader's empty view, or a filter's, is not
      // a ledger with nothing recorded in it (finding 333's shape).
      empty: "No audit entries to show",
      emptyHint: "Entries appear here as governed actions happen on the agents you can see.",
      emptyFiltered: "No loaded entries match this filter",
      by: "by",
      adminBadge: "admin",
      filterAll: "All",
      filterAgent: "Agent actions",
      // Selects every entry tagged "admin" (prompts, stops, accounts and requests as well
      // as rule edits). Renamed "Administrative actions" on 2026-11-28 for that reason
      // (T47 3.6.3) and named back the same day at the testers' request; the report and
      // plan use this name.
      filterAdmin: "Policy changes",
      filterAuth: "Sign-ins",
      // T73: a chain that verifies with the ledger's own alerts in it is intact
      // *since* them, and must not read as "intact" alone.
      intactWithAlerts: "Intact since {count} integrity alert(s)",
      // T89: the ledger against what each ended signing period signed.
      signedHistory: "Signed history",
      installationSignedHistory: "Installation ledger signed history",
      signedHistoryHow:
        "At the end of each signing period the installation signs how far this ledger had got, hands over to the next period's key and destroys the old key. This check uses only the public keys: it compares the ledger with what each ended period signed, so a history rewritten afterwards does not match, even when it was rewritten with the ledger's own key.",
      signedHistoryNone:
        "No signing period has ended yet (period {period} began {time}), so the entries so far are protected by the ledger's key alone.",
      signedHistoryEvidence:
        "Agrees with what {count} ended period(s) signed, through entry #{seq}. Later entries are protected by the ledger's key alone until period {period} ends.",
      signedHistoryEvidenceEmpty:
        "Agrees with what {count} ended period(s) signed; the ledger was empty when they ended. Period {period} is running.",
      signedHistoryBreaks:
        "Signing period(s) {periods} began with no handover, because the signing key before was lost or replaced. Each is recorded in the ledger as an integrity alert, and signatures from before a break cannot vouch for the keys after it.",
      signedHistoryRecheck:
        "Run {command} on another machine, against a copy of the governance directory, for the same check done by code this server does not supply.",
      signedAgrees: "Agrees",
      signedAgreesSinceBreaks: "Agrees since {count} break(s)",
      signedDisagrees: "Does not agree",
      signedNothingYet: "Nothing signed yet",
      alertsHeading: "Integrity alerts recorded in the chain",
      alertMissing: "Entries #{from}–#{to} are missing.",
      // T97: the installation chain's events, shown to Root only, numbered in their own chain.
      installationNumber: "installation #{seq}",
      installationEvent: "Installation-level event",
      installationEventHint:
        "recorded in the installation's own audit ledger, outside the organisation's chain. That chain holds what belongs to no organisation (an agent nobody registered, the copy of an organisation's deletion) and every failed or locked-out sign-in, which is recorded alike whether or not the name belongs to an account. Only Root sees these.",
      installationIntegrity: "Installation ledger integrity",
      installationIntegrityHow:
        "The installation's own chain, verified separately from the organisation's in the same way: its own signing, links and checkpoint. Only Root sees it.",
    },
    integrity: {
      // The banner (T73, idea 14). Shown to Administrators and Root. Since T86 D9 it also
      // carries the policy file changed outside the store, so it names both.
      title: "Integrity alert",
      hint: "Governance recorded that one of its own records was changed outside it: the audit ledger's history cut short or rewritten, or the policy file edited outside the governance store. Nothing has stopped; each alert says what was found. Root must find out what happened and acknowledge each alert with the reason.",
      hintAdmin:
        "Only Root can acknowledge these. Tell Root, and keep the governance files as they are until they have looked.",
      entry: "Entry #{seq}, {time}",
      reasonLabel: "What you found, and why it is safe to carry on",
      reasonPlaceholder: "For example: restored from the 3 October backup after a disk failure",
      acknowledge: "Acknowledge",
      // The witness (idea 4), shown to every tier when this browser proved it.
      witnessContradicted:
        "This browser saw the audit ledger reach entry #{seq} on an earlier visit, and the ledger no longer holds that entry as it was. This was recorded in the ledger as an integrity alert; Root has been asked to review it.",
      witnessDismiss: "Dismiss",
      // The remembered signing key (T89), shown to every tier until it is accepted.
      signingBreak:
        "This browser remembers this installation's ledger signing key from {time} (signing period {period}).",
      signingBreakUndated:
        "This browser remembers this installation's ledger signing key from an earlier visit (signing period {period}).",
      signingReason: {
        "rolled-back":
          "The signing history the installation now shows ends at an earlier period than that.",
        "different-key":
          "The signing history the installation now shows names a different key for that period.",
        handover:
          "The signing history the installation now shows does not continue from that key: period {period} was not signed over by the period before it.",
        "not-current":
          "The signing history the installation now shows does not end at the key it says is current.",
        head: "The installation could not show a statement signed with the key its signing history ends at.",
      },
      signingBreakMeaning:
        "The audit history may have been rebuilt, or the installation was restored from an earlier copy, reinstalled, or lost its signing key. Tell Root before relying on the ledger.",
      signingBreakRecorded: "This was recorded in the ledger as an integrity alert.",
      signingAccept: "Trust the history as it is now",
      signingAcceptTitle: "Trust the current signing history?",
      signingAcceptMessage:
        "Do this only if you know why the signing history changed: a restore from a backup, a reinstall, or a lost signing key that Root has looked into.\n\nThis browser will forget the key it remembered and trust the installation as it is now. Your choice is recorded in the audit ledger under your name.",
      signingAcceptConfirm: "Trust it",
    },
    freshness: {
      // Not "the rest of the page is current": when every panel failed, that was
      // the page claiming a freshness it did not have.
      partial: "Some panels could not be reloaded, so what they show may be out of date.",
    },
    confirm: {
      title: "Are you sure?",
      disableUser:
        "Disable this account? It is signed out everywhere now and cannot sign in until enabled again.",
      mfaReset:
        "Turn off two-factor sign-in for this account? It will sign in with its password alone until it turns it on again.",
      removeRule: "Remove this permission? The agent will no longer be allowed to do this.",
      // A forbid rule's removal lifts a restriction; "no longer be allowed" said the opposite.
      removeDenyRule:
        "Remove this restriction? The agent will no longer be stopped by it: whether it may then do this depends on the rules that remain.",
      // An expired rule already decides nothing (T95-T96 D6); "no longer be allowed" was untrue.
      removeExpiredRule:
        "Remove this expired rule? It already applies to nothing, so removing it changes no decision. The audit ledger records the removal and notes that the rule had expired.",
      disableCoreRule:
        "Switch off this shipped protection? It is part of the security floor every installation ships with. It stays declared and can be switched back on, the change is recorded against your account, and the deployment report will report this installation as failing while it is off.",
      setPassword:
        "Set a new password for this account? Every device signed in as this account will be signed out.",
      setOwnPassword:
        "Set a new password for your own Root account? You will be signed out immediately and must sign in again with the new password. Root has no other password recovery. Make sure you have the new one recorded.",
      deleteUser:
        // T47 5.4, 6g.1: the confirmation did not say the server may still refuse.
        "Delete this account? This cannot be undone: it is signed out everywhere at once, and giving this person access again means creating a new account. If it still owns agents or has accounts that answer to it, the deletion is refused until those are moved to someone else.",
      // QA of 2026-10-07: Stop agent is a lockdown, and the agent refused every prompt
      // afterwards with nothing in this sentence saying it would.
      stopAgent:
        "Stop this agent? Work already running is interrupted, and the agent stays locked down, refusing every action and prompt, until it is released under Emergency kill switch.",
      killSwitch:
        "Lock down this agent? Work already running is stopped, and every further action is refused until it is released.",
      // T47 5.4, 6g.1: say beforehand when the change can be refused.
      changeRole:
        "Change this account's role? An Administrator who still owns agents or has accounts answering to them cannot be moved to a lower role until those are given to someone else.",
      changeRoleAction: "Change role",
    },
    users: {
      // Account status on Root's list (OWASP Secure Coding Practices AC-21, AC-22; 2026-12-09).
      lastSignIn: "last signed in {at}",
      neverSignedIn: "never signed in",
      unused: "unused for over {days} days",
      disabledSince: "disabled since {at}",
      temporaryPassword: "temporary password not yet replaced",
      mfaOn: "two-factor sign-in on",
      mfaReset: "Turn off two-factor",
      mfaResetHint:
        "For an account that lost its authenticator: turns its two-factor sign-in off so it can sign in with its password and set it up again.",
      disable: "Disable",
      enable: "Enable",
      disableHint:
        "A disabled account cannot sign in and its sessions end at once. Its record, assignments and history stay, and it can be enabled again.",
      managedByLabel: "Administrator answerable for this account",
      managedByHint:
        "Every User and Viewer answers to one Administrator, who manages their agents. Root can create an Administrator to run themselves.",
      managedByPlaceholder: "Choose an Administrator…",
      noAdministrators:
        "Create an Administrator first. A User or Viewer must have one answerable for it.",
      title: "Accounts",
      created: "Created",
      add: "Create an account",
      // **All four tiers, since 2026-09-08.** This is the only place on the
      // page that explains the tier model, and it described three of the four
      // — omitting **User**, which is the option immediately below it, the
      // least self-evident of the set, and the only one with a further
      // control (rule editing) attached to it.
      addHint:
        "Root manages people. An Administrator manages agents and answers for the accounts under them. A User operates the agents assigned to it — prompting, stopping, and writing their rules unless you withhold that. A Viewer only reads the audit trail, with resource details masked. The password you set is temporary: the person signs in with it within 24 hours and must then choose their own.",
      addButton: "Create account",
      rootPermanent: "root (permanent, cannot be changed)",
      willAnswerTo: "will answer to {username}",
      // Shown on the account row so Root can read the management tree off
      // the list, rather than only being made to choose it at creation.
      answersTo: "Answers to {username}",
      // Moving an account to another Administrator (finding 383). The refusal to demote
      // or delete an Administrator told Root to do this, and nothing on the page could.
      answersToLabel: "Administrator this account answers to",
      // The same, naming the row, for assistive technology (QA of 2026-10-07).
      answersToLabelFor: "Administrator {username} answers to",
      roleFor: "Role of {username}",
      confirmRehome:
        "Move this account to another Administrator? It must hold only agents that Administrator owns; remove any others from its agents first.",
      rehomeAction: "Move account",
      // Shown when a manager is required and none is picked yet. The
      // no-Administrators-at-all case has always been explained
      // (`noAdministrators`); this, the ordinary case, left a dead button
      // with no reason given.
      chooseAdministrator:
        "Choose the Administrator who will be answerable for this account before creating it.",
      // The sole Administrator cannot be demoted, because nobody would be
      // left to answer for them. Said out loud for the reason `rootPermanent`
      // is: a control with one option looks like a page that failed to draw.
      // QA of 2026-10-07: the reason given was about other accounts, shown while
      // nobody answered to this one. The rule holds for the account itself.
      soleAdministrator:
        "The only Administrator. Every User and Viewer must answer to an Administrator, and so would this account once its role changed, so create a second one first.",
      setPassword: "Set password",
      // QA of 2026-10-07: success used to leave only an empty field.
      passwordSet: "Password set; every session it had is signed out",
      newPasswordFor: "New password for {username}",
      newUsernameLabel: "New account username",
      newPasswordLabel: "New account password",
      newRoleLabel: "New account role",
      agentsLabel: "Agents assigned to {username}",
      delete: "Delete",
      // T76: a deletion that finished incompletely. The account is gone and signed out.
      deletionIncompleteTitle: "{username} was deleted, but not everything was finished",
      deletionIncomplete:
        "The account no longer exists and every session it had is signed out. Something after that did not complete; finishing it removes what is left without bringing the account back.",
      deletionCleanupError: "Still held under the name: {reason}",
      sessionsLag:
        "Saved. The signed-in sessions it affects could not be updated ({reason}), so until those accounts sign in again they keep the narrower of the old and the new access.",
      deletionAuditError: "The audit ledger did not record the deletion: {reason}",
      deletionSignedOut: "Deleted and signed out",
      finishDeletion: "Finish deleting",
      cannotDeleteSelf: "You cannot delete the account you are signed in with",
      passwordPlaceholder: "Password (min 8 characters)",
      agentsPlaceholder: "Assigned agents (comma separated)",
      // **The row states the permission; the button states the action.** The
      // button alone was ambiguous in the way permission toggles always are:
      // "Allow rule editing" reads equally as *this account may* and as
      // *click to let it*, and nothing else on the row said which.
      policyAuthoringState: "May write rules for its agents",
      policyAuthoringStateWithheld: "Cannot write rules — Root withheld it",
      policyAuthoringWithhold: "Withhold rule editing",
      policyAuthoringGrant: "Allow rule editing",
      cannotDeleteSelfHint:
        "To remove your own Root account, delete the organisation below. That removes every account and every agent with it.",
      policyAuthoringHint:
        "Whether this account may change the rules for the agents it manages. Withholding keeps everything else: they can still read the policy and audit log, prompt and stop their agents, and request rule changes for an Administrator to approve.",
      saveAgents: "Save agents",
    },
    // Finding 397: the accounts that answer to an Administrator, and their agents.
    managedAccounts: {
      title: "Your accounts",
      description:
        "The Users and Viewers that answer to you. Give each the agents it works with: a User may then prompt and stop them, a Viewer may read their audit trail. You can assign the agents you own, and any agent Root owns.",
      empty: "No accounts answer to you yet",
      emptyHint: "Root creates accounts and chooses the Administrator each one answers to.",
      holds: "holds {agents}",
      holdsNone: "holds no agents",
    },
    organisation: {
      title: "Organisation",
      deleteTitle: "Delete this organisation",
      deleteHint:
        "Removes {accounts}, including your own Root account, {username}, and every agent in this organisation, from OpenClaw as well as from governance; you choose whether only their entries in OpenClaw's agent list go, or everything, the way OpenClaw's own delete removes it. You will be signed out and there is no way back in: there is no password reset. The audit ledger is kept: it is the record of what happened here and is not an operator's to delete. The next account created on this installation starts a new organisation.",
      // QA of 2026-10-07: "Removes all 0 account(s)" was drawn before the accounts had loaded.
      deleteHintCount: "all {count} account(s)",
      deleteHintEvery: "every account",
      confirmLabel: "Type {username} to confirm",
      typeToEnable: "Type {username} exactly to enable this",
      deleteButton: "Delete organisation",
      agentsChoiceMessage:
        'Delete this organisation and everything in it? Every account and every agent goes, your own Root account included, and this cannot be undone. Choose how its agents are deleted from OpenClaw; the audit ledger is kept either way. OpenClaw never deletes its own agent "main" or its default agent its way: if you choose that way, those two are removed from its agent list only, and their files stay on the server.',
      // Finding AI (2026-12-14): the organisation's dialog said "Keep this agent".
      keepOrganisation: "Keep the organisation",
      // Finding AI: added to the result when OpenClaw kept agents on its side.
      deletedListOnly:
        ' OpenClaw never deletes its own agent "main" or its default agent its way, so these were removed from its agent list only and their files stay on the server: {agents}.',
      deleted:
        "Organisation deleted: {accounts} account(s) and {agents} agent(s) removed. Its audit ledger was kept on the server.",
      deletedWithEvidence:
        "Organisation deleted: {accounts} account(s) and {agents} agent(s) removed. Its audit ledger was kept on the server, with {attachments} attachment(s) its entries name.",
      deletedResidue:
        "Organisation deleted, but some files could not be removed and are left on the server: {residue}",
      deletedIncomplete:
        "Organisation deleted: {accounts} account(s) and {agents} agent(s) removed, but some steps after it did not finish, and only you can act on them: {steps}",
    },
    /**
     * Escalations from dashboard prompts, waiting for this account (T68).
     *
     * Shown only to accounts that manage the agent: the Gateway shows these to no
     * Control UI, and the answer is recorded under the account that gave it.
     */
    approvals: {
      title: "Waiting for your answer",
      hint: "An agent you manage asked before doing something no rule covers. Only accounts that manage this agent see this question, and your answer is recorded under your name.",
      // QA of 2026-10-07: the requester was readable only inside the session key.
      askedBy: "Asked while {username} was talking to {agent}:",
      askedByYou: "Asked in your conversation with {agent}:",
      // T86 D7: a chat run's question waits here too; the chat was told to answer here.
      askedFromChat: "Asked through a {channel} chat with {agent}:",
      // Kinan's decision of 2026-10-08: a read into another agent's folder is allowed only by
      // the people responsible for that folder; anyone who manages the reading agent may deny.
      folderYours:
        "This asks to read inside {folder}'s folder, which you are responsible for. Allowing it lets {agent} read files that belong to {folder}.",
      folderNotYours:
        "This asks to read inside {folder}'s folder, so only {allowedBy} can allow it: the files belong to that agent, not to {agent}. You can deny it.",
      folderWithheld:
        "Only {allowedBy} can allow a read inside {folder}'s folder. You can deny it.",
      dismiss: "Dismiss",
      // T86 D5: chosen before pressing "Always allow"; the request it files asks for it,
      // and the Administrator approving the request sees it chosen and may change it.
      alwaysLifetimeLabel: "If you choose Always allow, ask for a rule that:",
      // Finding 386: a press that arrived after the question was answered elsewhere, cancelled
      // or expired. The card goes with the next read, so this is what is left to say so.
      // Worded so it stays true when the request could not be saved (a full queue,
      // T60): that case has its own notice beside this one.
      // Reworded in the QA of 2026-10-07: "until it is approved" stayed on screen after
      // the approval and read as still pending. This wording is true before and after.
      alwaysFiled:
        "“{title}” was allowed this time. Allowing it every time is a request under Rule requests: once an Administrator approves it, the agent stops asking.",
      answerNotUsed:
        "Your answer to “{title}” was not used: someone else answered it first, or it was cancelled. The agent's conversation and the audit ledger show how it ended.",
      // T47 6g.6c: the notice listed three causes; the card's own expiry tells this one apart.
      answerNotUsedExpired:
        "Your answer to “{title}” was not used: the question had expired before your answer arrived. The audit ledger shows how it ended.",
      // R2 of the QA of 2026-10-19: a system notification while the dashboard tab is hidden,
      // shown only where the browser already allows them. Its body is the question itself.
      notifyTitle: "An agent is waiting for your answer on the governance dashboard",
    },
    pending: {
      title: "Awaiting your decision",
      shedTitle: "This list is incomplete",
      shed: "This stack has dropped {count} unanswered question(s) to stay under its limit, so it is not a complete list of what is waiting. Every escalation is still in the audit ledger.",
      // "Ended", not "timed out": a wait can also be cancelled before anyone
      // could answer, and this heading sits over both kinds.
      explainer: "These escalations ended before anyone answered",
      // **"tells you to add a rule" was not true until 2026-09-08** (finding
      // 338): nothing followed a decision, the row simply left the list, and
      // the next identical attempt timed out into this same queue. Deciding
      // to allow now files a rule request, which appears in Rule requests
      // below — a proposal an Administrator approves, never a grant taken
      // here, which is the same answer `allow-always` was given.
      explainerHint:
        'The action was denied and the agent moved on. Answering records your judgement, and "Would allow" also files a rule request below, so an Administrator can make the next attempt succeed.',
      agent: "agent",
      timedOut: "timed out",
      // A stopped run, or a surface that could never show the question.
      cancelled: "cancelled",
      allow: "Would allow",
      deny: "Keep denied",
      // T60's dashboard half: the server's own sentence says why and what next.
      proposalNotSaved: "Your answer was recorded. {reason}",
    },
    agents: {
      title: "Agents in your organisation",
      none: "No agents yet",
      noneHint:
        "Create one below. Agents OpenClaw already has appear here too, with a Register button, once this page can see them.",
      ownedBy: "Owned by {owner}",
      unregisteredHint:
        "This agent exists in OpenClaw but is not governed, so every tool call it makes is refused. Register it to bring it under your policy.",
      // Finding 399: an id the policy names that OpenClaw does not have. Not registrable,
      // because there is nothing to register; its rules bind nothing until such an agent exists.
      policyOnlyHint:
        "Named in this organisation's policy, but OpenClaw has no agent with this id. Its rules bind nothing; remove them under Policy if the id was a mistake.",
      register: "Register",
      remove: "Remove…",
      cancelRemove: "Keep this agent",
      // A13: renaming an agent and giving it to another owner, from its row.
      edit: "Edit…",
      editName: "Display name",
      editNameHint:
        "The name shown on this page. The id, {id}, never changes: every rule and ledger entry uses it.",
      saveName: "Save name",
      renamed: "Renamed {id} to “{name}”.",
      newOwner: "New owner",
      changeOwner: "Change owner",
      changeOwnerHint:
        "Root gives an agent to another Administrator, for instance when its owner leaves.",
      changeOwnerAskRoot: "To give this agent to another Administrator, ask Root.",
      confirmOwner: "Give “{name}” to {owner}?",
      confirmOwnerDetails:
        "{holders} lose this agent: they answer to {previous}, and an agent is assigned only to accounts under its own Administrator; {owner} can assign it again. The change is recorded in the audit ledger.",
      // QA of 2026-10-07: the warning above was shown when nobody held the agent.
      confirmOwnerNobody:
        "No User or Viewer holds this agent, so nobody loses access; {owner} can assign it. The change is recorded in the audit ledger.",
      // An event, like `renamed`: it stays true if the owner is changed again elsewhere.
      reowned: "Gave “{name}” to {owner}.",
      closeEdit: "Close",
      unregister: "Remove from governance",
      unregisterExplain:
        "Stops governing it. The agent keeps running in OpenClaw and its workspace is untouched, but because unregistered agents are refused, it will stop being able to do anything until it is registered again. Reversible.",
      delete: "Delete the agent…",
      deleteExplain:
        "Removes it from governance and deletes it from OpenClaw. Cannot be undone. The next step asks how much goes: only its entry in OpenClaw's agent list, or everything, the way OpenClaw's own delete removes it.",
      deleteChoiceMessage:
        "Delete “{name}”? Both ways remove it from governance and clear its rules, posture and emergency stop, and neither can be undone from this page. They differ in what is left on the server.",
      deleteRosterLabel: "Delete from OpenClaw's agent list only",
      deleteRosterExplain:
        "What it does: removes the agent from OpenClaw's list of agents, as this page always has. Its working folder and files, its conversation history, its scheduled tasks and its saved command approvals all stay on the server.\nWhen to choose it: to keep what the agent produced, to look at or recover later.\nThe catch: an agent created later with the same name picks all of that up. It opens the same folder, sees the same history, runs the old scheduled tasks and gets the old approvals. The page says so when that happens.\nAudit ledger: nothing in it is removed or changed. One new entry records this deletion and says what was left behind.",
      // Finding 416: said only when the folder sits inside another agent's workspace, where
      // OpenClaw leaves it under both deletions.
      deleteNested:
        "Before choosing: this agent's folder is inside {agent}'s workspace, and OpenClaw leaves a folder there in place whichever way it is deleted. The next step asks what happens to it.",
      // Option C of finding 416 (Kinan, 2026-10-08): the folder question, asked after the
      // deletion choice for an agent whose folder is inside another agent's workspace.
      nestedFolderMessage:
        "What happens to the working folder of “{name}”? It is inside {agent}'s workspace, and neither way of deleting the agent removes it. Once the agent is gone, {agent} and everyone who talks to it can read whatever stays there without being asked.",
      nestedFolderTrashLabel: "Move the folder to the trash",
      nestedFolderTrashExplain:
        "What it does: once the agent is deleted, its folder is moved out of {agent}'s workspace into the .Trash folder in the home folder of the account the Gateway runs as, where OpenClaw's own delete puts files.\nWhen to choose it: in most cases. {agent} can no longer read the files, and someone with access to the server can still recover them from .Trash.\nThe catch: nothing on this page brings the folder back. Nothing is deleted at all if the agent is still working, if another agent works inside that folder, or if the governance folder is inside it; the page says which.",
      nestedFolderKeepLabel: "Leave the folder where it is",
      nestedFolderKeepExplain:
        "What it does: the folder stays inside {agent}'s workspace.\nWhen to choose it: when {agent} should take these files over, or you will move them yourself on the server.\nThe catch: {agent}, and everyone who talks to it, can read the files without being asked. The audit ledger records that the folder was left there.",
      nestedFolderTip:
        "This agent's folder is inside {agent}'s workspace. Deleting it asks whether the folder goes to the trash or stays where {agent} can read it.",
      nestedMoved:
        "Its working folder, which sat inside {agent}'s workspace and which OpenClaw leaves in place, was moved to the trash: {path}.",
      nestedKept: "Its folder was left inside {agent}'s workspace, where {agent} can read it.",
      nestedAbsent: "Its folder inside {agent}'s workspace was already gone.",
      nestedFailed:
        "Its folder could not be moved to the trash ({reason}) and is still inside {agent}'s workspace, where {agent} can read it. Move or delete it on the server.",
      deleteFullLabel: "Delete the way OpenClaw does",
      deleteFullExplain:
        "What it does: runs OpenClaw's own delete. The agent's scheduled tasks, saved command approvals and session records are removed, and its working folder, its own folder and its conversation files are moved to a .Trash folder in the home folder of the account the Gateway runs as. Governance's copy of its dashboard conversations goes too; attachments already sent in a prompt are kept.\nWhen to choose it: for a clean end. An agent created later with the same name starts with nothing OpenClaw could remove; anything it leaves is named here and again when you create that name.\nThe catch: the files leave the agent's folders. Nothing on this page brings them back: someone with access to the server has to move them out of .Trash by hand, and they use disk space until then. It is refused while the agent is still working, and when the governance folder is inside one of the folders it would move.\nAudit ledger: nothing in it is removed or changed. One new entry records this deletion and lists what was removed. The ledger never held whole conversations or the contents of files, so those leave with the files.",
      deletedRoster:
        "Deleted from OpenClaw's agent list. Its files, history, scheduled tasks and approvals are still on the server.",
      deletedFull:
        "Deleted the way OpenClaw does: {count} folder(s) moved to .Trash in the Gateway account's home folder.",
      deletedFullResidue:
        "OpenClaw reported success but left this behind: {what}. An agent created with this name will pick it up, and the page says so when that happens.",
      deletedFullKept:
        "{attachments} sent attachment(s) were kept, because audit ledger entries name them.",
      deletedFullIncomplete:
        "OpenClaw could not move some of its files: {paths}. Creating an agent with this name waits until that clean-up finishes.",
      removeCleanupFailed:
        "Deleted, but its dashboard conversations could not be removed: {reason}",
      leftovers:
        "This name belonged to a deleted agent, and the new agent has what that agent left on the server: {what}.",
      leftoverWorkspace: "files in its working folder",
      leftoverHistory: "its conversation history",
      leftoverJobs: "{count} scheduled task(s)",
      leftoverApprovals: "its saved command approvals",
      leftoverAgentFolder: "its agent folder",
      confirmUnregister: "Stop governing “{name}”?",
      confirmUnregisterDetails:
        "The agent and its workspace stay exactly as they are. It will be refused on every tool call until it is registered again, and you can register it again at any time.",
      // Both kept to one clause: a completed-but-incomplete deletion needs the
      // reason more than it needs prose, and every string here is charged to the
      // startup bundle (finding 321).
      removeAuditFailed: "Deleted, but NOT written to the audit ledger: {reason}",
      removeClearFailed: "Deleted, but its rules could not be cleared: {reason}",
      idLabelHelp: "Identifier",
      workspaceLabelHelp: "Working directory",
      modelLabel: "Model",
      modelPlaceholder: "Model, optional — OpenClaw uses its default",
      createTitle: "Create an agent",
      createHint:
        "Creates a real OpenClaw agent and records it here in one step. You own it, and it is governed from the moment it exists.",
      // **Root picks the owner, so "you own it" is not true for Root**
      // (2026-09-08). The form shows an owner select to Root alone —
      // `mustChooseOwner` — and an agent Root creates for an Administrator
      // is answerable to that Administrator, not to Root. The hint was
      // written for the tier that has no choice to make.
      createHintChooseOwner:
        "Creates a real OpenClaw agent and records it here in one step. It is governed from the moment it exists, and the account you choose below is the one answerable for it.",
      nameLabel: "Agent name",
      idLabel: "Agent id",
      idPlaceholder: "Agent id — optional, derived from the name",
      workspaceLabel: "Workspace",
      workspacePlaceholder: "Working directory — optional, OpenClaw chooses one",
      ownerLabel: "Owning account",
      ownerPlaceholder: "Choose who owns this agent…",
      ownerRootSuffix: "{username} (you, Root)",
      // Root's owner choice beside Register (finding 407); names the row's agent.
      registerOwnerLabel: "Who will own {agent} once registered",
      create: "Create agent",
      // Shown while an agent is being created (finding 384): the wait is long and was silent.
      // No longer says "the emergency stop stays available meanwhile": the please-wait window
      // below covers the page, stop button included, for up to 20 s (Kinan, 2026-12-17).
      creating: "Creating {name}. This can take a minute or more.",
      // The window that covers the page while the agent is created (Kinan, 2026-12-17).
      creatingWaitTitle: "Creating {name}…",
      creatingWaitHint:
        "Please wait. This window closes when the agent has been created, or after {seconds} seconds, whichever comes first.",
      created:
        "Created {id}, and OpenClaw has picked it up. That id is what you use to talk to it, write rules for it, or stop it.",
      // Appended only when the id was already carrying something (T55). Kept to
      // one clause because every string here is charged to the startup bundle
      // (finding 321), and because the detail belongs in Agent permissions,
      // which is where this points.
      inherited: "That id already carried {what}, which now applies to this agent.",
      inheritedRules: "{count} rule(s)",
      inheritedMode: "a posture override",
      inheritedAsk: "an escalation override",
      inheritedTimeout: "an escalation timeout",
      inheritedLocked: "an active stop",
    },
    conversation: {
      taskForAgent: "Task for {agent}",
      taskDetails: "Started by {username} at {time}",
      cancelTask: "Cancel task for {agent} started at {time}",
      runningTask: "Running",
      stopping: "Stopping…",
      savingReply: "Saving reply…",
      cancelRequested: "Cancellation requested. The task stays listed until it finishes stopping.",
      noLongerRunning: "This task is no longer running. The list has been refreshed.",
      // Finding 415: the fallback when a refusal arrives without a reason of its own.
      promptRefused: "The prompt was refused before it ran; nothing was sent to the agent.",
      newerTaskRunning:
        "That task had already finished. A newer task is running for {agent}; press Cancel on it to stop that one.",
      runsUnavailable:
        "Running tasks could not be refreshed. The last known state is shown; try refreshing the page. {reason}",
      replyRefreshFailed:
        "The task finished, but its saved reply could not be refreshed yet. This page will try again. {reason}",
      switchBlocked:
        "A task for {agent} is still running in this tab. Cancel it or wait for it to finish before opening another conversation.",
      taskInProgress: "Task in progress",
      title: "Your agents",
      open: "Talk",
      close: "Close",
      agentHint:
        "Send this agent a task. Every action it takes is still checked against your policy.",
      chooseAgent: "Agent to talk to",
      chooseAgentHint:
        "You manage every agent, so there is no assigned list. Pick one, or type an id.",
      // **The User tier reaching the same empty state means the opposite**
      // (2026-09-08). The branch above keyed on "the assigned list is empty",
      // which is true both for an Administrator, who has no list because
      // their scope is every agent, and for a User who has a list with
      // nothing in it. A User with no agents was told "You manage every
      // agent" — the exact inverse of their tier, on the one tier the
      // distinction is for, and an invitation to type an id the server will
      // refuse.
      chooseAgentHintUnassigned:
        "No agents are assigned to you yet. You can only work with agents an Administrator assigns to you; ask yours to add one.",
      chooseAgentHintUnassignedNamed:
        "No agents are assigned to you yet. You can only work with agents an Administrator assigns to you; ask {admin} to add one.",
      chooseAgentPick: "Choose an agent…",
      // The row title for a User with an empty assignment. "Agent to talk
      // to" labelled a control that is no longer offered to that tier, so
      // it read as a field that had failed to draw (2026-09-08).
      noAssignedTitle: "No agents assigned to you",
      // Shown in place of the message box when an agent is taken away from a
      // User while its conversation is open: the box could only be refused.
      noLongerAssigned:
        "This agent is no longer assigned to you, so you cannot send it messages. Ask an Administrator if you still need it.",
      // Its own name. The picker and the id box beside it both answered
      // to "Agent to talk to", so the row offered a screen reader two
      // controls it could not tell apart (2026-09-08).
      typeAgentId: "Or type an agent id",
      loading: "Loading the conversation…",
      empty: "No messages yet. Send the first one below.",
      emptyReply:
        "The agent finished without saying anything. That is a real outcome, not a failure — it happens when every action it tried was refused by your policy. The audit ledger below records what it attempted.",
      transcriptLabel: "Conversation with {agent}",
      you: "You",
      send: "Send",
      sending: "Working…",
      failed: "The run did not complete",
      promptLabel: "Message to the agent",
      promptPlaceholder: "Ask the agent to do something…",
      unsupported:
        "This process cannot run agents, so prompting is unavailable here. Start the Gateway to enable it.",
      working: "replying…",
      thinking: "Working. Nothing said yet.",
      waitingForYou:
        "It is waiting for your answer: it asked before doing something no rule covers. The question is at the top of this page.",
      goToQuestion: "Go to the question",
      cancel: "Cancel",
      cancelHint:
        "Stops this one prompt. The agent stays available. Use Stop agent for an emergency.",
      attach: "Attach",
      attaching: "Uploading…",
      attachHint:
        "Send files with your message. The audit trail records each file's name, type, size and fingerprint. Never its contents.",
      attachmentsQueued: "Files attached to this message",
      attachmentRemove: "Remove {name} from this message",
    },
    sessions: {
      title: "Active agent sessions",
      running: "running",
      runningFor: "running for",
      lockedDown: "locked down",
      stop: "Stop agent",
      observe: "Observe",
      stopObserving: "Stop observing",
      observing: "observing (not blocking)",
      followsDefault: "follows installation",
      // Kept short on purpose: every locale string is charged to the startup
      // bundle, which finding 321 is about.
      startedBy: "started by {username}",
      idle: "No agent sessions are running",
      idleHint: "Sessions appear here while an agent is working.",
      unavailable: "Live session view unavailable",
      // **"not available from the CLI" named a surface removed on 2026-09-07**
      // and said so to an operator until 2026-09-08 (finding 320). It survived
      // the nineteen-document rewrite, the eleven-finding audit written to
      // catch exactly this, and the standing removal probe — because all three
      // searched for the command's *spelling*, `openclaw governance ...`, and
      // this sentence names the surface in prose instead. Finding 285's class,
      // one string over, with the search that found 285 unable to see it.
      //
      // Rewritten to what is actually true of this state now: the view needs
      // the Gateway's own run registry, so a process that is not it, or is not
      // finished starting, cannot answer. The second sentence is the one an
      // operator meeting this panel needs, because "I cannot see what is
      // running" reads like "the gate is off" and is not.
      unavailableHint:
        "This view comes from the Gateway's own run registry, so it cannot be shown before startup finishes or from a process that does not run agents. Policy is still enforced and the audit ledger is still recording.",
    },
    system: {
      title: "System resources",
      memory: "Memory in use",
      cpu: "Processor",
      uptime: "Uptime",
      host: "host",
      gateway: "gateway",
    },
    // T86 D5, option A: how long a rule made from a request lasts. Offered on the request
    // form, the approval row and beside "Always allow"; "never expires" is the default.
    lifetime: {
      never: "Never expires",
      lasts: "Lasts {duration}",
      minute: "{count} minute",
      minutes: "{count} minutes",
      hour: "{count} hour",
      hours: "{count} hours",
      day: "{count} day",
      days: "{count} days",
    },
    requests: {
      title: "Rule requests",
      by: "requested by",
      // T86 D5: the lifetime the requester asked for, the approver's choice, and the result.
      asksLifetime: "asks for the rule to last {duration}",
      requestLifetimeLabel: "How long the rule should last once approved",
      approveLifetimeLabel: "How long the rule lasts if you approve it",
      ruleExpires: "the rule expires {when}",
      ruleExpired: "the rule expired {when}",
      // C15: a request filed by answering an escalation, named for who answered.
      answeredEscalation: "{name}, answering an escalation",
      decidedBy: "decided by",
      // QA of 2026-10-07: a rejection reached the requester as the bare word. The
      // note travels with either press and is shown on the decided request.
      noteLabel: "Note to {name} (optional)",
      notePlaceholder: "Why, in a sentence they will read",
      approve: "Approve",
      reject: "Reject",
      pending: "awaiting an administrator",
      empty: "No rule requests",
      emptyHint: "A User can request access here when an action outside their scope is denied.",
      submit: "Request a rule",
      // **Split in two, because only the first sentence has a tier in it**
      // (2026-09-08). The whole hint was written for the User this queue
      // exists for and was then shown to Administrator and Root as well, so
      // the two tiers that *decide* these requests were told to "ask an
      // Administrator" — and both can simply write the rule. Finding 303's
      // shape: one sentence, one tier, every tier reading it.
      submitHintAsk: "Ask an Administrator to allow something outside the agents you manage.",
      // What the form does, which is true whoever is looking at it.
      submitHint:
        "Approving creates the rule. Naming an agent scopes the rule to it; leaving the agent blank asks for a rule binding every agent.",
      reasonPlaceholder: "Why do you need this? Up to 500 characters.",
      reasonLabel: "Reason for this request",
      agentLabel: "Agent this request is for",
      agentPlaceholder: "Agent id (blank = every agent)",
      scopeAgent: "for agent",
      settingTitle: "Change {setting} to “{value}”",
      settingAsk: "escalation",
      settingMode: "posture",
      settingKind: "agent setting",
      scopeGlobal: "EVERY AGENT",
      submitButton: "Submit request",
      // A11: the form that files an agent-setting request, which the server has
      // taken since T4 and nothing on the page could send. No `off` posture is
      // offered, and the hints say so (finding 365).
      settingRequestTitle: "Request a change for one agent",
      settingRequestHintAsk:
        "Only an Administrator sets an agent's posture, or what happens when it tries something no rule covers. Ask for a change to one of your agents here; approving it applies the change. Governance cannot be switched off.",
      settingRequestHintRecord:
        "Records the change as a request, decided in this queue; approving it applies the change. A posture or an escalation can also be set directly under Policy. Governance cannot be switched off.",
      settingAgentLabel: "Agent to change",
      settingLabel: "Setting to change",
      settingOptionMode: "Posture (enforce or monitor)",
      settingOptionAsk: "On an unlisted action (ask a human or deny)",
      settingValueLabel: "Requested value",
      settingValuePick: "Choose a value…",
      settingReasonLabel: "Reason for this change",
      settingSubmit: "Request change",
      // Finding 366: a request for an agent deleted before anybody decided it.
      // Finding 379: a request can also name an agent that was never registered.
      agentGone:
        "The agent this request was made for has been deleted, or was never registered with governance, and the name is either unregistered or now held by a different agent. Approving would write a rule or setting onto that name, so only Reject is offered.",
    },
    kill: {
      title: "Emergency kill switch",
      noticeUnconfirmed:
        "Stop signal sent, but the agent was not confirmed to have stopped. Runs and background processes signalled:",
      // Both numbers, labelled by what they measured (2026-10-22). The second runs from
      // the button press, so it includes saving the lockdown and the signal itself.
      timingSignalled: "stop signal sent in {ms} ms",
      timingConfirmed: "confirmed stopped {ms} ms after the request",
      timingUnconfirmed: "gave up confirming {ms} ms after the request",
      noticeStopped: "Lockdown engaged. Runs and background processes stopped:",
      // Not a warning (2026-10-03). It used to tell the operator to "check whether the
      // id is correct", from before the route refused an id that is not registered
      // here; now the id is always a real agent, and nothing running is the common case.
      noticeNoRuns:
        "Locked down. Nothing was running for this agent, so nothing had to be stopped. Every further action it attempts is refused until it is released.",
      noticeNoTermination:
        "Lockdown engaged, but in-flight termination is unavailable here. Anything the agent is doing right now continues until it finishes. Further actions are blocked.",
      noticeAuditFailed:
        "Lockdown engaged and in force, but this stop could not be written to the audit ledger, so the trail has no record of it: {reason}. Check the governance directory is writable, then note the stop by hand.",
      noticeSaveFailed:
        "Lockdown engaged and its runs stopped, but the lock could not be saved to the policy file: {reason}. The agent stays locked until the Gateway restarts; check the governance directory is writable, then press Lock down again so the lock is saved.",
      engage: "Lock down an agent",
      /**
       * ~~"Root only."~~ **Wrong on every surface, and wrong for the life of the
       * panel (T42, 2026-09-01).** The route admits a User with
       * `canManageAgent`; the panel itself was shown to Administrator and above;
       * and this string said Root. Two strings now, because the two tiers are
       * making different promises, and neither says "only", because the word
       * was doing the damage: it told a User the one emergency control was not
       * theirs.
       */
      hintAdmin:
        "Immediately denies every future governed action from this agent. You can stop any agent in your organisation.",
      hintUser:
        "Immediately denies every future governed action from this agent. You can stop the agents assigned to you.",
      notYourAgent:
        "That agent is not assigned to you, so you cannot stop it. Ask an Administrator, or pick one of your own agents from the list.",
      /**
       * The status beside the "Emergency stop" row in the per-agent policy
       * view. **Missing until 2026-09-01**, so that row rendered the literal
       * text `governance.kill.engaged` next to "Emergency stop". Finding 179's
       * class, found by resolving all 317 keys the governance UI uses against
       * this catalogue rather than by reading the panel.
       */
      engaged: "Engaged, this agent is locked down",
      agentIdPlaceholder: "Agent id",
      unknownAgent:
        "No agent with this id is registered, running, locked down, or assigned to an account, so Lock down will be refused. Check the id: the agent you meant keeps running until it is locked down.",
      // Known to the page and not governed, which the refusal below called
      // "you do not manage" — false for the Root and Administrator who read
      // it, and silent about the one thing that fixes it.
      unregisteredAgent:
        "This agent is not registered, so there is no policy record to lock down and the stop will be refused. Register it under Agents in your organisation first.",
      button: "Lock down",
      release: "Release",
      noneLocked: "No agents are currently locked down",
    },
  },
};
