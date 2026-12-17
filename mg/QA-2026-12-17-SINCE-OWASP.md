# QA of all coding work since and including the OWASP controls (2026-12-17)

Claude session "QA since OWASP". Brief: `docs-notes/report/QA-BRIEF-SINCE-OWASP-2026-12-17.md`
(from the session "Session chaining on completion", on Kinan's word). Findings are numbered after
the last QA finding (461, 2026-11-28); the lettered test findings (Z–AJ) are the T47/OWASP
series and are not reused.

## 0. Scope and starting state

- Committed: `4c7fd454a5f` (OWASP SCP controls), `3dbeba7e6cb` (Z–AG, Ask OpenClaw off),
  `636b3adb235` (temporary passwords, AE/AF/AH), `5285559633d` (open chat moves off a removed
  agent), `dbe2afc5d43` + `e0d52e43b09` (organisation deletion), and the docs commits between.
- Uncommitted: C172–C178 (session "Handoff report 2026-12-17") and C179 with M11/M13
  (session "Session chaining on completion"). Not reverted, stashed or committed here.
- `dist/` was built 21:06 today after the last source change (no file in `src`, `ui/src` or
  `scripts` is newer), so it is the M13 build; a rebuild is needed only after a fix here.

## 1. Code review: outbound messaging (C179, M11, M13)

### Finding 462: a `threadId` chose another destination, judged as the reply (fixed)

- **What:** `extractMessageRecipients` counted `threadId` as content, so
  `message {action: "send", threadId: "<id>", text}` was judged as `message:send:source`, which the
  shipped baseline rule allows, in every posture.
- **Why it is a bypass:** a thread id chooses where the message goes. Discord's outbound adapter
  sends to `channel:<threadId>` whatever the target says (`resolveDiscordOutboundTarget`,
  `extensions/discord/src/outbound-adapter.ts`; its own test "routes text sends to thread target
  when threadId is provided"), and a Discord thread id is a channel id, so any channel the bot
  can post in was reachable as "the reply". Upstream's own source-reply check in
  `message-tool.ts` refuses "another thread" for the same reason. The previous test asserted the
  defect (`threadId: "9"` → source).
- **Fix (smallest):** `threadId` left the content list; it is listed as a recipient field
  (`message:<action>:<channel>:threadId=<id>`, judged) unless it names the turn's own thread: the
  session key's `:thread:` suffix, or its peer (a Discord thread is a channel of its own).
  `outbound-messaging.ts` `namesOwnThread`.
- **Tests:** `outbound-messaging.test.ts` "judges a thread other than the turn's own…" (another
  thread judged; with an own-peer target, both resources; the own thread in three spellings is
  the source; a neighbouring thread is judged) and "asks before a send into another thread…"
  (gate verdict `ask`). Both failed before the fix (2 failed / 24 passed); 26/26 after.
- **Nothing else changes:** every other recipient test in the file unchanged and passing.
- **Live:** verified (§4 L1–L2 for 462, L7–L8 for 464; §4.1 L21 for 463, L22–L23 for 465).

### Reviewed, no defect

- **`download-file`** (could M11 judge a save path as a read?): its one handler (Slack) takes a
  file id, a channel and a thread, no local path. Nothing to judge.
- **snake_case spellings** (`conversation_ref`, `session_key`, `agent_id`, which the host's
  `readStringParam` also reads): the schemas of `conversations_send/turn` and `sessions_send`
  are `additionalProperties: false`, so such a call fails argument validation before it runs
  (and is now recorded, C175). On `message` every spelling the gate does not know is listed as
  a recipient field and judged (M3), so it fails closed.
- **Gate flow:** the credential refusal and the file judgement run before the working-folder
  and rule checks, only for a whole call (`!part`); the bound attachment paths are what the
  gate both matches and returns (`paramBinding`), on the allow, monitor and approval paths.

## 2. Code review: C172–C178

- **C173 (seal counter):** a missing, unreadable or forged counter file counts as 0 (no alert,
  replaced on the next write); writes are queued per file and write the maximum, so the counter
  never goes down; first load after the upgrade records it. Matches its record and stated limit.
- **C176/C177:** the full-mask flag is a synchronous counter around a synchronous redactor;
  both verifiers share one membership check (`audit-ledger-checkpoint.ts` and the script's copy).
- **C175:** the recorder wraps `afterToolOutcome` and records only `!executionStarted`, keeping
  any earlier hook's result.
- **C172:** the wait notice is emitted only for the gate's own plugin id and always ended in a
  `finally`.

### Finding 463: the shipped listing rule still vouched for `ls -RL` (fixed)

- **What:** C174 resolves the one folder a shipped-rule listing names, links followed. With `-R`
  and `-L` together, GNU `ls` recurses and follows every link below that folder (and below the run
  folder when none is named), so `ls -RL` in a project holding a link to `/etc` listed `/etc`
  through the shipped rule. C174's claim ("no longer lists outside the project through a link")
  did not hold for that flag pair.
- **Fix (smallest):** `project-listing.ts` captures the flags; `-R` with `-L` is not vouched for
  by the shipped rule (treated as any unlisted command: asked, refused under `ask: off`).
  Administrators' own listing rules unchanged.
- **Tests:** `command-working-folder.test.ts` "does not vouch for a recursive listing that follows
  links": four `-R`+`-L` forms asked, and (nothing else changes) `ls -R`, `ls -R src`, `ls -L src`,
  `ls -laR src` still allowed. Failed before the fix (`ls -RL` → allow); 23/23 after.

## 3. Code review: the committed OWASP work and the fixes since

- **Sign-in (`governance-dashboard-auth.ts`):** a wrong second-factor code counts toward the
  lockout as a wrong password does; a code is asked for only after the password is right; a used
  code is refused (`lastUsedStep`), codes compared in constant time; a session cookie the
  browser already carried is revoked at sign-in (SM-9); other sessions end (SM-11).
- **Request guard:** refuses a change whose `Origin` or `Sec-Fetch-Site` says another site, an
  opaque origin, and a body not declared JSON; reads headers only, before authentication.

### Finding 464: three Chat-page requests ran a turn past the Chat gate's turn checks (fixed)

- **What:** the Chat gate judges a request by its method; `startsTurn` knew `chat.send`,
  `sessions.send`, `agent` and `sessions.create` with a message. Three more requests run their
  message through the same `chat.send` handler: `sessions.steer` (the Chat page's own
  `/redirect <message>` slash command, `chat-command-executor.ts`), `session.suggestions.resolve`
  with `send` or `queue` (`sessions-suggestions.ts`; the Chat connection is the session's owner),
  and `talk.client.toolCall` (a voice consult, `talk-agent-consult.ts`). For them the gate skipped
  everything it does only for a turn: the locked-agent refusal (the kill switch's "a locked agent
  does not answer", T47 6k), the account's 2/6 answer limit, the note that names the account in
  the turn's ledger entries, the file-type check (AG, FM-3), the session's activity time (SM-7),
  and the "no conversation named" refusal. The same class as T47 6l.4 (`sessions.create` running
  its first message past the gate), fixed then the same way.
- **Fix (smallest):** `governance-chat-gate.ts` `startsTurn`: `sessions.steer` and
  `talk.client.toolCall` join the turn methods; `session.suggestions.resolve` is a turn when its
  resolution is `send` or `queue`.
- **Tests:** `governance-chat-gate.test.ts` "refuses the other requests that run a turn…" (a
  locked agent: all four refused with the governance page's sentence; dismissing a suggestion is
  not refused) and "notes a redirect under the account…". Both failed before the fix (6 failed /
  177 passed across the three projects); 183/183 after.
- **Not changed (recorded):** `skills.proposals.requestRevision` also calls the `chat.send`
  handler, but `skills.*` is not an agent method the Chat gate governs at all (operator
  configuration, like Ask OpenClaw's setup steps); left as it is.
- **Live:** verified (§4 L1–L2 for 462, L7–L8 for 464; §4.1 L21 for 463, L22–L23 for 465).

### Kinan's rule for this run (2026-12-17): nothing that passed in Mohammad's runs may break

Checked for 462–464 against `T47-RESULTS-SECTION6.md`, `T89-RESULTS.md`, `OWASP-RESULTS.md`:
no row sends with a `threadId` (messaging is not deployed yet), runs `ls -R`/`-L`, uses `/redirect`,
suggestions or a voice consult. 6l.5 (PASS: "say hello" sent into a running answer, shown as
"Steering") uses `chat.send` with `queueMode: "steer"` (`chat-command-executor.ts`), already a
turn, and a message into a conversation that is answering takes no new slot
(`chatCapacityRefusal`), so 464 leaves it as it was; only the typed `/redirect` uses
`sessions.steer`. 6k.11's second message is `chat.send` too.

### Finding 465: prompt entries and intents kept ten characters of a secret (C176 incomplete; fixed)

- **Seen live** (Chat page, fixture `qa1217`): the message `CALL exec {"command":"echo ghp_…"}`
  produced `exec | echo *** | ask` (C176 working on the tool entry) but the turn's own entry read
  `prompt via webchat: CALL exec {"command":"echo ghp_ab…89AB"}`: six leading and four trailing
  characters of the token in the ledger. C176's record says the ledger masks long secrets whole.
- **Cause:** three ledger-bound texts are masked by their callers with the log redactor
  (`redactToolPayloadText`, which keeps a hint) before they reach `appendLedgerEntry`; the
  ledger's whole-secret pass then sees `ghp_ab…89AB`, which no longer looks like a token. The
  three: prompts recorded from outside Talk (`host-prompt-audit.ts` via
  `sanitizePromptForAudit`: the Chat page, channels, CLI; also a failed run's error text in
  `chat-turn-results.ts`), Talk's own prompt entry (`agent-conversation.ts`), and the model's
  narration recorded as `intent` (`agent-intent.ts`).
- **Fix (smallest, ledger copies only):** `sanitizePromptForAudit` masks whole
  (`redactToolPayloadTextFully`); Talk's prompt entry uses it; the intent is captured masked
  whole (it is read only by the gate, for the ledger). Talk's conversation shown to the person
  keeps the hint as before, and nothing else displayed changes.
- **Tests:** `host-prompt-audit.test.ts`, `agent-intent.test.ts`, `agent-conversation.test.ts`
  ("keeps no part of a long secret…"; the last also pins the displayed conversation unchanged).
  All three failed before the fix (3 failed / 93 passed); 122/122 after with
  `chat-turn-results` and `host-prompt-callsites`.
- **Sweep:** other ledger texts pre-masked with the hinting redactor: an attachment's declared
  file name (`attachment-store.ts`), which is also displayed; left as it is (a secret in a file
  name), recorded as a residual. Every other ledger field is masked only at the ledger boundary.
- **Mohammad's rows:** the results files hold no prompt entry with a masked hint; the
  rows that check masking (6g.23, 6k secret masking) check that a secret is absent, which holds
  more strongly.
- **Live:** verified (§4 L1–L2 for 462, L7–L8 for 464; §4.1 L21 for 463, L22–L23 for 465).

## 4. Live testing (laptop fixture, 2026-12-17 evening)

Fixture: launch entries `qa-mock-model-1217` (a stand-in OpenAI-compatible model on 44190,
`scratchpad/qa/mock-model.mjs`: "CALL <tool> <json>" makes one tool call, anything else a text
reply) and `governance-gateway-qa1217` (port 18931, fresh state/governance/home folders under
this session's scratchpad `qa/`, `--allow-unconfigured`, its own token). Build: `build-all` with
462–464 (exit 0, 12 min 38 s). Accounts `rootqa` (Root), `ada` (Administrator), `lina` (User);
test credentials in `qa/accounts.json` only. Calls through `POST /tools/invoke`, the dashboard
API (`qa/gov.mjs`) and the Chat page and governance page in the built-in browser.

| #   | What                                 | Result                                                                                                                                                                                                                                                                                                                              |
| --- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | 462: reply; own thread (Discord key) | both `message:send:source`, baseline rule, allow (the tool then fails: no Discord channel on the laptop, as expected)                                                                                                                                                                                                               |
| L2  | 462: another thread `555000111`      | escalated: card "Governance: message to an unlisted recipient", recipient `threadId=555000111`, text shown; denied on the dashboard → 403; ask, answer, deny recorded                                                                                                                                                               |
| L3  | C179/M11/M13 regressions             | credential refused (`outbound-message-secret`); `path: ../../.env` refused by the core credential rule, recipient `attachment-refused`; metadata address refused (core)                                                                                                                                                             |
| L4  | AM password length                   | `short` refused 400 "at least 8 characters", recorded                                                                                                                                                                                                                                                                               |
| L5  | AM-23/24 temporary password          | new Administrator and User: `mustChangePassword`, expiry +24 h; with it every request 403 `password_change_required`; after the change 200; recorded                                                                                                                                                                                |
| L6  | C172 Chat-page approval notice       | `npm view left-pad version` (unlisted): the page shows "Waiting for approval on the governance dashboard. An administrator or a user the agent is assigned to answers it there. If nobody answers within about 5 minutes, it is refused."; denied → the tool row "failed", the reply goes on                                        |
| L7  | 464 `/redirect` to a locked agent    | "Failed to redirect: … Agent "main" is locked down. An Administrator can release it under Emergency kill switch; then you can prompt it again."; ledger `prompt refused: agent "main" is locked down` deny                                                                                                                          |
| L8  | 464, nothing else changes            | after release `/redirect say hello again` ran; ledger `prompt via webchat: say hello again` actor `lina`, then `reply delivered`                                                                                                                                                                                                    |
| L9  | C175 unknown tool                    | 10 calls to `no_such_tool` (the stand-in model retried), each `deny` `unknown-tool`; the reply said the tool is unavailable                                                                                                                                                                                                         |
| L10 | C176 masking                         | `exec` resource `echo ***`; **but** the prompt entry kept `ghp_ab…89AB` → finding 465                                                                                                                                                                                                                                               |
| L11 | SM-17 / IV-5 request guard           | Origin `https://evil.example` 403; `Sec-Fetch-Site: cross-site` 403; `Origin: null` 403; `text/plain` 415; same origin 200                                                                                                                                                                                                          |
| L12 | DP-4 source maps                     | `/assets/index-….js.map` 404; the script itself 200                                                                                                                                                                                                                                                                                 |
| L13 | lockout                              | 5 wrong passwords 401; the right password then 429 "Try again in 15 minutes."                                                                                                                                                                                                                                                       |
| L14 | spray (AM-31)                        | 8 invented accounts from one source: answers slowed (596 ms, 1084 ms); ledger `spray-suspected` "5 different accounts (9 failures in 15 minutes)"                                                                                                                                                                                   |
| L15 | AM-34 two-factor                     | enrolment (reauth, setup, enable with a code computed from the secret); password alone `mfa_required`; right code 200; same code again and a wrong code `mfa_failed`. The dashboard's code prompt seen in the browser and passed with a computed code. A phone is not needed to test the protocol; the QR scan itself is Mohammad's |
| L16 | SM-11 / AF                           | a sign-in elsewhere ended the browser's session; the Chat page's "Governance: lina (user)" chip disappeared                                                                                                                                                                                                                         |
| L17 | C178 please-wait window              | "Creating Helper Two… Please wait. This window closes when the agent has been created, or after 20 seconds, whichever comes first."; Escape refused; closed on creation                                                                                                                                                             |
| L18 | AE/AH                                | Root took `main` from `lina` while her Chat page was open on it; her next message was refused and the page moved to `/chat/helper-two`                                                                                                                                                                                              |
| L19 | the 5-minute Chat limit (T47 6l G)   | the unanswered `echo` escalation: "The prompt ran longer than 5 minutes and was stopped."                                                                                                                                                                                                                                           |

## 5. Mutation sweep (one guard weakened at a time, its tests run, the file restored)

Script `scratchpad/qa/mutate.mjs` (29 mutations; each pattern checked to occur exactly once;
the original written back in a `finally`; afterwards every pattern re-checked intact and
`git status` showed only the intended files). Run while no build ran, so no mutated source
reached `dist/`.

| #   | Guard weakened                                    | Result                                                                           |
| --- | ------------------------------------------------- | -------------------------------------------------------------------------------- |
| 0   | C179 credential check off                         | killed (3 failed / 26)                                                           |
| 1   | M11 attachment judgement off                      | killed (10 / 18)                                                                 |
| 2   | C179 any target taken as the source               | killed (3 / 26)                                                                  |
| 3   | 462 every thread taken as the own thread          | killed (2 / 26)                                                                  |
| 4   | M13 web-address judgement off                     | killed (3 / 18)                                                                  |
| 5   | C173 counter file not read back                   | killed (3 / 31)                                                                  |
| 6   | C174 listing through a link vouched for           | killed (2 / 23)                                                                  |
| 7   | 463 `-RL` vouched for                             | killed (1 / 23)                                                                  |
| 8   | SM-17 `Sec-Fetch-Site` ignored                    | killed (3 / 57)                                                                  |
| 9   | SM-17 `Origin` ignored                            | killed (9 / 57)                                                                  |
| 10  | IV-5 content type ignored                         | killed (6 / 57)                                                                  |
| 11  | AM-34 a used code accepted again                  | killed (4 / 32)                                                                  |
| 12  | AM-34 a wrong code not counted toward the lockout | killed (3 / 21)                                                                  |
| 13  | SM-7 idle sessions never end                      | killed (3 / 45)                                                                  |
| 14  | SM-9 a presented cookie kept at sign-in           | **survived** its own file (36/36); see below; killed after the new test (3 / 39) |
| 15  | AM-23 a new account's password not temporary      | killed (6 / 99)                                                                  |
| 16  | AC-22 a disabled account signs in                 | killed (4 / 25)                                                                  |
| 17  | lockout never locks                               | killed (9 / 46)                                                                  |
| 18  | AM-31 no delay for a spraying source              | killed (1 / 5)                                                                   |
| 19  | password length unchecked                         | killed (1 / 21)                                                                  |
| 20  | DP-4 source maps served                           | killed (3 / 408)                                                                 |
| 21  | FM-3 Chat attachment type unchecked               | killed (6 / 216)                                                                 |
| 22  | T47 6k a locked agent answers on the Chat page    | killed (12 / 183)                                                                |
| 23  | 464 `/redirect` not a turn                        | killed (6 / 183)                                                                 |
| 24  | C175 unrun calls not recorded                     | killed (6 / 15)                                                                  |
| 25  | C176 the ledger keeps secret hints                | killed (2 / 6)                                                                   |
| 26  | C177 the server's lagging-checkpoint check off    | killed (1 / 50)                                                                  |
| 27  | C177 the script's lagging-checkpoint check off    | killed (1 / 17)                                                                  |
| 28  | C172 the Chat page told nothing                   | killed (4 / 12)                                                                  |

**Mutation 14 (test gap, not a product defect).** `governance-session-security.test.ts` "ends a
session cookie presented at sign-in" signs in to the same account twice, so SM-11 (one sign-in
per account) ends the first session whatever SM-9 does. The guard was covered elsewhere
(`governance-password-security.test.ts` "still lets a sign-in through, which ends the temporary
session it presented": killed with it, 3 failed / 66). Added a test that signs in to another
account with the first account's cookie presented: passes on the code (39/39), and alone kills
the mutation (3 failed / 39). Test only; nothing in the product changed.

### 4.1 After the rebuild with 465 (`build-all` exit 0) and a restart

| #   | What                                            | Result                                                                                                                                                                                                                                                                                                                                                             |
| --- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| L20 | C173 rollback across a restart                  | policy at write 4 (counter file 4); Gateway stopped; write-3 copy put back; started. First policy read: alert `governance.policy.file-changed` "the policy file was replaced by an earlier copy of itself (write 3 put back after write 4…)", listed by `integrity/alerts`. It fires at the first policy read, not at start-up (every agent call reads the policy) |
| L21 | 463 live (Chat page, Root, `main`)              | workspace `src/out-link` a junction out of the project: `ls -R src` → baseline listing rule, allow (nothing else changes); `ls -RL src` → `default-deny` ask; denied                                                                                                                                                                                               |
| L22 | 465 live, Talk (`agent/prompt`)                 | ledger `prompt: remember *** for later`; Talk's conversation keeps `ghp_ab…89AB` as before                                                                                                                                                                                                                                                                         |
| L23 | 465 live, Chat page                             | ledger `prompt via webchat: keep *** safe`; the full token in neither ledger (0 matches). The one entry written before the fix (L10) keeps its hint: entries are never rewritten                                                                                                                                                                                   |
| L24 | SM-7 idle limit (seen in passing)               | the Root API session, idle past 30 minutes, was refused `governance_login_required`                                                                                                                                                                                                                                                                                |
| L25 | `scripts/verify-ledger.mjs --dir <fixture>/gov` | "Every chain checked is intact." (checkpoint agrees)                                                                                                                                                                                                                                                                                                               |

Not testable here, for Mohammad (VPS, real channel, phone):

- C179/462 with a real chat channel: a Discord or Telegram reply, a send into another thread
  (on Discord, another channel), "Always allow" on a recipient; `heartbeat_respond` (VPS only).
- Two-factor with a real authenticator app scanning the setup code (the protocol itself is
  verified here with computed codes, L15).
- The kill switch pressed during agent creation, and agent-creation timings (C178, D6-A).
- C172 and 464 on the VPS build after deploy; T47's Chat rows touched by 464 (6l.5) as a
  regression check.
- Chapter 4: no draft text changes (Test 8's short password is masked whole either way; no
  measured result depends on 462–465).

## 6. Gates on the final tree (sequential, nothing alongside; `scratchpad/gates.sh`)

| Gate                                                                                                                                                                                               | Result                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| tsgo `tsconfig.core.json`                                                                                                                                                                          | exit 0 (85 s)                                                                                                                                                                                                                                                                                                                                                                                                                             |
| tsgo `test/tsconfig/tsconfig.core.test.non-agents.json`                                                                                                                                            | exit 0 (407 s)                                                                                                                                                                                                                                                                                                                                                                                                                            |
| tsgo `test/tsconfig/tsconfig.core.test.agents.json`                                                                                                                                                | exit 0 (129 s)                                                                                                                                                                                                                                                                                                                                                                                                                            |
| tsgo `tsconfig.ui.json`, `test/tsconfig/tsconfig.test.ui.json`                                                                                                                                     | exit 0, exit 0                                                                                                                                                                                                                                                                                                                                                                                                                            |
| stray `.js` in `src`/`ui/src`                                                                                                                                                                      | 0                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| server suites: `src/governance/*.test.ts src/gateway/governance-*.test.ts` (shell-expanded, 183 files) + `governance-unrun-calls`, `before-tool-call.governance-wait`, `redact`, `control-ui.http` | exit 0: 187 files passed, 1 skipped; 3007 tests passed, 6 skipped, **0 failed** (636 s); the known kill-background timing flake passed this time                                                                                                                                                                                                                                                                                          |
| UI suite `ui/src`                                                                                                                                                                                  | 8619 passed, 137 skipped, **5 failed**: the 5 plugin/model-setup icon tests ("object.stream is not a function"), failing on HEAD too (handoff record); not this work                                                                                                                                                                                                                                                                      |
| full lint gate alone (`OPENCLAW_OXLINT_SHARD_CONCURRENCY=1 node scripts/run-lint.mjs --split-core`)                                                                                                | exit 1 after 3130 s: **one error, this session's**: `governance-chat-gate.test.ts` 1008 lines (limit 1000) from the 464 tests. Fixed by moving them to `governance-chat-gate.turns.test.ts` (the old file is back to HEAD); rerun `--only core:src:gateway` (with i18n verify and stylelint, the step the failure had skipped): exit 0. Both chat-gate test files 183/183; mutation 23 re-checked against the new file: killed (6 failed) |
| `oxfmt --check` on the 14 files this session touched                                                                                                                                               | 2 re-wrapped (`outbound-messaging.test.ts`, only this session's lines; this log); recheck exit 0                                                                                                                                                                                                                                                                                                                                          |
| `%TEMP%\openclaw-test-*`                                                                                                                                                                           | 388 removed, 0 left                                                                                                                                                                                                                                                                                                                                                                                                                       |

## 7. Summary

- **Covered:** every commit from `4c7fd454a5f` to HEAD (OWASP controls, Z–AG, AE/AF/AH, the
  open chat moving off, organisation deletion) and the uncommitted C172–C179 (M11, M13): diffs
  read against their records; code reviewed on every caller and parameter spelling found; 29
  mutations; 25 live cases on a fresh laptop fixture through `POST /tools/invoke`, the
  dashboard and the Chat page; full gates.
- **Found and fixed (uncommitted):** 462 (a `threadId` sent anywhere as "the reply", C180),
  463 (`ls -RL` through the shipped listing rule, C181), 464 (`/redirect`, an accepted suggestion
  and a voice consult ran past the Chat gate's turn checks, C182), 465 (prompt entries and
  intents kept ten characters of a secret, C183). Plus a test gap (SM-9's own test could not
  fail on SM-9 alone) closed with a test. Each fix has a test that fails without it, was
  checked live, and none changes a behaviour that passed in Mohammad's runs.
- **Decided by Kinan on 2026-12-18 and built (M14, C184, §8):** an attached web link
  carrying a credential is refused. Accepted with it: data hidden under an unrecognised
  parameter name, to a site no denial names (L77).
- **Residual (recorded):** an attachment's declared file name keeps the log redactor's hint in
  the ledger (it is also displayed).
- **For Mohammad (VPS):** the list in §4.1.
- **Gates:** typechecks 5/5 exit 0, no stray `.js`; server suites 3007 passed / 0 failed; UI
  8619 passed / 5 failed (the known icon tests, failing on HEAD); lint 0 after the split;
  oxfmt 0.

## 8. M14: an attached web link carrying a credential is refused (Kinan, 2026-12-18)

- **Question put to Kinan** (from §7): M13 judged an attached web address by network denials
  only, and M7's credential check left attachment fields out, so a link such as
  `https://files.example.com/r.png?token=…` was sent, which contradicted "a credential is never
  sent". Options: (1) refuse a link carrying a detected credential (recommended); (2) also refuse
  links to sites no rule allows. **Kinan: "yeah do it" (option 1).** Accepted with it: data under
  a parameter name the detector does not recognise, to a site no denial names (L77).
- **Built:** `outbound-messaging.ts` `attachedAddressCarriesSecret`, called from
  `outboundMessageCarriesSecret`: every attached `http(s)` address (every field and spelling M11
  reads, after `MEDIA:`) is run through the ledger's own detector; a hit refuses the message as
  M7 does (before any rule, both postures, `deny` `outbound-message-secret`, never quoted).
- **Tests:** `outbound-attachments.test.ts` "refuses a web address carrying a credential, in
  monitor too…" (a token in the query, an API key behind `MEDIA:` in `attachments[].url`, a
  password before the host; both postures; the token in no ledger entry) failed before the
  change (1 failed / 18 passed) and passes after; "sends any other web address…" (an ordinary
  link sent and recorded; a file path naming a token still judged as a read). Two M13 tests
  that sent a token-carrying link changed with the decision (the approval-card test now uses a
  plain link). Both outbound files 45/45.
- **Live** (`build-all` exit 0; fixture `qa1217`, `POST /tools/invoke`, Discord session key):
  `mediaUrl …?token=…`, `attachments[].url "MEDIA: …?api_key=…"` and
  `mediaUrls ["https://admin:…@intranet…"]` each refused 403 with the credential sentence and
  recorded `message:send:source | outbound-message-secret | deny`; the token in neither ledger
  (0 matches); `mediaUrl …/cat.png?w=200` went through the gate, recorded `network
images.example.com | attachment-address | allow`.
- **Documented:** C184 (`DOCUMENTATION-UPDATES.md` §3.19, with C179's drafted Chapter 3 text
  amended); `SUPERVISOR-REVISION-2026-12-17.md` §4 item 11 (M14, the QA findings, the accepted
  limitation) and §5 items 0 and 4; `CH4-LIMITATIONS.md` status lines (L2, L4, L13, L20, L24,
  L35, L41) and a new §16 (L72–L77, outbound messaging); `CH3-LIMITATIONS-AUDIT.md` step 4
  status.
- **Mohammad's rows:** messaging is not deployed; no T47, T89 or OWASP row sends an attachment.
- **Gates after M14** (`scratchpad/gates-m14.sh`, sequential): tsgo core, `core.test.non-agents`,
  `core.test.agents` exit 0 ×3, no stray `.js`; server suites (the same 187 files) 3008 passed,
  6 skipped, 0 failed; lint shard `core:src:governance` (with i18n verify and stylelint) exit 0;
  oxfmt on the changed files 0 after one re-wrap of this session's test line. The full lint gate
  and the UI suite were run on the tree before M14 (§6); M14 changed one source file in
  `src/governance`, which the governance shard covers, and no UI file.
