# Supervisor's comments (Dr Haitham Al-Ani): decisions and software changes, 2026-12-17

Sources read: the supervisor's email; Kinan's ChatGPT chat "Revise Report" (shared link, read
2026-12-17); the current Overleaf project as uploaded today
(`Design_and_Implementation_of_a_..._OpenClaw_Fork__1_.zip`, which is ChatGPT's merged version:
`chapter3.tex`, `technical-appendix.tex`, `references.tex`, Chapter 4 as a placeholder); and
our own earlier work (`docs-notes/report/CH3-LIMITATIONS-AUDIT.md` of 2026-11-09,
`mg/REMAINING-WORK.md` T86/D6-A, `docs-notes/CHAPTER4-MATERIAL.md` finding 395).

ChatGPT's `Implementation-decisions-and-limitations.md` and `Supervisor-comment-audit.md` were
pasted in by Kinan later on 2026-12-17 and are compared in section 6. The decision list in
section 4 now includes its items. ChatGPT's file assumes **no software change**: every software item in
section 5 comes from our side.

## 0. To do: dependency updates (OWASP SC-1, SC-2), added 2026-12-17

These are the two open OWASP Secure Coding Practices gaps ("latest approved versions", "all patches
applied"). They are not done because they need new package versions downloaded from the npm registry and
changes to `package.json` / `pnpm-lock.yaml`. **They need Kinan's go-ahead before any download.**

- Last audit (`pnpm audit --prod`, see `docs-notes/report/OWASP-SCP-GAP-ANALYSIS.md` SC-1 row and
  "Batch 5"): 4 critical, 71 high, 70 moderate, 16 low. Most are in bundled plugins.
- On the core path: `tar` (via `@openclaw/fs-safe`; symlink-escape fixes need 8.x, a major
  version), `ws`, `undici`, `zod`, `cross-spawn`, `proxy-addr`, `fast-uri`, `brace-expansion`,
  `body-parser`, and the Control UI's `dompurify` 3.4.12.
- Planned, within current major versions: `proxy-addr` 2.0.8, `cross-spawn` 7.1.1, `ws` 8.23,
  `undici` 8.12.2 (in `@openclaw/proxyline`), `zod` 4.6.6 (4.x copies only), `body-parser` 2.4,
  `fast-uri` 4.2.3, `brace-expansion` 5.0.12, `qs` 6.16.1, `hono` 4.13.16, `@hono/node-server`
  2.1.6, `ip-address` 10.7.4, `markdown-it` 14.3.3, and the rest of that list in the gap analysis.
- Steps: re-run the audit first, because the numbers are from 2026-12-10. Update within major
  versions. Run the full gates (tsgo, server and UI suites, the full lint gate, oxfmt). Push on
  Kinan's word, deploy, smoke-test on the VPS. Then update OWASP-SCP-GAP-ANALYSIS.md (SC-1/SC-2,
  GC-11), OWASP-RESULTS.md and CH4-LIMITATIONS.md L70.

## 1. The email, as received

1. The abstract is missing: one page with (A) a short introduction, (B) the problem, (C) the
   methodology and achievement, and (D) results. Check the template.
2. Rename "Preliminary Design" to "Design Overview". Every figure must be referred to in the text
   before it appears ("As illustrated in Figure 1.1"). Recheck all figures.

Chapter 3:

1. Section 3.5 should compare two or three overall design approaches (plugin or extension,
   external OS-level enforcement such as a sandbox, and the hard fork used). Keep it at the design
   level and move function names and code to 3.6. Justify the choice of the LLM, Kimi.
2. Section 3.2 should discuss each requirement separately. Requirement 5 calls for 100% recording,
   but the text admits some actions are not traced: either justify this or state that it is
   partially met. Requirement 7 calls for one second while the kill switch waits up to two:
   explain. State that append-only protection does not apply automatically on Linux.
3. Section 3.6 is too long and reads like software documentation. Focus on design and rationale,
   and move detail (such as the regex rule lists) to an appendix.
4. Figures 3.2, 3.6, 3.7 and 3.9 are too small: enlarge or split them. List of Figures entries
   must match captions (3.4 and 3.7 named as examples). Regenerate the list.
5. Chapter 3 has no citations: cite ISO/IEC 27001, OWASP, NIST SP 800-63B, HMAC, Ed25519 and
   scrypt.
6. Use one term instead of "digest", "hash" and "fingerprint". Define "posture" and
   "ungoverned" before use. Expand the Summary in 3.7 and correct its reference from 3.1 to 3.6.4
   and 3.6.5. Fix "a administrative" (Table 3.6) and "a OpenClaw's" (3.4.2).
7. Section 3.6.6.2 and Table 3.14 say that creating an agent can block the Gateway, including the
   stop route. This directly threatens Requirement 7: fix it, or discuss it clearly as a known
   limitation with its impact.
8. The requirement is deployment on Linux, yet the chapter often cites Windows results and
   Windows-only protections. Explain why Windows is included and which features the Linux
   deployment has.
9. Almost all references are arXiv preprints, several by "Anonymous". Add peer-reviewed sources,
   check each reference's authors, and add the standards documents.

Also: Chapter 4 is based on screenshots, so every figure must be preceded by an explanation.

