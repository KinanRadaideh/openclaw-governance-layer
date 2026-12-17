# Session summary, 2026-12-17: outbound messaging under the gate (C179, M1–M13)

Claude session "Session chaining on completion". Everything below is **uncommitted** in the
working tree of `C:\Users\kinan\openclaw` (branch `governance-layer`). Nothing was pushed or
deployed. Detail, with every check and live case: `mg/WORK-LOG-2026-12-17-outbound-messaging.md`
(§1–§7 morning, §8 M11, §9 M13). Decisions: `docs-notes/report/SUPERVISOR-REVISION-2026-12-17.md`
§4 item 11 and §5 item 0. Report entry: C179 in `docs-notes/report/DOCUMENTATION-UPDATES.md`.

## 1. How the session ran

1. **Morning (Kinan away ~7 h, told the session to decide on safety, the supervisor's email,
   precedent and judgement).** Started on a message from the session "Handoff report 2026-12-17"
   carrying the brief: decision 11 option A, govern outbound messaging (the supervisor's second
   email, point 10). Built recipient rules, approval for an unlisted recipient, and refusal of a
   message carrying a detected credential, for `message`, `conversations_send`,
   `conversations_turn`, `sessions_send` and `heartbeat_respond`. Decisions M1–M12 taken and
   recorded (M11, attachments, left for Kinan). Tested in code and live; one card defect found
   live and fixed.
2. **Afternoon, "do M11".** Kinan sent the report (`Grad-Project-IEEE-references.zip`) and asked
   for M11 after reading its file-path sections and the code. Attached files are judged as reads;
   two defects found during testing and fixed.
3. **Evening.** Kinan sorted the open items: M13 to fix, the rest accepted as report limitations.
   M13 built (web-address attachments). Then this summary and the QA hand-off.

## 2. What the software now does (C179)

- **Recipients are rules.** Each recipient of a send is one `command` resource
  `message:<action>:<channel>:<target>` (the `voice_call:to:<number>` shape). Conversation
  references are looked up in the agent's registry; `sessions_send` is
  `message:send:session:<session>`; `heartbeat_respond` is `message:<send|record>:heartbeat:configured`.
- **The reply stays free.** A send naming no destination (or the session's own conversation) is
  `message:<action>:source`, allowed by a new shipped baseline rule; a second allows heartbeats.
  Existing installations get both once (policy document version 6).
- **An unlisted recipient is asked** under `enforce` (card "Governance: message to an unlisted
  recipient", with every other recipient, every attached file and the text, secrets masked),
  refused under `ask: off`, recorded under `monitor`. Every `message` action is judged (M9).
- **A credential is never sent.** The ledger's own secret detector over every text field refuses
  the message before any rule, in `monitor` too (`outbound-message-secret`).
- **Attached files are reads (M11).** Every file a `message` call attaches, in every field and
  spelling the host reads one from, is resolved the host's way (its `MEDIA:` prefix, `file://`,
  its `~`, a relative path from the run's folder or the agent's workspace), canonicalised (links
  followed), judged against the path rules, and handed to the tool as that canonical path. A
  denial refuses in both postures; an unlisted file refuses under `enforce` without a question
  (the T86 D2-A precedent) and is recorded under `monitor`; the message is recorded against its
  recipients as `attachment-refused`. The host's own media folders are judged by denials only and
  recorded (`host-media-store`). Found while building it: the gate's `read` resolver differs from
  the host's media loader in four ways (`@` prefix, Unicode spaces, `~` vs `OPENCLAW_HOME`, base
  folder), one an escape through a link, hence the host's steps plus binding.
- **Attached web addresses are network accesses (M13).** An `http(s)` attachment is judged by
  network denials only (T94's precedent for a page's own requests): the metadata-address core
  denial and any host or `url` denial refuse the message, in `monitor` too; any other address goes
  and is recorded (`attachment-address`, masked).

## 3. Files

- New: `src/governance/outbound-messaging.ts`, `outbound-gate.ts`, `outbound-attachments.ts`,
  `outbound-messaging.test.ts` (24), `outbound-attachments.test.ts` (18);
  `mg/WORK-LOG-2026-12-17-outbound-messaging.md`; this file.
