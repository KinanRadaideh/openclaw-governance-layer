# T47 by-hand test: results so far (Root, sections 1.1 to 1.7)

Raw material for Chapter 4. Source: the T47 walk-through of 2026-11-22, Kinan signed in as Root
on the VPS build `88f9298` (OpenClaw 2026.8.1). Plan: `docs-notes/T47-TEST-PLAN.md`.
The Google Sheet is the master record; this file is a readable summary of it.

**How far it got:** 1.1 to 1.7 complete (every row reported as passing). 1.8 (organisation
deletion) is deliberately last. Sections 2 to 6 not yet run.

**Honesty note.** Each row was reported by Kinan as "passed"/"success", usually with
screenshots. Exact refusal wording is in the screenshots and the sheet, not copied here, except
where quoted from the plan or seen on screen. Items marked **[check]** were not confirmed.
Two rows (1.7.1, 1.7.2) were first called passed too early from older screenshots; Kinan
challenged this, they were re-run properly, and then passed. They are counted as passed only
from the re-run.

## Test set-up used

- Accounts: one Root, two Administrators (`admin1`, `admin2`), one User (`User1`, answering to
  `admin2`, holding `agent3`), plus spare accounts created and deleted in 1.2.
- Escalation timeout set to 30 s at the start.
- Two separate "doors" in play: the governance dashboard (named accounts, cookie
  `oc_gov_session`) and the main OpenClaw chat (Gateway token, no governance account).

## Results by section

### 1.1 Identity and the page (6 rows): all passed

Sign-in form shown with the title Governance; wrong password refused without revealing whether
the account exists; five-failure lockout; Identity panel names the account and tier; section
list matches the page; sign-out then Back shows no stale data.

### 1.2 Accounts (17 rows): all passed

- Second Root refused in the UI (role picker has no root) and by the server over `curl` (400,
  message says only one Root).
- User with no Administrator chosen: Create stays disabled with a hint.
- Role change asks for confirmation first; Root's own row says it cannot be changed; own
  account delete refused with an explanation; spare account delete confirmed and removed.
- `GET /control-ui/governance/users` as Root matched the screen. As an Administrator it was
  refused (1.2.12, checked with `admin2`).
- Sign-out and sign-in in the same tab cleared the session's data (1.2.16, before/after
  screenshots; the agent selection had to be re-picked).
- Root-owned agent creation accepted; picker names Root as owner; Root absent from the
  "answers to" picker.

### 1.3 Withholding rule authoring (6 rows): all passed

Tested with Root and User1 side by side. After Root pressed Withhold rule editing, User1's
page lost the add-rule form, the folder-grant form and Remove, without a reload. Stopping an
agent and submitting a rule request still worked. Granting it back restored the forms.
Setup confound caught: User1 had lost the `agent3` assignment, which hides the form by itself;
the assignment was restored before the test so the result is clean.

### 1.4 Shipped rules and the split core tier (7 rows): all passed

Core rules listed first, then baseline, then Root's own. Switch off is offered on some core
denials and replaced by "Cannot be switched off" on the self-protecting ones. Switching off the
privilege-escalation denial needed a confirmation, made the deployment check
`deployment.core_rules_intact` fail naming the rule, and Switch on restored it.

### 1.5 Policy settings above the User tier (5 rows): all passed

- Timeout of 30 s accepted; 2 s refused with the 5 s to 24 h range stated.
- Per-account ask override accepted and shown after reload; one for a non-existent account
  gave a warning, not a refusal; Clear returned it to the default.

### 1.6 Codex backend (7 rows): all passed

Row text, the long "why off by default" text, confirmation naming the enforcement gap, Cancel
left the switch off, enabling recorded against Root in the ledger, path denials carried the
Codex search caveat, and disabling showed the different warning.

### 1.7 Deployment report (4 rows): all passed

Checks for listener, authentication, file permissions, ledger key, tunnel route, "Governance is
enforcing", and the three ledger rows were present. Failing rows named their remedy. Setting
the ledger key to `chmod 644` turned the files-permission check red and it went green again
after `chmod 600`.

## Observations worth a sentence in Chapter 4

1. **No confirmation on safe-direction controls.** Release (lockdown), Switch on, Disallow
   Codex, Clear override, Reject / Approve of a rule request, and Withhold / Allow rule editing
   all act at once. This is by design (the code comments say whoever may stop an agent may
   restart it); confirmation is kept for the dangerous direction (lock, Switch off, Allow Codex,
   role change, delete). Kinan confirmed no confirmation appeared in each case.
2. **Set timeout button.** Disabled until the box is edited; with the value already 30, nothing
   could be set until the text was changed. Typing 30 again after changing it worked. Re-saving
   the same value also writes a no-op ledger entry.
3. **Ledger vocabulary differs from the UI.** The ledger says `off` / `on-miss`; the dashboard
   says Deny / Ask a human.
4. **Codex enable took about 78 s** with controls disabled meanwhile. Kinan could scroll but
   some buttons were off. Whether any "working" message was shown was not confirmed. **[check]**
5. **Administrator approvals on a Root-owned agent.** An Administrator receives approval prompts
   for agents Root owns, because Administrators have unlimited agent scope
   (`canManageAgent`/`canViewAgent` in `src/governance/permissions.ts`).
6. **Main chat is a separate door.** A Viewer typing in the main chat reaches an agent with no
   governance account; the ledger records it as `host-prompt` ("no governance account"). This
   was first misread as a Viewer failure, then confirmed as the documented behaviour.
7. **Deployment report warnings on this installation:** ledger key and trusted-proxies
   warnings. These are findings about this VPS set-up, not defects in the checks.
8. **Whether the 1.5.2 error banner was visible without scrolling** was not recorded. **[check]**

## Plan and document corrections noticed (not yet applied)

- Plan row 1.6.6: the Codex caveat appears only when Codex is enabled **and at least one agent
  is permitted on it** (`codexSearchCaveatApplies` in `panels/policy-panels.ts`).
- `docs-notes/BASELINE-RULES.md` says eight core rules; the dashboard shows ten.

## Process notes (method, for the methodology paragraph)

- One tester drove each row while a second reader (Claude) explained the expectation and
  checked the result against the code; a result was only counted after the tester ran it.
- Cross-session checks (1.3) used two windows signed in as different accounts.
- Server-side checks used `curl` with the Gateway token plus a governance login cookie.
  Pitfall met: `openclaw config get` returns the redacted placeholder
  `__OPENCLAW_REDACTED__`; the real token comes from `openclaw dashboard`.

## Still to run

2 Administrator (56 rows, Mohammad), 3 User (44, Malek), 4 Viewer (8), 5 Together (8),
6 to 6h (91), then 1.8 organisation deletion last. 2.1 is written up and about to start.