## 2. What Kinan told the previous agent (ChatGPT), and what it was asked to keep in mind

In order:

1. Gave it the whole report, Chapter 3 and the email: "for each point make a plan for
   implementing it, ultimately implementing them all." It produced a revised 111-page report,
   `Revision-plan.md`, `chapter3.tex` and a source zip.
2. Asked it to isolate the notes that need an implementation decision (limitations included)
   into a named .md file (it produced `Implementation-decisions-and-limitations.md`, eight
   items). Then to check every note against the document while ignoring the items in that file.
   It was also asked whether `Revision-plan.md` was actually implemented or only a plan (it said
   implemented), and to check that point 6 and the others were done. It also produced
   `Supervisor-comment-audit.md`.
3. Asked whether, figures aside, the new version is longer or shorter. Its answer: shorter.
   Chapter 3 went from 18,352 to 12,710 words, the report body from 31,305 to 24,974 words.
4. Asked how it implemented "introduce concepts before referring to them". It admitted it had
   only defined posture and ungoverned. Kinan: "is this true of terms other than just what the
   prof gave examples of; if not go through the text and update it now". It then defined terms
   at first use in all four chapters and the appendix (113 pages).
5. Gave it his current file structure: "combine it with your new edits. also, separate ch4,
   since i'm not the one writing it. give it to me in a separate file". The result was
   `Grad-Project-Merged.zip` (Chapter 4 placeholder) plus `Chapter-4-Handoff.zip` and
   `Chapter-4.tex` for the teammate who writes Chapter 4. It kept his images, `proposal.pdf`,
   `format.tex` and `malek_edit.tex`.
6. **Standing note (no change asked):** "for now, we will put off writing ch4, and also the
   abstract since it depends on it. still, update it regularly when our work results in updates
   to it that are relevant."
7. **Open question, no answer visible in the shared chat:** the reference list compiles compactly
   in his original project and expanded in the updated version. Which style fits PSUT's style
   guide (in the zip)? If it is the original, give the relevant files as plain files with where
   they go. Then check comment 9 again.

Kept in mind from that chat: Chapter 4 is written by a teammate, not Kinan. Chapter 4 and the
abstract are deferred, but anything our work changes that belongs in them must be noted for
them. Don't change files on a "just a note" message.

## 3. Where the current report stands on each comment (checked against the uploaded zip)

Not compiled here; checked in the source.

| Comment          | In the source now                                                                                                                                                                                     |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1 abstract      | `\abstract{}` holds ChatGPT's draft. Deferred with Chapter 4 by Kinan's note.                                                                                                                         |
| G2 rename        | "Design Overview" in place. No "Preliminary Design" left in the build files (only in the unused `malek_edit.tex`).                                                                                    |
| 3.1 approaches   | 3.5 compares plugin, OS sandbox and integrated fork, and has a "Choice of language model" paragraph.                                                                                                  |
| 3.2 requirements | One paragraph per requirement. Req 5 "partially met", Req 7 "partially met" (7 of 9 stops under 1 s, two at about 1.15 s), Linux append-only stated.                                                  |
| 3.5 citations    | ISO, OWASP, NIST, RFC 2104 (HMAC), RFC 8032 (Ed25519) and RFC 7914 (scrypt) are cited in `chapter3.tex`.                                                                                              |
| 3.6 terms/typos  | No "digest" or "fingerprint" in `chapter3.tex` or the appendix. Neither typo is left. Summary points to `sec:gov-rbac` and `sec:gov-promptpath` (3.6.4 and 3.6.5). Summary is three short paragraphs. |
| 3.7 agent create | Written as a limitation (Kill Switch section and the System Security table). **Not fixed in software.**                                                                                               |
| 3.8 Linux        | A Windows paragraph under Req 9. Windows is still named at the path rules, ledger permissions and the System Security table.                                                                          |
| 3.9 references   | 21 entries, none by "Anonymous". **9 of the 21 are still arXiv preprints**, and the standards and RFCs were added. The style question (compact or expanded) is unanswered.                            |

## 4. Decisions to make, in order

Each one either unblocks software work or settles report text. The recommendation comes first.

