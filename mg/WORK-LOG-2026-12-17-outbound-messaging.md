# Work log, 2026-12-17: outbound messaging under the gate (decision 11, option A)

Session "Session chaining on completion". Started on the handoff message from the session
"Handoff report 2026-12-17", sent on Kinan's word. Kinan was away for about 7 hours and told
this session to make any decisions itself, based on safety, the supervisor's email, precedent and
judgement, and to document them. They are listed in §2, each with its reason, so he can check or
reverse them.

Brief: `docs-notes/report/HANDOFF-2026-12-17-RESULTS.md`, "Brief for the outbound-messaging
session". Decision record: `docs-notes/report/SUPERVISOR-REVISION-2026-12-17.md` §4 item 11, §5
item 0. Report entry: C179 in `docs-notes/report/DOCUMENTATION-UPDATES.md` §3.18.

The working tree holds the other session's uncommitted C172–C178. Of its files this work touches
only `src/governance/policy-engine.ts` (the gate: about 30 lines added, nothing of C172–C178
changed). Nothing is committed.

## 1. Design check: what each tool names as the recipient

Read from each tool's own schema and execution code, not assumed:

| Tool                                       | Where                                                                | Recipient                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Text                                                                                                                                        |
| ------------------------------------------ | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `message`                                  | `src/agents/tools/message-tool.ts` (`buildRoutingSchema`, `execute`) | `channel` + `target` / `targets[]` / `to` / `channelId`; plugin alias fields (`chatId`, `guildId`…, `messageActionTargetAliases`); `accountId` picks the bot account, `gatewayUrl` another Gateway. **With none of these** the host sends to the conversation the turn came from (`toolContext.currentChannelId` / `currentMessagingTarget`, or the session's delivery route on webchat). Actions with no conversation (`MESSAGE_ACTION_TARGET_MODE` "none": `broadcast`, `kick`, `ban`, `channel-create`…) | `text`, `message`, `content`, `caption`, `SendMessage`, `quoteText`, poll fields, `presentation`, `interactive`; attachments by path or URL |
| `conversations_send`, `conversations_turn` | `src/agents/tools/conversation-tools.ts`                             | `conversationRef` (`conv_` + 32 hex), opaque; the Gateway resolves it with `resolveConversation` (agent's registry) to `{channel, target, accountId, threadId…}` (`src/gateway/conversation-send.ts`)                                                                                                                                                                                                                                                                                                       | `message`                                                                                                                                   |
| `sessions_send`                            | `src/agents/tools/sessions-send-tool.ts`                             | another local session: `sessionKey`, else `label` (+ `agentId`), else `agentId`'s main session. Cross-agent sends need `tools.agentToAgent`                                                                                                                                                                                                                                                                                                                                                                 | `message`, or aliases `SendMessage`, `content`, `text` (`normalizeSessionsSendArguments`)                                                   |
| `heartbeat_respond`                        | `src/agents/tools/heartbeat-response-tool.ts`                        | none named; with `notify: true` the host delivers `notificationText` to the heartbeat target the operator configured                                                                                                                                                                                                                                                                                                                                                                                        | `notificationText` (and `summary`)                                                                                                          |

Precedent read: `qa-round11.test.ts` `DELIBERATELY_UNGOVERNED` (T8 of 2026-08-26, "the
integration is the permission"; the reply is the product on a chat deployment); `qa-round12.test.ts`
pinned the send as allowed and recorded `ungoverned` with its destination; `voice_call` (finding
450, Kinan 2026-10-28) governs the number as `voice_call:to:<number>` and leaves the spoken text
out of the resources; T86 D2-A refuses the working folder as a path; core denials block in
monitor.

## 2. Decisions taken in Kinan's absence (each reversible)

The brief asked for each design choice to be explained to Kinan one at a time, with a
recommendation. He was away and said to decide; so each is decided here, in plain terms, with
the option not taken, so he can reverse any of them. Copied into the decision record (§4 item 11).

- **M1. How a recipient is written in a rule.** Each recipient of a send is one `command`
  resource, `message:<action>:<channel>:<target>` (e.g. `message:send:telegram:12345`). An
  Administrator allows a recipient with an ordinary command rule, and "Always allow" on an
  escalation proposes exactly that recipient. _Why:_ the same shape `voice_call:to:<number>`
  already has (finding 450, Kinan's decision of 2026-10-28); the requirements name three resource
  kinds and a `command` rule needs no change to the rule editor, the policy file or the
  verifiers. _Not taken:_ a fourth resource kind `message` (cleaner on the dashboard, but a much
  larger change across the policy format, the UI and both verifiers).
- **M2. The reply to the person who wrote in needs no rule.** A send that names no destination
  goes where the host routes it, the conversation the turn came from, and is judged as
  `message:<action>:source`; a new shipped baseline rule allows it. A target that names the
  session's own conversation (read from the session key) counts the same. _Why:_ T8's reason
  still holds: on a chat deployment the reply is the product, and asking a person before every
  reply would make the agent unusable. The destination there is the host's choice, not the
  agent's. _Not taken:_ asking for every send. An Administrator can get that by removing the rule.
- **M3. What counts as "no destination named" is strict.** Only when the call carries no
  routing field (`channel`, `target(s)`, `to`, `channelId`, `accountId`, `gatewayUrl`,
  `gatewayToken`) and no field outside the known content fields, and only for actions that go to
  a conversation. Any other field (a plugin's own `chatId`, `guildId`, `userId`) makes the
  recipient the agent's choice: it is judged, with the fields listed in the resource
  (`message:send:current:chatId=-100777`) so the person asked sees them. _Why:_ the gate cannot
  read a plugin's alias fields the way the plugin does, so it fails closed. _Cost:_ a plugin-
  specific reply that uses such a field is asked once; "Always allow" then covers it.
- **M4. Conversation references are looked up.** `conversations_send` and `conversations_turn`
  name an opaque `conv_…` reference; the gate resolves it through the same registry the
  Gateway's send uses, so the rule names the real `channel:target`, and one rule covers
  `message` and these two alike. Both are judged as `send` (the turn's awaited reply is inbound).
  An unknown reference is judged as `message:send:unresolved:<ref>`, which no ordinary rule
  matches (the send itself fails on it anyway).
- **M5. `sessions_send` is governed** as `message:send:session:<key>` (or `label=…;agent=…`, or
  `agent=…`, in the tool's own order), with no shipped rule, so it is asked. _Why:_ handing text
  to another agent's session can make that agent act or post; the brief lists the tool.
- **M6. `heartbeat_respond` goes through on a shipped rule.** It names no recipient; the
  notification goes to the heartbeat target the operator configured (`voice_call`'s precedent:
  a configured default is the operator's choice). Judged as
  `message:send|record:heartbeat:configured`, allowed by a second baseline rule. Its text is still
  checked for credentials.
- **M7. A credential in a message is refused, always.** The ledger's own detector (the pattern
  redactor plus the prose pass, `redactLedgerText`'s two passes) is run over **every** text field
  of the call (a tool may take its text under several names: `sessions_send` reads `content`,
  `text` and `SendMessage` too), media and routing fields left out. A hit refuses the call
  before any rule is consulted, in `monitor` too, like a core denial, and no rule or approval
  lifts it. Recorded `deny`, rule `outbound-message-secret`, against the recipient; the refusal
  sentence never quotes the text. _Why:_ the supervisor asked for content validation; a person
  approving a send cannot be relied on to spot a key; and the ledger's detector is already the
  project's definition of a credential, so the ledger and the gate cannot disagree. Checked on
  ordinary text (no false hit on "reset your password", commit hashes, order numbers).
  _Not taken:_ asking a person instead of refusing (the point is that the secret never leaves).
- **M8. The text is not a rule resource**, as for `voice_call` (a rule matching text would make
  every send a question). It is shown, redacted and cut to 600 characters, to the person asked
  to approve, with every other unlisted recipient the same call would reach ("Also to: …"), under
  the title "Governance: message to an unlisted recipient". _Why:_ one answer approves the whole
  call, so the person must see everything it does. The ledger records the recipients (one entry
  each); the text stays in the session transcript, as before for every other tool's arguments.
  (Before today the ledger kept a redacted summary of the whole call as the `ungoverned` entry.)
- **M9. Every `message` action is judged**, including those with no conversation (`broadcast`,
  `kick`, `ban`, `channel-create`, `member-info`…), as `message:<action>:<channel>:default` or
  with their fields listed. `broadcast` with no channel is `…:all:default`. _Why:_ it is one tool
  and the gate cannot reliably tell a read from a moderation act; failing closed is the safe
  side. _Cost:_ those actions are now asked unless an Administrator allows them.
- **M10. Existing installations get the two shipped rules once** (policy document version 6,
  the way version 3 brought the network hosts): one an Administrator removes afterwards stays
  removed.
- **M11. Attachments are not judged as file reads in this change.** A `message` call can attach
  a file by path. The host already confines that to the agent's own folders
  (`getAgentScopedMediaLocalRoots`), and the recipient is judged; but a core path denial (`.env`)
  is not applied to the attachment. Judging attachment paths as reads is the natural next step
  (the T86 D2-A precedent), but doing it right needs the host's own path resolution confirmed
  first (finding 428's lesson), so it is **left for Kinan to decide**, recommended.
  **Superseded the same day:** Kinan said "do M11" (afternoon); built, see §8.

- **M12 (a consequence, not a choice).** A scheduled job or any run with no person behind it
  that posts to a **named** channel or target now needs a recipient rule; with none it waits for
  an answer on the dashboard and, if nobody answers in the approval timeout, is refused. Replies
  to the conversation a run came from are unaffected (M2). Operators moving to this build should
  allow the channels their scheduled jobs post to (one command rule per recipient, e.g.
  `^message:send:telegram:-100123$`). Checked: the `message` tool prepares no arguments before
  the gate, so a plain reply reaches it with no destination and is judged as `source`.

- **Not done, possible refinement.** The before-tool-call hook knows the turn's source route
  (`turnSourceChannel`/`turnSourceTo`, used for approval routing) but does not pass it to the
  gate. Passing it would let an explicit target equal to the source be recognised in sessions
  whose key names no peer (the default `main` DM scope). Today such a send is asked once and
  "Always allow" covers it after.

## 3. Built (uncommitted)

- `src/governance/outbound-messaging.ts` (new): the four recipient extractors (`message`,
  conversations, `sessions_send`, `heartbeat_respond`), the credential check
  (`outboundMessageCarriesSecret`: the ledger's two redaction passes over every text field,
  media and routing fields left out), the approval preview (body fields, redacted, quoted, cut
  at 600 characters).
- `src/governance/outbound-gate.ts` (new): `refuseOutboundSecret` (ledger `deny`, rule
  `outbound-message-secret`, fixed refusal sentence) and `escalationText` (title, "Also to: …",
  preview). Split out because `policy-engine.ts` sits at the 700-code-line limit.
- `src/governance/resource-extraction.ts`: the five tools registered through `messagingSpec`;
  `GovernedToolSpec` gains `carriesSecret`, `preview`, and a fourth `extract` argument
  `caller` (agent id and session key) for recipients the parameters alone do not name.
- `src/governance/policy-engine.ts` (shared with C172–C178, which are untouched): the import;
  the secret refusal after the no-extractor branch and before the working-folder check (so after
  the posture, lockdown and Codex checks, before any rule); `caller` passed to the main
  extraction; every unlisted resource kept in `misses`; the question's title and text from
  `escalationText`. Other tools' questions are unchanged (tested).
- `src/governance/baseline-policy.ts`: two baseline rules (replies to the source conversation;
  heartbeat), `BASELINE_MESSAGING_RULES`, `baselineRulesNewerThan`.
- `src/governance/policy-store.ts`, `policy-types.ts`: policy document version 6; the shipped
  rules newer than a stored document are added once (`missingShippedRules`, replacing
  `missingBaselineHosts`).
- Tests: `src/governance/outbound-messaging.test.ts` (new, 24); `qa-round11.test.ts` (the five
  leave `DELIBERATELY_UNGOVERNED`, with the reason); `qa-round12.test.ts` (the T8 pin replaced
  by two tests: reply to source allowed and recorded, named recipient asked).

**Trap avoided:** `outbound-messaging.ts` first imported `redactLedgerText` from
`audit-ledger.ts`; `resource-extraction.ts` would then load the whole ledger module. It
rebuilds the same two passes from `logging/` instead.

## 4. Code checks

- Red check: with only the five registry lines removed, 10 of the new and rewritten tests fail
  (every one that expects anything but "allowed, recorded ungoverned"); the extractor and
  upgrade tests do not depend on the registry and pass either way.
- `src/governance/*.test.ts` + `src/gateway/governance-*.test.ts` (shell-expanded): **274
  files, 4311 passed, 6 skipped, 0 failed** (1344 s). Run before the final refactor into
  `outbound-gate.ts` and the preview quoting; the affected files were rerun after each (see
  below).
- After the refactor: `outbound-messaging`, `qa-round11`, `qa-round12`, `policy-engine`,
  `command-working-folder`: 134/134. After the quoting fix: `outbound-messaging` 24/24.
- tsgo: `tsconfig.core.json` 0, `tsconfig.core.test.non-agents.json` 0,
  `tsconfig.core.test.agents.json` 0.
- Code lines (lint's max-lines, comments and blanks skipped): `policy-engine.ts` went to about
  713 with the first version; moved into `outbound-gate.ts`, now about 695;
  `policy-store.ts` about 698.

## 5. Live QA (laptop fixture, 2026-12-17)

Fixture: fresh state and governance folders in this session's scratchpad (`live/`), launch
entry `governance-gateway-msg` (port 18905, a local test token, `gateway.tools.allow` lifting
the HTTP deny on `sessions_send` and the two conversation tools), build of today's tree
(`build-all` 23 min). A test Root account created on the dashboard (credentials in the
fixture folder), agent `main` registered. Calls driven through `POST /tools/invoke`, which runs
the same before-tool-call gate as an agent's own call; escalations answered on the dashboard in
the browser pane. No chat channel is connected, so a call the gate lets through then fails in
the tool ("tool execution failed"); what is tested is the gate's decision and record.

| #   | Call                                                                                                 | Result                                                                                                                                                                    | Ledger                                                                                                                                                         |
| --- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0   | fresh installation, Policy page                                                                      | 25 rules, the two new baseline rules listed and removable                                                                                                                 | —                                                                                                                                                              |
| 1   | `message` send, no destination                                                                       | through the gate in 1.2 s                                                                                                                                                 | `message:send:source` allow, the new baseline rule                                                                                                             |
| 2   | `message` send to telegram targets 111222 and 333444                                                 | dashboard card "Governance: message to an unlisted recipient", naming 111222, "Also to: message:send:telegram:333444", and the text; answered **Always allow** after 22 s | both `ask`; answer recorded under msgroot; rule request `^message:send:telegram:111222$` filed; then `allow`                                                   |
| 3   | rule request approved on the dashboard; send to 111222 again                                         | through, no question, 1.1 s                                                                                                                                               | `allow`, the approved rule                                                                                                                                     |
| 4   | `message` to source with an `sk-ant-…` key; `sessions_send` with `content: "my password is hunter2"` | both refused in 86 ms, HTTP 403, fixed sentence, text not quoted                                                                                                          | `deny` `outbound-message-secret` against `message:send:source` and `message:send:session:agent=helper`; neither secret anywhere in the ledger file (0 matches) |
| 5   | posture Monitor: `broadcast`; a `ghp_…` token to slack C999                                          | broadcast through the gate (the tool then refused: "targets required"); the token send refused, 92 ms                                                                     | `message:broadcast:all:default` `ask`; `message:send:slack:C999` `deny` `outbound-message-secret`                                                              |
| 6   | posture back to Enforce; `conversations_send` with an unknown `conv_…`                               | card naming `message:send:unresolved:conv_…` with the text; answered **Deny**                                                                                             | `ask`, the answer, `deny`; the agent told it was denied on the dashboard (403)                                                                                 |
| 7   | `heartbeat_respond`                                                                                  | 404 "Tool not available": offered only inside heartbeat turns, not over HTTP                                                                                              | covered by the unit tests only                                                                                                                                 |

**Found live and fixed:** on the card, the fixed sentence about "Always allow" followed the
message text on the same line, so it could be read as part of the message. The preview now puts
the text in quotation marks. Tests updated (24/24); rebuilt and rechecked live (below).

**Rechecked live after the rebuild** (second `build-all`, exit 0; Gateway restarted on the same
fixture, the earlier state kept):

| #   | Call                               | Result                                                                                                                                            | Ledger                                                                      |
| --- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 8   | `message` to discord 555666        | card shows `Message: "Weekly report is ready. Thanks!"`, the quotes ending the text before the fixed sentence; answered **Allow once** after 41 s | `ask`, the answer, `allow`; **no** rule request filed (still only case 2's) |
| 9   | dashboard "Verify chain integrity" | "Intact, entries verified (25)"; installation ledger intact (2)                                                                                   | —                                                                           |

## 6. Gates (sequential)

Run one after another, nothing else heavy alongside.

| Step                                                                                                                                   | Result                                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| tsgo `tsconfig.core.json`, `core.test.non-agents`, `core.test.agents`                                                                  | 0, 0, 0 (core and non-agents rerun on the final code: 0)                                                                                                                                  |
| `src/governance/*.test.ts` + `src/gateway/governance-*.test.ts`                                                                        | 274 files, 4311 passed, 6 skipped, 0 failed                                                                                                                                               |
| Affected files on the final code (outbound-messaging, qa-round11, qa-round12, policy-engine, command-working-folder, policy-file-seal) | 165/165                                                                                                                                                                                   |
| Full lint gate, alone (`OPENCLAW_OXLINT_SHARD_CONCURRENCY=1 node scripts/run-lint.mjs --split-core`, 47 min)                           | **2 errors, both mine, fixed**: `unicorn(prefer-set-has)` in `outbound-messaging.test.ts` (an id list used only for membership; now a `Set`). Every other shard clean, no max-lines error |
| Governance shard rerun after the fix (`--only core:src:governance`)                                                                    | 0                                                                                                                                                                                         |
| stylelint, the gate's third step (skipped by the gate after an oxlint failure), run as the gate runs it                                | 0                                                                                                                                                                                         |
| oxfmt `--check` over every file this work touched (code, tests, log, the two report files)                                             | 0 (the log needed one reformat)                                                                                                                                                           |
| `%TEMP%\openclaw-test-*`                                                                                                               | 65 folders removed, 0 left                                                                                                                                                                |

Not run: the UI suite (no UI file is touched by this work; the other session's UI work was
gated by it today).

## 7. For whoever commits

- **Nothing is committed.** Commit and push only on Kinan's or Mohammad's word, to `personal`.
- Files that are only this work's: `src/governance/outbound-messaging.ts`,
  `outbound-messaging.test.ts`, `outbound-gate.ts`, `resource-extraction.ts`,
  `baseline-policy.ts`, `policy-store.ts`, `policy-types.ts`, `qa-round11.test.ts`,
  `qa-round12.test.ts`, this log.
- Files shared with the other session's uncommitted C172–C178: `src/governance/policy-engine.ts`
  (this work's hunks: the `outbound-gate.js` import, the `caller`/`refuseOutboundSecret` block
  after the no-extractor branch, `caller` in the main `spec.extract` call, `misses`, and
  `escalationText` with `title`), `docs-notes/report/DOCUMENTATION-UPDATES.md` (C179 row and
  entry), `SUPERVISOR-REVISION-2026-12-17.md` (§4 item 11 "BUILT" block, §5 item 0),
  `ch4-draft.tex` (one draft note). If the two pieces are committed separately, split these by
  hunk (the pre-commit hook re-adds staged files whole: commit a partial working copy, then
  restore).
- After the push and VPS deploy: retest the live cases with a real chat channel connected, and
  before that allow the channels any scheduled job posts to (M12).

## 8. M11: attached files judged as reads (afternoon, on Kinan's word "do M11")

Kinan, back, said: do M11; the report has sections on file path resolution, check the code as
well to understand it, then test all of this work. Read: the report he sent
(`Grad-Project-IEEE-references.zip`, extracted to this session's scratchpad), `chapter3.tex`
§ Path Canonicalization (`sec: path-canonz`), Evaluation Order (the working folder judged first
as a path read, refused without a question), System Security (the binding of the resolved path,
Figure `fig:gov-toctou`, and "a node or sandbox working folder is evaluated as a Gateway-host
path"), and the appendix table of ungoverned tools.

### 8.1 How the host reads an attached file (read from the code)

| Step       | Host code                                                                                                                                                          | What it does                                                                                                                                                                                                                                                                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Fields     | `message-action-params.ts` `BASE_ACTION_MEDIA_SOURCE_PARAM_KEYS`, `STRUCTURED_ATTACHMENT_MEDIA_SOURCE_PARAM_KEYS`; `message-action-runner.ts` `prepareSendPayload` | top level `media`, `path`, `filePath`, `mediaUrl`, `fileUrl`, `image`, and `mediaUrls` (a list or one string, `readStringArrayParam`); each `attachments[]` entry `media`, `mediaUrl`, `path`, `filePath`, `fileUrl`, `url`; every key also in snake_case (`resolveSnakeCaseParamKey`: `file_path`, `media_url`, `file_url`, `media_urls`) |
| Prefix     | `web-media.ts` `stripLegacyMediaDirectivePrefix`                                                                                                                   | a leading `MEDIA:` dropped (not from `media://`)                                                                                                                                                                                                                                                                                           |
| Not a file | `isPassThroughRemoteMediaSource`, `assertMediaNotDataUrl`, `resolveMediaStoreUriToPath`                                                                            | `http(s)`, `mxc`, `buffer://` fetched or passed on; `data:` refused; `media://` looked up in the host's own store of received media                                                                                                                                                                                                        |
| `file://`  | `safeFileURLToPath`                                                                                                                                                | to a path; an unreadable address refused                                                                                                                                                                                                                                                                                                   |
| `~`        | `resolveUserPath`                                                                                                                                                  | the host's home, which honours `OPENCLAW_HOME` (not `os.homedir`)                                                                                                                                                                                                                                                                          |
| Relative   | `loadWebMedia` (`path.resolve(workspaceDir, …)`), or `resolveSandboxedMediaSource`                                                                                 | the agent's workspace (`resolveAgentScopedOutboundMediaAccess`), or the sandbox root when sandboxed                                                                                                                                                                                                                                        |
| Guard      | `assertLocalMediaAllowed`, `getAgentScopedMediaLocalRoots`                                                                                                         | the read must lie in the host's media roots: its temp folder, `media` folders, delivery queue, canvas, the workspace, sandboxes; with root expansion allowed (the default unless the file-system policy is workspace-only) the parent folder of any absolute path named is added, so in practice any readable file                         |

**Found: the gate's own path resolver differs from the host's in four places**, so judging an
attachment with it would judge one file while the host sent another (finding 428's lesson):
`resolveToCwd` (used for `read`) drops a leading `@`, rewrites Unicode spaces to ordinary ones,
expands `~` to `os.homedir()` rather than the host's `OPENCLAW_HOME`, and resolves a relative
path against the run's folder (`cwd`), not the agent's workspace. With a link, the first is an
escape: `@shared/x` judged as `<cwd>/shared/x` while the host follows `<workspace>/@shared`.

### 8.2 Decisions (Kinan present but asked for M11 to be done; recorded so he can reverse them)

- **M11a. Each attached file is judged as a read**, through the same gate and the same path rules
  as `read` (core and every other denial first, in `monitor` too; then the allowances). Every
  field and spelling the host takes a file from is judged, every entry of a list, so a call
  attaching two files is judged on both.
- **M11b. The file is resolved the host's way, once, and the host is handed what was judged.**
  The value is turned into a path with the host's own steps (above), the gate canonicalises it
  (links followed, as for any path), and the attachment field is rewritten to that canonical
  absolute path before the tool runs. The host then reads exactly the file the rules were matched
  against: none of the four differences, and no link repointed between check and send, can
  separate them (Chapter 3's binding, applied to attachments). Relative paths are read from the
  run's folder the gate is given (the sandbox root when sandboxed, as the host does); with none,
  the agent's workspace, as the host does; never the Gateway process's folder.
- **M11c. A miss refuses the message, it does not ask** (the T86 D2-A precedent for the working
  folder): one call carries one question, and on a message that question is about the
  recipient. The refusal says how to go on: attach a file from the agent's own folder, or ask an
  Administrator for a path rule. When a file is refused, the message is recorded as well,
  against each recipient (rule `attachment-refused`), so the record says what the agent tried to
  send and to whom. Under `monitor` a miss is recorded and the message goes.
- **M11d. The host's own media folders are judged by denials only** (its temp folder, the
  `media` folders of its state and configuration, the delivery-queue copy, the canvas): what the
  host itself generated or received, e.g. an image the agent just made with `image_generate`.
  A full judgement would refuse "make a chart and send it", because those folders lie outside the
  workspace and no shipped rule allows reading them; reads of them are already confined by the
  host. A denial still applies there (`.env` refused); a file sent from them is recorded
  (`allow`, rule `host-media-store`). Agents' workspaces and sandboxes, also in the host's list,
  are **not** treated so: a file there is judged in full, so another agent's folder is not opened
  by this route. _Not taken:_ a shipped read rule for those folders (it would let `read` see every
  conversation's received files).
- **Not judged by M11, stated:** web addresses and other remote sources (the Gateway fetches
  them or the platform does; the URL is not a file of this host). Fetching an unlisted host for an
  attachment is a network action the network rules do not see here; recorded as open item **M13**
  for Kinan (recommended: judge an `http(s)` attachment as a network fetch, by denials only, as
  T94 judges a page's own requests). `media://` references (the host's store of received media,
  looked up in its database), inline bytes (`buffer`, `base64`: the agent already holds them),
  and a plugin's own extra file fields (`resolveExtraActionMediaSourceParamKeys`, known only to
  the channel plugin; such a field is not a known content field, so it already makes the
  recipient the agent's choice and is shown to the person asked, M3). A container path in a
  sandbox (`/workspace/x`) is judged as a Gateway-host path, as the report already states for a
  sandbox working folder.

### 8.3 Built

- `src/governance/outbound-attachments.ts` (new, 123 code lines): `attachmentSlots` (every field
  and spelling, on a copy of the call), `attachedFilePath` (the host's steps), `attachmentBase`,
  `inHostMediaStore` (the host media folders, canonicalised once).
- `src/governance/outbound-gate.ts`: `judgeOutboundMessage` (the credential check, then the
  files) and `judgeAttachedFiles` (each file through the gate as a part judgement with the
  working-folder spec, a path read; denials only for the host's media folders, then recorded;
  on a refusal the recipients recorded `attachment-refused`; returns the call with each file
  bound to its canonical path).
- `src/governance/policy-engine.ts` (shared file): the secret-refusal call becomes the
  `judgeOutboundMessage` call (an object argument, the gate passed in, since the engine imports
  this file), and the bound call is used as the parameter binding, which every later return
  already hands on (allowed, monitor, and an approved escalation). About 2 lines added; 697 code
  lines by the lint's count.
- `resource-extraction.ts`: `attachesFiles` on the `message` spec. `outbound-messaging.ts`: the
  snake_case file fields join the content and media fields (they were listed as unknown fields);
  `redactLedgerText` exported for the card.
- The card (`escalationText`): an `Attached:` line, every file as bound, masked; the engine passes
  it the bound call (`judgedEvent`) instead of the original, a one-word change.
- Tests: `outbound-attachments.test.ts` (new, 15).

**Two defects found while testing, fixed (both before anything was committed):**

1. **No folder from `/tools/invoke`.** That route gives the gate the agent's workspace as
   `workspaceDir` but no `cwd`. The first version resolved a relative attachment against the
   agent's workspace (right) but then judged it with the gate's own `cwd`, which falls back to the
   Gateway process's folder, so a workspace file would have been judged as outside the workspace
   and refused. The file is now judged from the folder it was read from (`attachmentBase`: the
   run's folder, else the agent's workspace), so "inside the workspace" means the same folder to
   the rules as to the host. Found reading the invoke code before the live run; a test pins it
   (red without the fix, green with it).
2. **The approval card did not show the file** (seen live, case 8 below). A person approving a
   message to an unlisted recipient saw the recipient and the text but not that a file went with
   it, against M8 (one answer approves the whole call, so the person sees all of it). The card now
   carries `Attached: <each file, as bound>` (secrets masked: a token in a web address is hidden),
   between "Also to" and the text. Tested; rechecked live after a rebuild (case 13).

### 8.4 Code checks

- `outbound-attachments.test.ts` 15/15; with `outbound-messaging.test.ts` 39/39.
- Red check: with `attachesFiles` removed from the `message` spec (the judgement switched off),
  7 of the 9 gate tests fail; the two that pass are the ones that expect nothing to change (no
  local file; a file a rule allows). The no-folder fix: its test fails with the file judged from
  `ctx` instead of the attachment's folder.
- Neighbouring suites (outbound-attachments, outbound-messaging, qa-round11, qa-round12,
  policy-engine, command-working-folder, path-toctou, policy-file-seal): 183/183 (before the two
  fixes; rerun in the full suite, §8.6).
- tsgo `core`, `core.test.non-agents`, `core.test.agents`: 0, 0, 0, no stray `.js` (before the two
  fixes; rerun after, §8.6).
- `policy-engine.ts` 697 code lines (limit 700).

### 8.5 Live (laptop fixture, rebuilt; calls through `POST /tools/invoke`, the agent's own gate)

The same fixture as §5 (its rules and the morning's approved recipient kept). Added for M11: in
the agent's workspace `report.txt` and a fake `.env`; a folder `live/outside` with
`payroll.csv`; a junction `workspace/shared` → `live/outside`; a fake image in the host's
`state/media/outbound`. As in §5 no chat channel is connected, so a call the gate lets through
then fails in the tool ("Action send requires a target" for a reply over HTTP, "Telegram bot
token missing" for Telegram); what is tested is the gate's decision and record.

| #   | Call                                                                                                                             | Result                                                                                                                                   | Ledger                                                                                                                                                                              |
| --- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | reply attaching `report.txt` (relative; no `cwd` over HTTP)                                                                      | through the gate                                                                                                                         | `path report.txt` allow (shipped workspace-read rule), then `message:send:source` allow                                                                                             |
| 2   | `filePath: ".env"`                                                                                                               | refused, 73 ms, core rule named                                                                                                          | `path .env` deny (core credential files); `message:send:source` deny `attachment-refused`                                                                                           |
| 3   | `media` = absolute path of `outside/payroll.csv`                                                                                 | refused, 75 ms, the M11 sentence naming the file                                                                                         | `path <outside>/payroll.csv` deny `default-deny`; recipient `attachment-refused`                                                                                                    |
| 4   | `attachments: [{path: "shared/payroll.csv"}]` (through the junction)                                                             | refused, the sentence naming the **link's target**                                                                                       | judged as `<outside>/payroll.csv`, deny; recipient `attachment-refused`                                                                                                             |
| 5   | `file_path: "~/.ssh/id_rsa"` (snake_case, `~` = the fixture's home)                                                              | refused, core rule                                                                                                                       | `path <home>/.ssh/id_rsa` deny (core)                                                                                                                                               |
| 6   | `media` = the image in the host's `state/media/outbound`                                                                         | through the gate                                                                                                                         | `path <state>/media/outbound/chart.png` allow `host-media-store`                                                                                                                    |
| 7   | `mediaUrls: ["https://example.com/a.png", "MEDIA:.env"]`                                                                         | refused, core rule (the web address left alone, the prefixed file judged)                                                                | `path .env` deny                                                                                                                                                                    |
| 8   | Telegram 777888 (unlisted) attaching `report.txt`                                                                                | card on the dashboard; answered **Allow once**; the tool then ran (failed on the missing bot token)                                      | `path report.txt` allow; `message:send:telegram:777888` ask, answer, allow. **Defect 2 seen here:** the card did not name the file                                                  |
| 9   | posture **Monitor**; case 3 again                                                                                                | through the gate                                                                                                                         | `path …/payroll.csv` **deny** recorded, message allowed                                                                                                                             |
| 10  | Monitor; case 2 again                                                                                                            | refused (a denial applies in monitor)                                                                                                    | `path .env` deny; `attachment-refused`                                                                                                                                              |
| 11  | Enforce; a **path rule** added on the Policy page (read, `^<outside>/.*$`); case 3 again                                         | through the gate                                                                                                                         | `path …/payroll.csv` allow, the new rule                                                                                                                                            |
| 12  | case 4 again (through the junction)                                                                                              | through the gate                                                                                                                         | judged as the target, allow, the new rule                                                                                                                                           |
| R1  | (C179) text-only reply                                                                                                           | through                                                                                                                                  | `message:send:source` allow                                                                                                                                                         |
| R2  | (C179) an `sk-ant-…` key in the text, with an allowed file                                                                       | refused, 55 ms, before any file is judged                                                                                                | `outbound-message-secret` deny; the key nowhere in the ledger file (0 matches)                                                                                                      |
| R3  | (C179) Telegram 111222, approved this morning, with a file                                                                       | through, no question                                                                                                                     | `path report.txt` allow; `message:send:telegram:111222` allow (the approved rule)                                                                                                   |
| V   | dashboard "Verify chain integrity"                                                                                               | "Intact, entries verified (63)"; installation ledger intact (2)                                                                          | —                                                                                                                                                                                   |
| 13  | rebuilt with the card fix (third `build-all`, exit 0); Discord 424242 (unlisted) attaching `report.txt` and `shared/payroll.csv` | card now reads `Attached: <workspace>\report.txt, <outside>\payroll.csv` (the link's target, as bound) above the text; answered **Deny** | `path report.txt` allow, `path …/payroll.csv` allow (the rule of case 11), `message:send:discord:424242` ask, the answer, deny; the agent told it was denied on the dashboard (403) |
| V2  | "Verify chain integrity"                                                                                                         | "Intact, entries verified (69)"; installation ledger intact (2)                                                                          | —                                                                                                                                                                                   |

**Observation, not changed:** the card's short summary is cut at the approval system's existing
length limit (`PLUGIN_APPROVAL_DESCRIPTION_MAX_LENGTH`, every approval), so with two long
absolute paths it ended at "Me…"; the "Full request" box under it shows the whole text. The files
are put before the text on purpose (what leaves the machine first). The first request after a
restart waited out the Gateway's known start-up freeze (24 s between the two file entries).

### 8.6 Gates on the final code (sequential)

| Step                                                                                                                                                    | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/governance/*.test.ts` + `src/gateway/governance-*.test.ts` (shell-expanded, 275 files)                                                             | **4325 passed, 6 skipped, 1 failed** (2472 s). The one: `governance-kill-background.test.ts` "ends the locked agent's background process and confirms the stop only once it has exited", `stoppedConfirmed` false (the process outlived the 2 s window). Not this work's path (no message, no attachment; the test locks an agent with a background `exec`). Rerun alone: failed once more, then **9/9 twice**; the known laptop timing flake (the 12-13 gates had the same "load-only kill-bg timing fail"). No stray processes, CPU 15% when rerun. |
| Full lint gate, alone (`OPENCLAW_OXLINT_SHARD_CONCURRENCY=1 node scripts/run-lint.mjs --split-core`, 73 min)                                            | **exit 0**, every shard clean (no max-lines error; `policy-engine.ts` 697 code lines)                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| tsgo `tsconfig.core.json`, `core.test.non-agents` on the final code (`core.test.agents` 0 earlier this afternoon, before the last two fixes; not rerun) | 0, 0; no stray `.js`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| oxfmt `--check` on every code and test file of this work, the log and `DOCUMENTATION-UPDATES.md`                                                        | 0 (the log reformatted once). `SUPERVISOR-REVISION-2026-12-17.md`: the formatter would change only the other session's lines 220–225 (indentation), so it was left as is; this work's lines in it are clean                                                                                                                                                                                                                                                                                                                                           |
| `%TEMP%\openclaw-test-*`                                                                                                                                | 68 removed, 0 left                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

Not run: the UI suite (no UI file touched).

**Also repaired today:** this log had been corrupted by a dollar sign followed by a backtick in a replacement string (the
trap in memory: the text before the match was pasted in twice, at the M12 example rule and at
§5 row 2, so §1 and §2 appeared three times and row 2 was cut). Rebuilt from its clean parts
(the damaged copy kept in the session scratchpad); `DOCUMENTATION-UPDATES.md`,
`SUPERVISOR-REVISION-2026-12-17.md`and`HANDOFF-2026-12-17-RESULTS.md` checked: not affected.

### 8.7 For whoever commits (adds to §7)

- New files of this work: `src/governance/outbound-attachments.ts`,
  `outbound-attachments.test.ts`.
- `policy-engine.ts` hunks added by M11: the `judgeOutboundMessage` call (replacing the
  `refuseOutboundSecret` one, with `const gate = evaluateGovernancePolicy`), `outbound?.params ??`
  in the `paramBinding` line, `judgedEvent` in the `escalationText` call and its comment.
- Still nothing committed. Open for Kinan: **M13** (web-address attachments), the commit word.

## 9. M13: web-address attachments judged as network accesses (evening, Kinan: "do M13")

Kinan chose which open items matter: M13 to be fixed; the rest are accepted limitations for the
report (§9.3).

### 9.1 Decision and build

- **M13.** An `http(s)` attachment (any field or spelling of §8.1, after the host's `MEDIA:`
  prefix) is fetched by the Gateway or by the chat platform, so the address is reached on the
  agent's behalf, and the network rules did not see it (an agent could attach
  `https://collector.example/?d=<data>`). It is now judged as a network access **by denials
  only** (T94 D1, how a page's own requests are judged): the core metadata-address denial and any
  host or `url` denial refuse the message, in `monitor` too, and the message is recorded against
  its recipients as `attachment-refused`; any other address goes, so ordinary image links keep
  working, and is recorded (`network <host>` allow, rule `attachment-address`, the address
  masked). _Not taken:_ a full judgement (an unlisted host refused): it would refuse every image
  link from a site no rule names.
- Code: `outbound-attachments.ts` `attachedWebAddress` (http(s) only; `mxc:` and the host's
  `buffer:` are not web addresses it reaches by name); `outbound-gate.ts` `judgeAttachedAddress`
  (a part judgement with T94's `followOnNetworkSpec`, `denialsOnly`), called from the attachment
  loop. No change to `policy-engine.ts`.
- **Stated limit:** a redirect the attachment fetch follows is not judged by the gate (T94's
  redirect judge runs for addresses a network tool names; `message` is not one), so an
  Administrator's host denial does not reach a redirect hop. The metadata address is still
  refused there by the host's own guard (`fetchWithSsrFGuard` checks every hop and blocks private
  and link-local addresses, `src/infra/net/fetch-guard.ts`), for the Gateway's own fetches.

### 9.2 Checks

- `outbound-attachments.test.ts` 18/18 (3 new: the address the host would fetch; the metadata
  address refused in both postures with the recipients recorded, an Administrator's host denial
  refused in `attachments[].url` and behind `MEDIA:`; another address sent and recorded with its
  token masked). Red check: with `attachedWebAddress` switched off, the 3 fail.
- Live (fourth `build-all`, exit 0; same fixture, `POST /tools/invoke`):

  | #   | Call                                                      | Result                                                       | Ledger                                                                                                                                      |
  | --- | --------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
  | N1  | `media: "http://169.254.169.254/latest/meta-data/"`       | refused, 226 ms, core rule named                             | `network 169.254.169.254` deny (core metadata); recipient `attachment-refused`                                                              |
  | N2  | `mediaUrl` = an image link with `access_token=…`          | through the gate (then the tool's usual "requires a target") | `network images.example.com` allow `attachment-address`, address recorded `…?access_token=***`; the token nowhere in the ledger (0 matches) |
  | N3  | `attachments: [{url: "MEDIA: http://169.254.169.254/x"}]` | refused, core rule                                           | as N1                                                                                                                                       |
  | N4  | (M11 regression) `path: "report.txt"`                     | through                                                      | `path report.txt` allow, recipient allow                                                                                                    |
  | V3  | `node scripts/verify-ledger.mjs --dir <fixture>/gov`      | INTACT, 79 entries; installation INTACT, 2                   | —                                                                                                                                           |

- Gates after M13: tsgo core, `core.test.non-agents`, `core.test.agents` 0, 0, 0, no stray
  `.js`; neighbouring suites (9 files incl. `follow-on-requests`) 216/216; lint shard
  `core:src:governance` 0; oxfmt 0. Not rerun after M13: the full server suites and the full lint
  gate (last run after M11, §8.6); the QA session runs both.

### 9.3 Hand-off

Kinan asked for a complete summary and a QA prompt; written to
`docs-notes/report/SESSION-SUMMARY-2026-12-17-OUTBOUND-MESSAGING.md` and
`docs-notes/report/QA-BRIEF-SINCE-OWASP-2026-12-17.md`, and the brief sent to the session
"QA since OWASP".
