# Brief: full QA of all coding work since and including the OWASP controls (2026-12-17)

Written by the Claude session "Session chaining on completion" at Kinan's request, for the session
"QA since OWASP". Kinan's words: "write … a prompt for the next agent. the prompt should, after
introducing relevant context, be to do a full QA run/test of all coding work since and including
OWASP controls."

## 1. The project, in short

- **OpenClaw governance layer**, Kinan's graduation project (PSUT, supervisor Dr Haitham
  Al-Ani), with Mohammad as the second operator/tester. A fork of OpenClaw (`C:\Users\kinan\openclaw`,
  branch `governance-layer`) that adds a default-deny policy gate in front of every agent tool
  call (`src/governance/policy-engine.ts` `evaluateGovernancePolicy`), a hash-chained audit
  ledger, RBAC accounts (Root, Administrator, User, Viewer) with their own sign-in, approvals on a
  governance dashboard (`ui/src/pages/governance/`), a kill switch, and OpenClaw's Chat page held
  to the same rules. Big picture: `mg/HANDOFF-2026-10-13.md`; the report's design chapter is in
  the Overleaf zip (`docs-notes/report/references-ieee/Grad-Project-IEEE-references.zip`,
  `chapter3.tex`).
- **Your memory folder** (auto-loaded `MEMORY.md`) holds the standing rules and the traps. Read
  it first; the ones that matter most here are repeated in §5.

## 2. Scope: what to QA

Everything written since and including the OWASP Secure Coding Practices controls.

**Committed and pushed** (`git log --oneline 4c7fd454a5f^..HEAD`):

| Commit                      | What                                                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `4c7fd454a5f`               | feat: OWASP SCP controls (sessions, passwords, accounts, request guard/uploads, lockout/spray/TOTP/source maps), 5 batches |
| `70de55a893b`               | docs: OWASP gap analysis, test plan, standards analysis                                                                    |
| `3dbeba7e6cb`               | fix: OWASP by-hand test findings (Z–AG); Ask OpenClaw off and hidden                                                       |
| `636b3adb235`               | fix: new accounts' passwords temporary; Chat page follows refused agents (AE, AF, AH)                                      |
| `5285559633d`               | fix: the open chat moves off an agent Root takes away                                                                      |
| `dbe2afc5d43`               | fix: deleting an organisation the way OpenClaw does finishes when it holds main                                            |
| `e0d52e43b09`               | fix: after deleting the organisation, say what was deleted                                                                 |
| the `docs:` commits between | results only                                                                                                               |

**Uncommitted in the working tree** (do not revert, stash or commit any of it):

- **C172–C178**, session "Handoff report 2026-12-17": Chat page "Waiting for approval…" notice
  (L41); policy-seal counter persisted and sealed, rollback detected (L4); shipped `ls` rule no
  longer lists outside the project through a link (L2); calls the host answered without running
  now recorded as `deny` (L13); ledger masks long secrets whole (L24); both verifiers run the
  lagging-checkpoint check (L20); the 20 s please-wait window during agent creation (C178).
  Record: `docs-notes/report/HANDOFF-2026-12-17-RESULTS.md`, `mg/WORK-LOG-2026-12-17.md`,
  `DOCUMENTATION-UPDATES.md` §3.18.
- **C179 with M11 and M13**, session "Session chaining on completion": outbound messaging under
  the gate (recipient rules, approval for an unlisted recipient, credential refusal, attached
  files judged as reads, attached web addresses by network denials). Record:
  `docs-notes/report/SESSION-SUMMARY-2026-12-17-OUTBOUND-MESSAGING.md` (start here),
  `mg/WORK-LOG-2026-12-17-outbound-messaging.md`.

**Existing test records to build on** (do not redo blindly; use them to aim):
`docs-notes/OWASP-TEST-PLAN.md` and `docs-notes/OWASP-RESULTS.md` (37 rows, all run on the VPS);
`docs-notes/report/OWASP-SCP-GAP-ANALYSIS.md` (§E: earlier QA, 162/162 probe);
`docs-notes/T47-RESULTS-SECTION6.md` and `docs-notes/T89-RESULTS.md` (findings and retests);
work logs `mg/WORK-LOG-2026-12-09.md`, `-12-13`, `-12-14`, `-12-17`.

## 3. The task

Do a **full QA run of all of the above, in code and live**, find what is wrong, and fix what is
proven wrong. Concretely:

1. **Read before testing.** For each change, read its diff (`git show <commit>`, `git diff` for
   the uncommitted work) and its record, and write down what it claims to guarantee.
2. **Code review** of every change for correctness and security: does the code do what its
   record claims, on every path (both postures, every role, every spelling of a parameter, every
   caller)? Look for bypasses (a second caller that skips the check, a field read one way by the
   check and another by the tool, a fail-open on error), regressions in neighbouring behaviour,
   and stale claims in comments, docs and Chapter 3 drafts.
3. **Run the gates** (§5) on the whole tree and report exact numbers.
4. **Mutation and red checks** on the key protections: remove or weaken one guard at a time and
   confirm a test fails; a guard no test notices is a finding (add the test).
5. **Live testing** on a fresh laptop fixture (§5): drive the production callers
   (`POST /tools/invoke`, the dashboard and the Chat page in the built-in browser pane), not just
   unit functions. Cover the OWASP controls (passwords, lockout and spray, sessions and their
   revocation, TOTP, request guard and uploads, source maps), the fixes since, C172–C178 and C179.
   Two-factor and anything needing a phone or the VPS: list them for Mohammad instead.