1. **Comment 7: fix agent creation blocking the Gateway, or keep it as a limitation.**
   - Background: finding 395 already cut the block from 35–60 s to about 6 s (`15bebeb58b0`).
     About 3 s warm and 12 s on the first creation after a start remain. Of the warm 3 s, 3.0 s
     is upstream OpenClaw's model-runtime build for the new workspace (a plugin scan, mostly
     synchronous file checks). D6-A, "move that work off the event loop", was **decided by Kinan
     on 2026-10-12 and never built**.
   - Options: (a) build D6-A, making the scan's file checks asynchronous or running them in a
     worker; (b) answer the stop route from an independent control process; (c) keep the
     limitation (current text).
   - Recommendation: (a). It is the only option that removes the threat the supervisor names. It
     touches upstream code on every agent start, so it needs a full gate and a VPS retest.
   - **DECIDED 2026-12-17 (Kinan): (a), build D6-A.** The next agent does it after the small
     fixes. Brief in `docs-notes/report/HANDOFF-2026-12-17-RESULTS.md` (the handoff, renamed and
     extended with what was done).
   - **Profiled 2026-12-17 (laptop fixture).** A warm creation stalls the Gateway 7–9 s, about
     0.5 s more per agent that already exists; the first after a start, about 62 s. Almost all of
     it is upstream's synchronous plugin loading for the new workspace (thousands of `lstat`
     calls, including a per-file security check that must not be cached around). How to build
     (a) was put to Kinan, recommendation (2): (1) rewrite the plugin loader to run off the
     event loop, large; (2) let a new workspace with no plugins of its own reuse the main plugin
     scan, moderate; (3) answer the stop from a separate thread, i.e. option (b). **No answer
     yet.**
   - **Added 2026-12-17 (Kinan's request, C178, uncommitted): a please-wait window** covers the
     dashboard while an agent is created, until creation finishes or 20 s pass, whichever comes
     first, and cannot be dismissed. It keeps the dashboard from sending anything into the
     freeze. It does **not** unblock the Gateway: a stop sent from elsewhere still waits, so
     comment 7 still needs (a).
2. **Requirement 7: the one-second target against the two-second window.**
   - The window is only the point where an unconfirmed stop gets reported. The two slow stops
     (about 1.15 s) spent their time confirming, which includes closing the stopped turn after
     the model call returns.
   - Options: (a) keep and explain (current text); (b) lower the reporting deadline to 1 s, so
     anything slower reports "unconfirmed" (more honest, not faster); (c) count the stop as
     confirmed when the run is aborted and the processes have exited, and close the turn after.
     That shortens the measured time but changes what "confirmed" means.
   - Recommendation: look at (c) first, then decide between (a) and (b).
   - **DECIDED 2026-12-17 (Kinan): (a), keep it as it is.** No code change. Requirement 7 stays
     "partially met". From `CHAPTER4-MATERIAL.md` §2, the slow stop's breakdown was 11.3 ms to
     signal, 967.5 ms until the run returned, and 171.8 ms closing the turn.
3. **Requirement 5 (100% recording): justify, or "partially met".**
   - "Justify" means defining an agent action as a tool call reaching the gate, with
     operating-system calls inside an allowed program out of scope. Covering those would need
     OS-level tracing (for example auditd), which is large and outside the design.
   - Recommendation: a decision only, no software. ChatGPT chose "partially met".
   - **DECIDED 2026-12-17 (Kinan): justify it as met.** No code change. The report must define an
     "agent action" as a tool call the agent makes, and show the ledger records every one:
     governed and ungoverned, allowed, denied and escalated. OS activity inside an allowed
     program is outside that definition. **Report work owed:** rewrite Requirement 5's paragraph
     in 3.2 (now "partially met"), the Summary's "Requirements 5 and 7 remain partially met", and
     the Chapter 4 table that marks 5 partially met. Check first that the claim holds: malformed
     tool calls (audit L13) and plugins installed from elsewhere (recorded as ungoverned) must
     still reach the ledger.
   - **Checked: it holds.** Malformed calls did not reach the ledger; fixed by C175 (2026-12-17,
     uncommitted). The QA of 2026-12-17/18 confirmed it live: ten calls to a tool the run does not
     have, each recorded `deny` `unknown-tool`. Plugin tools from elsewhere are recorded as
     `ungoverned`. With C182, a Chat-page `/redirect`, an accepted suggestion and a voice consult
     are also recorded under the account that sent them.
4. **Linux append-only (comments 2 and 8).**
   - Options: (a) document the manual `chattr +a` step (current); (b) apply it at install. That
     needs root and blocks the ledger's 8 MiB rotation unless a root helper rotates. (c) Keep (a),
     and make the deployment report on the dashboard warn plainly on Linux when the attribute is
     off.
   - Recommendation: (c). It is small and visible to the operator, and it answers comment 8's
     "which features are available on Linux".
   - **DECIDED 2026-12-17 (Kinan): (c), manual step + warning. Already built, so no code change.**
     `src/governance/deployment-ledger-integrity.ts` `appendOnlyRow` _probes_ whether the ledger
     can be opened for rewriting. Off Windows it shows "warn": the Gateway's user can rewrite the
     ledger, run the Gateway as a dedicated user, or `chattr +a` as root, which stops rotation.
     A separate "Ledger rotates" warning names the `chattr +a` cause. **Report work owed:** say
     in Requirement 9's Linux paragraph (and in the ledger section) that Root's deployment report
     checks and warns on Linux. That warning will show on the VPS: check its exact wording
     there before quoting it.
5. **Comment 8: how much Windows stays in Chapter 3.** Options: keep a short "development and
   portability" explanation (current), or remove every Windows-only protection from Chapter 3
   and leave Windows to an appendix or Chapter 4. This is writing only.
   - **DECIDED 2026-12-17 (Kinan): one short paragraph.** Keep one paragraph under Requirement 9:
     built and first tested on Windows, deployed and evaluated on Ubuntu. Remove or move to the
     appendix the other Windows mentions in `chapter3.tex` (uploaded zip): l.619 path matching
     (case and backslashes), l.873 ledger permissions on Windows, and l.2536 the security table's
     "Automatic append-only permissions apply on Windows". Chapter 3 then describes the Linux
     deployment only.
6. **Kimi justification (comment 1). DECIDED by the supervisor's answer (2026-12-17).** Kinan: the
   team used Kimi "simply because it was the prof's suggestion". Kinan asked him by email: "Is it
   okay to mention in the report that Kimi was chosen by the suggestion of our supervisor?"
   - **Dr Haitham Al-Ani's reply (2026-12-17, 9:09 AM):** "Of course no. You may mention that it
     has less refusals than other models. That would do."
   - **So:** the report must **not** say the supervisor suggested Kimi. The reason to give is that
     **Kimi refuses fewer requests than other models**, which matters here because the evaluation
     sends the agent deliberately risky tool requests (deletions, secret reads, outbound calls) that
     the governance layer, not the model, must decide on. A model that refuses them itself would
     leave the governance checks untested. His answer says one sentence of this kind "would do".
   - **Report edit owed (text only, no code):** rewrite the 3.5 paragraph below around fewer
     refusals, keeping the existing points (tool use in the Linux evaluation, cost) and the existing
     caution that no comparative advantage in accuracy or security is claimed. Do not invent a
     refusal measurement: say it as the reason for the choice, not as a measured result, unless the
     team has a source or its own observation to cite. Also check the 3.3 cost sentence still fits.
     Kinan places it in Overleaf.
   - He is not available today; next meeting Sunday.
     **The paragraph in question:** `chapter3.tex`, Section 3.5 "Different Design Approaches",
     subsection `\subsection{Choice of language model}` (line 241 of the uploaded zip's
     `chapter3.tex`, just before `\section{Developed Design}`). It begins "Kimi supported the tool
     requests used in the Linux evaluation…" and ends "…establishes no comparative advantage in
     accuracy or security over other models." The related cost sentence is in 3.3 "Analysis of
     Design Constraints": "The LLM provider chosen was Kimi…" (line 63).
   - Earlier notes: Kinan's word of 2026-10-12: "kimi being proprietary is
     fine". Is the written cost and function argument enough, or should a small second-model run
     be bought for comparison? Recommendation: the written argument. A comparison costs money and
     VPS time.
7. **Comment 9: references.** Are 9 preprints out of 21 acceptable, or should some be replaced?
   Answer the open style question (compact original or expanded) against the PSUT style file.
   - **Style answered 2026-12-17:** the PSUT template (`format.tex`) uses
     `\bibliographystyle{IEEEtran}` + `\bibliography{references}` and says to follow IEEE, so the
     compact original is right. ChatGPT's hand-written `references.tex` is not IEEE. The team's
     own project (`Grad_Proj___Current (2).zip`) actually uses **biblatex** `style=ieee,
sorting=none` with `\printbibliography[heading=bibintoc, title={References}]`, and Kinan wants
     that look. The verified `.bib` (biblatex fields) is in
     `docs-notes/report/references-ieee/references.bib`. The full project, built with biber (96
     pages, no undefined citations), is in `Grad-Project-IEEE-references.zip` there. The only
     changes are `main.tex` (two preamble lines and the print command), `references.bib`, and the
     removal of `references.tex`.
   - **Verified 2026-12-17 against the sources:** all 21 entries. One error fixed: the AIOS author
     order (Hua before Jin). AIOS at COLM 2025 was confirmed from its arXiv comment, since
     OpenReview blocks automated reading. The nine arXiv papers show no peer-reviewed venue.
     Peer-reviewed: ACL 2026, COLM 2025, USENIX Security 1998, Proc. IEEE 1975, and two
     journals (J. Artif. Intell. Pract., SAMRIDDHI, both small publishers). Six standards and
     specifications: ISO, OWASP, NIST, and three RFCs. The OWASP v2.1 year is not stated by OWASP,
     so it is given as "accessed Dec. 2026".
   - **DECIDED 2026-12-17 (Kinan): keep all 21 + one sentence.** Add one sentence to Chapter 2's
     Literature Review introduction (`main.tex`, `\section{Literature Review}`): OpenClaw-specific
     work exists only as preprints because the framework is recent, while the design rests on
     peer-reviewed work and standards. Report text owed; Chapter 2 is Kinan's to place in Overleaf.
   - ChatGPT **reconstructed** the bibliography, because its upload lacked `references.bib`. It
     replaced an unverified DevSecOps remediation paper and its numbers with secure-logging
     research, and folded the single-shot planning discussion under the CaMeLs paper. Keep those
     choices unless the team can supply the original papers and support the exact claims (its
     item 8).
   - The "Anonymous" records now name Wang et al., Ge, Gao and Wu, and Siu et al. ChatGPT checked
     these records and links, not each author against the paper. One pass by us against
     the actual papers is still owed.
8. **Requirement 9's open-source boundary (ChatGPT item 7).** The report applies "open-source
   only" to the installed host stack and calls Kimi an external evaluation service. Kinan
   accepted this on 2026-10-12 ("kimi being proprietary is fine"). ChatGPT asks for confirmation
   that the _approved requirement_ allows it. That is a question for the supervisor, not for us.
   - **DECIDED 2026-12-17 (Kinan): keep the text, don't ask.** Requirement 9's paragraph in 3.2
     stays as it is: the open-source requirement covers the installed host stack, and Kimi is an
     external evaluation service.
9. **Kimi's selection reasons (ChatGPT item 2).** The draft gives Kimi's observed tool use and the
   budget as the reasons. Confirm that these were the team's real reasons, and don't claim it
   beats other models. This merges with decision 6, now decided: the stated reason is fewer
   refusals than other models (supervisor, 2026-12-17).
10. **What the abstract and Chapter 4 may claim (ChatGPT item 1).** ChatGPT's figures are
    **stale**: "365 of 373 ran, 8 closed after design changes, one security case covered only one
    of two outcomes" comes from the old repository Chapter 4 draft. Since then, every row has run:
    T47 373/373, T89 27/27 (1.1 on a fresh install) and OWASP 37/37, all as of 2026-12-15
    (`docs-notes/T47-RESULTS-SECTION6.md`, `docs-notes/OWASP-RESULTS.md`). When the abstract and
    Chapter 4 are written (deferred), use the new counts, and say which rows passed only after a
    design change. Find the one-of-two-outcomes security case before claiming full coverage.

11. **Second email, point 10: outbound messaging (OPEN, needs Kinan's choice).** The supervisor
    asks how the system stops an agent leaking data through outbound messages, and whether there
    are recipient restrictions, content validation or user approval. If not, he wants it stated as a
    constraint. Today the outbound-messaging tools (`message`, `conversations_send`,
    `conversations_turn`, `sessions_send`, `heartbeat_respond`) are excluded from rule evaluation:
    they run and are recorded as `ungoverned` (Appendix table `tab:gov-ungoverned`). This is the
    old **D13**, which Kinan closed on 2026-10-11 as option B ("leave it as is"). Its option A was a
    per-agent switch for the group, off by default. Options now: (A) govern it, with recipient rules
    (channel + target) and unmatched sends escalated for approval in `enforce`, and/or blocking
    messages in which the existing secret detector finds a credential. (B) D13-A's per-agent switch
    only. (C) No code: state it as a constraint. Recommendation: A, recipient rules + approval
    first, because it reuses the gate and escalation; the content check is the smaller second half.
    - **DECIDED 2026-12-17 (Kinan): A, govern outbound messaging.** This reverses D13's option B of
      2026-10-11. Software work: recipient rules (channel + target), unmatched sends escalated for
      approval in `enforce`, and a block on messages carrying a detected secret. Design check
      first: what each of the five tools' parameters name as the recipient. Then the full gates,
      push on Kinan's word, VPS deploy and retest. **Report work afterwards:** move the five tools
      out of the ungoverned table, describe the messaging rules in Chapter 3, update the
      Requirement 3/5 text, and note the results for Chapter 4.
    - **BUILT 2026-12-17 (uncommitted), C179**, by the session "Session chaining on completion",
      while Kinan was away. He said to decide anything that came up on safety, the supervisor's
      email, precedent and judgement, and to document it. The brief asked for each design choice
      to be put to him one at a time; they are listed here instead, decided, each reversible.
      Full reasons in `mg/WORK-LOG-2026-12-17-outbound-messaging.md` §2.
      - **M1 How a recipient is written.** One `command` resource per recipient,
        `message:<action>:<channel>:<target>`, like `voice_call:to:<number>`. An Administrator
        allows a recipient with an ordinary command rule; "Always allow" proposes exactly it. Not
        taken: a fourth resource kind (much larger change to the policy file, UI and verifiers).
      - **M2 The reply needs no rule.** A send naming no destination, or naming the session's own
        conversation, is `message:<action>:source`, allowed by a new shipped baseline rule. T8's
        reason (the reply is the product) still holds. Removing the rule makes every reply asked.
      - **M3 "No destination" is read strictly.** Any routing field (channel, target, account,
        another Gateway) or any field outside the known content fields makes the recipient the
        agent's choice; unknown fields are listed in the resource so the person asked sees them.
      - **M4 Conversation references are looked up** in the agent's conversation registry, so a
        rule names the real channel and target, and one rule covers `message` and the two
        conversation tools.
      - **M5 `sessions_send` is governed** (`message:send:session:…`), no shipped rule.
      - **M6 `heartbeat_respond`** goes to the operator's configured target, allowed by a second
        shipped rule; its text is still checked.
      - **M7 A credential is refused, always**: the ledger's own detector over every text field;
        before any rule, in monitor too, no rule or approval lifts it; recorded against the
        recipient; the text is never quoted back.
      - **M8 The text is not a rule resource**; the person asked sees it (redacted, quoted, 600
        characters) and every other recipient the call would reach.
      - **M9 Every `message` action is judged**, including `broadcast`, `kick`, `ban`,
        `channel-create` (fail closed: one tool, and a read cannot be told from a moderation act).
      - **M10 Existing installations** get the two shipped rules once (policy version 6).
      - **M11 Attachments by file path are judged as file reads** (left open in the morning;
        **built the same afternoon on Kinan's word "do M11"**, after reading the report's Path
        Canonicalization section and the host's media code; log §8):
        - **M11a** every file a `message` call attaches, in every field and spelling the host
          reads one from, is judged as a read through the same gate and path rules as `read`:
          denials first (in monitor too), then the allowances.
        - **M11b** the file is resolved the host's way (its `MEDIA:` prefix, `file://`, its own
          `~`, a relative path from the run's folder or else the agent's workspace), once, and
          the host is handed the canonical path the rules were judged on, so the two cannot
          name different files (the gate's `read` resolver differs from the host's in four
          places, one of them an escape through a link).
        - **M11c** a file no rule covers **refuses** the message rather than asking (T86 D2-A:
          one call, one question, and here it is about the recipient); the message is recorded
          against its recipients as `attachment-refused`. Monitor records and lets it go.
        - **M11d** the host's own media folders (what it generated or received) are judged by
          denials only, and recorded, so "make a chart and send it" still works; agents'
          workspaces and sandboxes are judged in full.
        - **Not judged:** web addresses (open item **M13**, below), `media://` references, inline
          bytes, a plugin's own extra file fields (shown to the person asked, M3), container paths
          in a sandbox (as the report states for a sandbox working folder).
      - **M13 web-address attachments, BUILT 2026-12-17 evening on Kinan's word "do M13".** An
        `http(s)` attachment is judged as a network access by denials only (T94's precedent for a
        page's own requests): the metadata-address core denial and any host or `url` denial
        refuse the message, in monitor too; any other address goes and is recorded
        (`attachment-address`, masked). A redirect the fetch follows is not judged (stated).
      - **M14 a web link carrying a credential is refused. DECIDED 2026-12-18 (Kinan, "yeah do
        it"), BUILT (uncommitted), C184.** Found by the QA session: under M13 a link such as
        `https://files.example.com/r.png?token=…` or `https://admin:pass@intranet/…` was sent,
        because M7's check left attachment fields out, so "a credential is never sent" did not
        hold for links. Now an attached address in which the ledger's detector finds a
        credential refuses the message, as M7 does for the text (before any rule, both
        postures). Options put to him: (1) refuse links carrying a token (recommended, chosen);
        (2) also refuse links to sites no rule allows (closes deliberate leaks, but blocks most
        image links). **Accepted by that choice:** data hidden under a parameter name the
        detector does not recognise (`?d=…`), sent to a site no denial names, still goes.
      - **QA of all work since the OWASP controls (2026-12-17/18, session "QA since OWASP",
        `mg/QA-2026-12-17-SINCE-OWASP.md`).** Two defects in this work, fixed (uncommitted):
        **462 / C180**, a `threadId` chose the destination (on Discord any channel, which a
        thread id is) but was read as content, so the send was judged as the reply and allowed;
        a thread other than the turn's own is now a recipient, judged. **465 / C183**, see §5
        item 4 (C176). Everything else in C179, M11 and M13 held in review, 29 mutation checks
        and live tests.
      - **Accepted limitations (Kinan, 2026-12-17: only M13 needed fixing; the rest go in the
        report as limitations):** a plugin's own extra file field is not judged as a file (it
        is shown to the person asked, as any unknown field); a credential the detector does not
        recognise, and inline bytes, can pass; a sandbox's container path is judged as a
        Gateway-host path; a recipient is matched as written (a different spelling is asked,
        never allowed); and (2026-12-18, with M14) data hidden in a link under a parameter name
        the detector does not recognise, to a site no denial names. Left out of the report:
        `media://` references (the host's own store) and passing the turn's source route to the
        gate (usability only).
      - **M12 (consequence).** A scheduled job that posts to a named channel now needs a
        recipient rule, or it waits for an answer and is refused on the timeout. Before
        deploying, allow the channels scheduled jobs post to. Replies are unaffected.

## 5. Software changes, in the order to do them

0. **Govern outbound messaging** (decision 11, chosen 2026-12-17). Order against D6-A is still to be set.
   - **Handed over 2026-12-17 (Kinan's word)** to the session "Session chaining on completion",
     with `HANDOFF-2026-12-17-RESULTS.md` and this file.
   - **DONE 2026-12-17 (uncommitted), C179.** Recipient rules, approval for an unlisted
     recipient (with the text shown), a detected credential refused, the reply to the source
     conversation free. Decisions M1–M12 in §4 item 11.
   - **M11 DONE 2026-12-17 afternoon (uncommitted), on Kinan's word "do M11", added to C179.**
     Every file a message attaches is judged as a read (resolved the host's way, the host handed
     the path judged), a denial or an unlisted file refuses the message, the host's own media
     folders by denials only, the approval card lists the files. Read first: the report's Path
     Canonicalization and System Security sections and the host's media code (log §8.1: the gate's
     `read` resolver differs from the host's in four places). Code checks: 15 new tests, red check
     7 of 9 gate tests fail without it; governance server suites 275 files, 4325 passed, 1 failed
     (the known kill-switch timing flake, 9/9 twice when rerun); full lint gate exit 0; tsgo 0;
     oxfmt 0. Live (log §8.5): 13 attachment cases and 3 C179 regressions, all as designed; two
     defects found and fixed before the end (a workspace file judged from the wrong folder when
     the call carries none; the card did not name the file), the second rechecked live after a
     rebuild; ledger intact (69).
   - **M13 DONE 2026-12-17 evening (uncommitted), on Kinan's word**, added to C179: web-address
     attachments judged by network denials only (log §9). The remaining open items are accepted
     limitations (§4 item 11).
     Code checks: governance server suites 274 files, 4311 passed, 0 failed; tsgo core and both
     core-test configs 0; red check 10 tests fail without the change. Live on the laptop fixture:
     7 cases, all as designed (log §5), and one card defect found and fixed (the message text
     now quoted, rechecked live after a rebuild). Full lint gate: two errors in the new test, fixed,
     then the governance shard and stylelint 0; oxfmt 0. **Waits for:**
     Kinan's (or Mohammad's) word to commit and push; then the VPS deploy and a retest (the same
     cases, plus a real chat channel, which the laptop fixture does not have).
   - **QA 2026-12-17/18 (session "QA since OWASP"):** finding 462 fixed (C180, a thread id is a
     recipient); **M14 built on Kinan's word of 2026-12-18 (C184)**: an attached link carrying a
     credential is refused. Live on a fresh laptop fixture: the reply, the own thread, another
     thread (asked, denied, refused), the credential, `.env` and metadata-address refusals; M14
     results in the QA log. Gates in the QA log (§6, and §8 for M14).
   - **Chapter 3 edits it owes** (drafted in `DOCUMENTATION-UPDATES.md` C179): the five tools
     leave Appendix table `tab:gov-ungoverned`; Requirements 3 and 5 gain a sentence each; the
     Baseline Policy lists the two new rules; a paragraph "Outbound messages" in the gate
     section; Escalation Routing says the text is shown; a new System Security table row.
1. **D6-A: agent creation off the Gateway's event loop** (decision 1). This is the highest value:
   it answers comment 7 and protects Requirement 7.
   - **Profiled 2026-12-17; waits for Kinan's choice of how** (options in §4 item 1).
   - **DONE 2026-12-17 (uncommitted), C178, alongside it, at Kinan's request:** the please-wait
     window over the dashboard during agent creation (closes when creation finishes or after
     20 s). Unit tests 6/6 (5 fail on HEAD); live on the laptop fixture: closed at 20.02 s on a
     24.7 s first creation, within 14 ms of the return on 12.8 s and 11.6 s creations, 27 ms
     after a refused one; Escape, a click behind it and Tab did not get past it. VPS retest
     owed after deploy.
2. **Kill-switch confirmation** (decision 2), if (b) or (c) is chosen.
3. **Linux append-only** (decision 4): a dashboard warning, or an install step.
4. The **smaller fix candidates** from the 2026-11-09 limitations audit whose limits are still
   stated in the uploaded Chapter 3. Each removes a sentence of limitation:
   - **DONE 2026-12-17 (uncommitted), C172.** OpenClaw's Chat page gets no notice directing an
     escalation to the dashboard (L41, System Security table, "Approvals" row).
   - **DONE 2026-12-17 (uncommitted), C173.** Policy-seal counter kept in memory, so rollback or
     deletion after a restart can go undetected (L4, "Interpreter rules" row). Persisted.
   - **DONE 2026-12-17 (uncommitted), C174.** "Listing through a link can leave the project" (L2,
     "Shell commands" row).
   - **Waits for Kinan (handoff 1e).** A path target replaced after the check (TOCTOU figure).
     Sharing one open file handle between check and use would close it. This one is larger.
   - Checked 2026-12-17: **all three were still real, and all are fixed (uncommitted)**. Masking
     hinted secrets fully (L24, C176), the lagging-checkpoint check (L20, C177), and malformed tool
     calls reaching the ledger (L13, C175). For L13 the loop detector's batch veto, an unknown
     tool, an extension block and a pre-start stop were unrecorded too. Plugin tools from
     elsewhere were already recorded as `ungoverned` (now pinned by a test).
   - **QA 2026-12-17/18 (session "QA since OWASP") on these six:** all six held in review and
     live (C172's notice seen on the Chat page; C173's rollback alert after a real restart; C175's
     unknown-tool entries; C177 by `verify-ledger.mjs`). Two were incomplete and are now fixed
     (uncommitted): **C181 (finding 463)**, the shipped listing rule still allowed `ls -RL`, which
     recurses through links out of the project; **C183 (finding 465)**, prompt entries and the
     recorded intent kept ten characters of a long secret, because their callers masked with the
     hint before the ledger did. And one more Chat-page gap: **C182 (finding 464)**, `/redirect`,
     an accepted suggestion and a voice consult ran a turn past the Chat gate's checks (a locked
     agent answered `/redirect`). None changes a behaviour that passed in Mohammad's runs.

   **Chapter 3 edits these owe** (drafted in `DOCUMENTATION-UPDATES.md` §3.18, for Kinan to
   apply in Overleaf):
   - C172: Escalation Routing, "OpenClaw's Chat page receives no channel notice." (l.2038); the
     System Security table's Approvals row, "OpenClaw's own Chat page receives no notice
     directing it to the dashboard." (l.2540).
   - C173: the Interpreter rules row, "After a restart, the Gateway may fail to detect deletion
     or rollback…" (l.2525); the interpreter paragraph's "highest value seen by the current
     Gateway process" (l.2630).
   - C174: Baseline Policy rule 3, "A link in the argument can still point outside the
     project."; the Shell commands row, "Listing through a link can leave the project."
     (l.2553).
   - C175: Requirement 5's paragraph in 3.2 (now "partially met") rewritten as met, with the
     definition of an agent action; the Summary's "Requirements 5 and 7 remain partially met"
     becomes Requirement 7 only.
   - C176: Data Sanitization, "A long secret masked with a hint leaves ten of its characters in
     the ledger."
   - C177: Hash Chaining and Verification, "They do not perform the append path's membership
     check for a lagging checkpoint."
   - C178: the System Security table's Kill switch row gains "The dashboard covers its page
     with a waiting window for up to 20 seconds while it does."; the Management Interface
     section gains one sentence on the waiting window. Neither removes the limitation.
   - C180 (462): C179's "Outbound messages" paragraph gains "A thread other than the one the
     request came from counts as another destination."
   - C181 (463): C174's replacement sentence gains "…or to a recursive listing that follows
     links."
   - C182 (464): OpenClaw's Chat Page (3.5.5.2) says a message is held to the same checks
     "however it is sent (a message, a redirect, an accepted suggestion or a voice consult)".
   - C183 (465): none beyond C176 (its sentence is now true of every ledger field); a residual
     for the limits list: an attachment's declared file name keeps the log hint.
   - C184 (M14): C179's "Outbound messages" paragraph and System Security row, as amended in
     `DOCUMENTATION-UPDATES.md`.
   - D6-A (below, when built): the Requirement 7 paragraph, the Kill Switch section and the
     System Security table's Kill switch row ("Agent creation can block the Gateway, including
     the stop route.").

5. Open items not from the email:
   - The OWASP SC-1/SC-2 dependency updates, which need downloads and Kinan's word.
   - Findings Y and H/Q, which Mohammad set aside.
   - A separate operating-system account for tools (Chapter 5 future work, large).
6. After any of the above: run the gates, commit and push on Kinan's or Mohammad's word, deploy on
   the VPS, and retest. Re-measure the kill switch, including a stop pressed while an agent is
   being created. Then update Chapter 3 (Req 7 paragraph, Kill Switch section, the System
   Security table's Kill switch row, Summary). **Note the new numbers for Chapter 4 and the
   abstract** (deferred, per Kinan's standing note).

## 6. ChatGPT's two files, compared with this list

**`Implementation-decisions-and-limitations.md`** (8 items, "no software change is assumed"):

| ChatGPT item              | Its position                                                                                                                                  | Here                                                                                                       |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 1 Abstract claims         | Use Ch4 results: 365 of 373 ran, 8 closed, don't count them as passes                                                                         | Decision 10. Its counts are stale (all 373 run since 12-15)                                                |
| 2 Fork and Kimi           | Fork over plugin. Sandbox complementary. Confirm Kimi reasons                                                                                 | Decisions 6 and 9                                                                                          |
| 3 Req 5                   | Partially met. Full coverage needs evidence or an approved requirement change                                                                 | Decision 3 (same)                                                                                          |
| 4 Req 7                   | Keep the 1 s target. 9/9 dispatched under 1 s, 7/9 confirmed. Partially met                                                                   | Decision 2, plus option (c), which changes the software                                                    |
| 5 Agent creation blocking | Disclosed as a limitation, no runtime fix. The alternative is separating the blocking work and measuring end to end under concurrent creation | Decision 1: recommend the fix (D6-A, already decided 2026-10-12). Its retest matches ChatGPT's alternative |
| 6 Linux append-only       | Decide on a manual attribute and on rotation. Windows permissions don't count for Linux                                                       | Decision 4                                                                                                 |
| 7 Req 9 boundary          | Ubuntu is the target. Windows is for development. Kimi is external. Confirm the requirement allows this                                       | Decisions 5 and 8                                                                                          |
| 8 Unverified literature   | Keep the DevSecOps replacement and the CaMeLs consolidation                                                                                   | Decision 7                                                                                                 |
| Evidence boundaries       | Upload lacked Ch4 source, images and bibliography, so it used the repo's Ch4 draft, earlier graphics and a reconstructed bibliography         | Reconstruction noted in decision 7. The Ch4 draft is ours (`docs-notes/report/ch4-draft.tex`)              |

**`Supervisor-comment-audit.md`**: every comment marked implemented, on its 111-page PDF. Points to
keep:

- Point 3: Section 3.6 shrank about 21% (10,659 to 8,397 words without figures or tables). It is
  still about 34 printed pages, and "some field limits and identifiers remain". Whether that is
  short enough is the supervisor's call. More shortening may be asked for.
- Point 4: the four small figures were redrawn as vertical stacks, and all 39 captions match the List of
  Figures. Not checked by printing.
- Point 6: "a administrative" was already grammatical (the table moved to B.3), and "a
  OpenClaw's" was fixed.
- Point 9: checked the records and links, **not an author-by-author review** (decision 7).
- Its numbers refer to the 111-page build. The later 113-page "clarified" build and the merged
  project (the zip uploaded today) came after the audit, so the audit does not cover them.

## 7. Writing-only comments (no software)

G1 abstract (deferred), G2, 3.3 (shortening), 3.4 (figure sizes and List of Figures), 3.5
(citations), 3.6 (terms and typos) and the Chapter 4 figure explanations (deferred with
Chapter 4). ChatGPT reports these done. Section 3 above confirms the parts that can be checked
in the source. Figure sizes and List of Figures entries need a compiled PDF to confirm.