- Changed, this work only: `resource-extraction.ts`, `baseline-policy.ts`, `policy-store.ts`,
  `policy-types.ts`, `qa-round11.test.ts`, `qa-round12.test.ts`.
- Changed, **shared with the other session's uncommitted C172–C178** (split by hunk if committed
  separately; log §7 and §8.7 list this work's hunks): `src/governance/policy-engine.ts` (697 code
  lines, limit 700), `docs-notes/report/DOCUMENTATION-UPDATES.md`,
  `docs-notes/report/SUPERVISOR-REVISION-2026-12-17.md`, `docs-notes/report/ch4-draft.tex` (one
  draft note).
- Repaired: the work log itself had been corrupted by a dollar sign followed by a backtick in a replacement string (sections
  duplicated); rebuilt from its clean parts. The other report files were checked and unaffected.

## 4. Checks (latest)

- Unit: `outbound-messaging` 24, `outbound-attachments` 18; red checks: 10 fail without the
  registry entries (C179), 7 of 9 gate tests without the file judgement (M11), the 3 M13 tests
  without the address judgement.
- Governance server suites (`src/governance/*.test.ts` + `src/gateway/governance-*.test.ts`,
  shell-expanded, 275 files, after M11): 4325 passed, 1 failed = `governance-kill-background.test.ts`
  timing (known laptop flake: 9/9 twice on rerun).
- Full lint gate alone (after M11): exit 0, 73 min. tsgo core + both core-test configs: 0. oxfmt: 0.
- After M13: tsgo core and both core-test configs 0, no stray `.js`; the neighbouring suites
  (outbound-attachments, outbound-messaging, qa-round11, qa-round12, policy-engine,
  command-working-folder, path-toctou, policy-file-seal, follow-on-requests) 216/216; lint
  governance shard 0; oxfmt 0. The full suites and full lint gate were last run after M11 (above);
  M13 adds one helper and one branch in `outbound-gate.ts` / `outbound-attachments.ts` only.
- Live on a laptop fixture (fresh installation in this session's scratchpad, launch entry
  `governance-gateway-msg`, port 18905, calls through `POST /tools/invoke` and the dashboard in the
  built-in browser): morning 10 cases, M11 13 cases + 3 regressions + card recheck, all as
  designed; ledger chain intact (69).

## 5. Open

- **Commit and push**, only on Kinan's or Mohammad's word, to `personal` only.
- **VPS deploy and retest** with a real chat channel (the laptop had none; `heartbeat_respond` is
  only reachable there). Before deploying: allow the channels scheduled jobs post to (M12).
- **Chapter 3 edits** drafted in C179, for Kinan to apply in Overleaf.
- **Accepted limitations** (Kinan, 2026-12-17), for the report: a plugin's own extra file field
  is not judged as a file (it is shown to the person asked); a credential the detector does not
  recognise, and inline bytes, can pass; a sandbox's container path is judged as a host path; a
  recipient is matched as written (a different spelling is asked, never allowed); a redirect
  followed while fetching an attached web address is not judged by the gate.
- Outside this work: D6-A (agent creation off the Gateway's event loop) waits for Kinan's choice.

## 6. M13 checks

- Unit: 3 new tests (18/18 in the file); red check: all 3 fail with the address judgement off.
- Live (fourth build): the metadata address attached directly and behind `MEDIA:` in
  `attachments[].url` refused by the core rule, recipients recorded `attachment-refused`; an
  ordinary image link with a token sent and recorded as `network images.example.com`
  `attachment-address`, the token masked (`access_token=***`) and nowhere in the ledger; the M11
  workspace-file case unchanged; `scripts/verify-ledger.mjs`: both chains INTACT (79, 2).

## 7. Hand-off

QA of all coding work since and including the OWASP controls was handed to the session
"QA since OWASP" on Kinan's word, with `docs-notes/report/QA-BRIEF-SINCE-OWASP-2026-12-17.md`.