6. **Fix on sight, sweep the class.** A proven defect is fixed (smallest change, nothing else
   changes, a test that fails without the fix), and the same pattern is searched for elsewhere.
   A suspected defect that cannot be reproduced is reported as such, not "fixed".
7. **Record as you go**: a dated running log `mg/QA-2026-12-17-SINCE-OWASP.md` (findings numbered
   from the last used finding number, each with reproduction, cause, fix, test, verification);
   report-relevant changes as C-entries after the last one in `docs-notes/report/DOCUMENTATION-UPDATES.md`
   (C179 is the last); update `docs-notes/report/ch4-draft.tex` draft notes when a result changes
   what Chapter 4 says, and say so.
8. **Finish** with a summary: what was covered, what was found and fixed, what could not be
   tested and why, the gate numbers, and what waits for Kinan or Mohammad.

## 4. Decisions

Kinan decides design questions. Ask him in chat, one decision at a time, plain words, with a
recommendation, when a finding needs a choice (a behaviour change, a trade-off, anything
reversing an earlier decision). If he is away, follow the precedent already recorded
(`SUPERVISOR-REVISION-2026-12-17.md` §4, the `mg/` logs), choose the safe side, and record the
decision with its reason so he can reverse it. Mohammad (the second operator) may also order
commits (delegated by Kinan, 2026-12-02); his baseline knowledge is the older report, so explain
from the ground up.

## 5. Rules and traps (from memory; obey them)

- **Never commit, push or deploy** without Kinan's or Mohammad's word typed in your chat; push
  only to `personal`. **Never `git stash`.** Never commit `.codex/`, `docs-notes/CHAPTER4-MATERIAL.md`,
  `docs-notes/WRITING-GUIDE.md`, repo-root `*.tex` / `chapter-3-*`,
  `docs-notes/report/audit-ledger-revised.tex`, or other people's untracked report files.
- Other sessions' uncommitted work shares files with each other (`policy-engine.ts`,
  `DOCUMENTATION-UPDATES.md`, `SUPERVISOR-REVISION-2026-12-17.md`). Edit only what your fix needs.
- **No downloads, no browser binary** (no Chrome on this laptop): use the built-in browser pane
  only. Test credentials only on a localhost fixture; never repeat credential values in chat.
- **Gates, one after another, nothing heavy alongside:**
  - tsgo: `node scripts/run-tsgo.mjs -p tsconfig.core.json`, then
    `-p test/tsconfig/tsconfig.core.test.non-agents.json`, then
    `-p test/tsconfig/tsconfig.core.test.agents.json` (the core-test typecheck OOMs whole);
    afterwards check `git status` for stray `.js` in `src`.
  - Server suites: `node_modules/.bin/vitest run src/governance/*.test.ts src/gateway/governance-*.test.ts`
    (shell-expanded; a bare `src/gateway/governance-` filter silently matches nothing; check with
    `vitest list`). About 41 min, 275 files. Plus any other suites the changes touch (the OWASP
    work touched `src/gateway` auth/session/request code and `ui/`: run the UI suite too).
  - Full lint gate **alone**: `OPENCLAW_OXLINT_SHARD_CONCURRENCY=1 node scripts/run-lint.mjs --split-core`
    (about 73 min); `--only core:src:governance` for a shard rerun. Then `oxfmt --check` on files
    you touched.
  - Clean `%TEMP%\openclaw-test-*` after suites.
  - Known flake: `src/gateway/governance-kill-background.test.ts` "ends the locked agent's
    background process…" fails under load (passes alone). `assistant.configured.test.ts` 2/7 and
    `system-agent.test.ts` hang/fail on this laptop at HEAD too. `agent.test.ts` times out here.
  - Never run `test/vitest/vitest.e2e.config.ts`. `max-lines` is 700 code lines per file;
    `policy-engine.ts` is at 697.
- **Live fixture recipe:** `.claude/launch.json` entry `governance-gateway-msg` (port 18905,
  `--allow-unconfigured --token msg-local-fixture-token`, state/governance/home folders under the
  previous session's scratchpad `C:/Users/kinan/AppData/Local/Temp/claude/s/564933748017/scratchpad/live`).
  Prefer a fresh fixture of your own: copy that entry with a new name, port and folders in your
  own scratchpad. `node scripts/build-all.mjs` first (about 20 min; the Gateway runs `dist/`).
  After a start the Gateway freezes about 85 s. Create the Root account on the dashboard; record
  its test credentials in your fixture folder, not in chat. `gateway.tools.allow` in the
  fixture's `openclaw.json` lifts the HTTP default deny for tools like `sessions_send`.
  `/tools/invoke` gives the gate no `cwd`. A tool with no chat channel fails after the gate ("Action
  send requires a target"); test the gate's decision and ledger, not the delivery.
- **Writing:** edit files with Edit/Write or a Node/Python script, not `sed -i` on CRLF files
  (`chapter3.tex`). **Never put a dollar sign followed by a backtick in a JavaScript replace
  string**: it means "the text before the match" and pasted whole files into themselves twice
  (the Markdown table trap, and the outbound-messaging work log on 2026-12-17). Scripts with
  backslashes or backticks go through Write, not `node -e`.
- **QA method that worked before** (memory "M-series state", "QA: fix only proven defects",
  "Fix errors on sight"): sit as the operator, drive the production caller, mutation sweeps,
  type-aware lint; never change working behaviour beyond the defect; add a nothing-else-changes
  test; findings are "fixed" only with a test and a live check.
- Keep the user informed with short running commentary; one summary at the end.
