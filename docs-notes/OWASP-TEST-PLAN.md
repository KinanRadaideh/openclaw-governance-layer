# OWASP security controls: the by-hand test plan

**Written 2026-12-12.** It covers the OWASP Secure Coding Practices work (the five batches in
`docs-notes/report/OWASP-SCP-GAP-ANALYSIS.md` §B–§E): passwords, sign-in and accounts, sessions,
two-factor sign-in, and the request and upload guards. Automated checks already passed (162
live probes, the unit suites, a browser pass by Claude). These rows check what only a person on
the real VPS can show: a real phone app, real browsers through the tunnel, and whether the
wording makes sense to someone who did not write it. Same form as `T47-TEST-PLAN.md` and
`T89-TEST-PLAN.md`. Results go in `docs-notes/OWASP-RESULTS.md`, one row per test, written as
soon as the test is done: what actually happened, the exact wording, and a screenshot of every
notice.

## 0. Before you start

### Setup (on the VPS, in an SSH session)

1. **Update the VPS** to the commit that carries this work (the usual update), then check that
   `cd /opt/openclaw-governance && git log -1 --oneline` names it or something newer.
2. **Shorten the idle limit to 2 minutes**, or §3 takes half an hour per row:

   ```bash
   systemctl --user edit openclaw-gateway.service
   ```

   Add these two lines, save and close:

   ```ini
   [Service]
   Environment=OPENCLAW_GOVERNANCE_SESSION_IDLE_MINUTES=2
   ```

   then `systemctl --user restart openclaw-gateway.service`. Row 5.5 removes it again.
   **While it is 2 minutes, every page left alone for 2 minutes signs out.** That is expected.

3. **Two throwaway accounts.** As Root, create **SecTest1** and **SecTest2**, both User tier.
   Use them for every row that locks, disables or resets an account, never a real one.
4. **Browser profiles** (not private windows): one for Root, one for SecTest1, one for SecTest2.
   Each signed in through the SSH tunnel as usual.
5. **A phone with an authenticator app** (Google Authenticator, Microsoft Authenticator or
   similar), for §4 only.

**Know before you start:** everyone on the tunnel reaches the server as the same address
(127.0.0.1). After ten failed sign-ins from anyone in 15 minutes, **every** sign-in waits up to
5 seconds. That is by design (it slows guessing, it never locks), so a slow sign-in after §2 is
not a defect.

## 1. Passwords

| #   | Do this                                                                                                                                                                                                                                                        | Expect                                                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1.1 | As **SecTest1**: **Your password** → change it, trying in turn `password123`, `SecTest1abc`, `aaaaaaaa`, `12345678`                                                                                                                                            | Each is refused with a reason a person can understand (common password, contains the account name, repeated character, a run). Write down each message |
| 1.2 | Sign SecTest1 in on a **second** profile too. On the first, change to a good new password                                                                                                                                                                      | **"Password changed. 1 other session(s) of this account were signed out."** The second profile's next click returns it to sign-in                      |
| 1.3 | Change SecTest1's password back to the one before                                                                                                                                                                                                              | Refused: one of the last five passwords                                                                                                                |
| 1.4 | As **Root**: reset SecTest1's password                                                                                                                                                                                                                         | Root's account list shows **"temporary password not yet replaced"** on SecTest1                                                                        |
| 1.5 | Sign in as SecTest1 with the temporary password. Then open the **Chat page**                                                                                                                                                                                   | Only **"Choose a new password"** is shown, with a **Sign out** button. The Chat page refuses to work until the password is changed                     |
| 1.6 | SecTest1 chooses a new password                                                                                                                                                                                                                                | The whole page comes back and the Chat page works. Root's list no longer says "temporary password"                                                     |
| 1.7 | As **Root**, at least 11 minutes after Root signed in: create an account (say SecTest3). Keep using Root's page meanwhile (a click at least once a minute, or do other rows as Root), or the 2-minute idle limit signs Root out and the 10 minutes start again | A **"Confirm with your password"** dialog first. Give a wrong password: **"Your password is incorrect."** Then the right one: the account is created   |
| 1.8 | Straight after 1.7, as Root: create another account, and also add and remove a rule                                                                                                                                                                            | **No** password dialog: the confirmation lasts 10 minutes, and ordinary changes such as rules never ask                                                |

## 2. Sign-in and accounts

| #   | Do this                                                                                                                                     | Expect                                                                                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2.1 | Sign out SecTest2. Sign in with a wrong password twice, then the right one                                                                  | A notice: **"Your previous sign-in was …"** and **"2 failed sign-in attempt(s) on this account since then …"**, with **Dismiss**                                                                       |
| 2.2 | Sign out SecTest2. Five wrong passwords in a row, then the **right** one                                                                    | After the fifth: **"Too many failed login attempts. Try again in 15 minutes."** The right password is refused too while locked                                                                         |
| 2.3 | In the SSH session: `systemctl --user restart openclaw-gateway.service`, wait for it to come back, then try SecTest2's right password again | **Still locked**, with fewer minutes left. The lock survives a restart                                                                                                                                 |
| 2.4 | As **Root**: look at the account list                                                                                                       | Each account shows **"last signed in …"** or **"never signed in"** (SecTest3 from 1.7). ("Unused for over 90 days" cannot be shown in a test: write N/A)                                               |
| 2.5 | Sign SecTest1 in. As Root, press **Disable** on SecTest1 and confirm                                                                        | SecTest1's page returns to sign-in at its next click. Signing in with the right password: **"This account is disabled. Ask Root to enable it."** With a wrong password: just **"Invalid credentials"** |
| 2.6 | As Root: **Enable** SecTest1. Sign SecTest1 in                                                                                              | Signs in normally. In the audit ledger: a `governance.account.disable` and a `governance.account.enable` entry, both under Root                                                                        |
| 2.7 | As Root: look for Disable on Root's **own** row                                                                                             | No way to disable Root, or a refusal if tried                                                                                                                                                          |

## 3. Sessions

| #   | Do this                                                                                                                                          | Expect                                                                                                                                                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 3.1 | Sign SecTest1 in on the Governance page and leave it untouched for 3 minutes. Then click anything                                                | Back at sign-in, with **"Your session ended (after 30 minutes without activity, …"**. **Known:** it says 30 minutes even though the test limit is 2; write down the wording anyway, and whether a non-expert would be confused by it |
| 3.2 | Sign in again and keep clicking around the page (switch sections, scroll) for 4 minutes                                                          | Still signed in: activity keeps the session alive                                                                                                                                                                                    |
| 3.3 | Sign SecTest1 in on profile A, then on profile B. Go back to A and click                                                                         | A returns to sign-in: a new sign-in ends the account's other sessions                                                                                                                                                                |
| 3.4 | Open the **Chat page** as SecTest1                                                                                                               | The header shows **"Governance: SecTest1 (…)"** with its tier in brackets, with **Sign out**                                                                                                                                         |
| 3.5 | Press that **Sign out**                                                                                                                          | The Chat page says to sign in to Governance first, and the Governance page is signed out too                                                                                                                                         |
| 3.6 | **Typing a long message on the Chat page:** sign in, open the Chat page, and type slowly into the box (without sending) for 3 minutes. Then send | **Known:** on the Chat page only a sent message counts as activity, so the session may have ended. Write down exactly what happens to the typed message. This decides whether typing should count                                    |
| 3.7 | As Root: Audit ledger, filter for sign-in events                                                                                                 | `governance.auth.session-rejected` entries for the ended sessions of 3.1 and 3.3                                                                                                                                                     |

## 4. Two-factor sign-in (needs the phone)

Do this section with **SecTest2** after its lock from 2.2 has run out (or after Root resets it).

| #   | Do this                                                                                           | Expect                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 4.1 | As SecTest2: **Two-factor sign-in** → **Turn on**                                                 | A password dialog first. Then a secret and an `otpauth://` address, with instructions                                           |
| 4.2 | Add the secret to the phone app by typing it in. Enter a **wrong** code (`000000`)                | Refused. Two-factor stays **Off**                                                                                               |
| 4.3 | Enter the code the app shows                                                                      | **"Two-factor sign-in is on."** In the ledger (as Root): "two-factor sign-in turned on" under SecTest2                          |
| 4.4 | Sign out. Sign in with SecTest2's password                                                        | An **"Authenticator code"** dialog after the password. The app's current code signs in                                          |
| 4.5 | Sign out and sign in again at once, typing the **same** code before the app shows a new one       | **"The authenticator code is incorrect or has already been used."** The next code from the app works                            |
| 4.6 | As Root: the account list                                                                         | SecTest2 shows **"two-factor sign-in on"** and a **Turn off two-factor** button                                                 |
| 4.7 | As Root: press **Turn off two-factor** on SecTest2 and confirm (a password dialog may come first) | SecTest2 now signs in with the password alone. Ledger: "two-factor sign-in turned off for account SecTest2 by Root"             |
| 4.8 | As SecTest2: turn two-factor on again (4.1–4.3), then **Turn off** yourself                       | Password dialog, then **Off**. Ledger: "two-factor sign-in turned off" under SecTest2                                           |
| 4.9 | Turn it on once more. Sign out, give the right password and **five wrong codes**                  | Locked like five wrong passwords: **"Too many failed login attempts. …"**. (Do this last: SecTest2 stays locked for 15 minutes) |

## 5. Uploads, requests and clean-up

| #   | Do this                                                                                                                                                                                                                                               | Expect                                                                                                                                                             |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 5.1 | On the Chat page as SecTest1: attach a Windows program (any small `.exe` already on your laptop)                                                                                                                                                      | Refused: **"This kind of file is not accepted (an executable program). Attach text, images (PNG, JPEG, GIF, WebP), PDFs or ZIP-based documents."** Nothing is sent |
| 5.2 | Attach a PNG, a PDF and a `.txt` file in Arabic                                                                                                                                                                                                       | All three accepted as before                                                                                                                                       |
| 5.3 | In the SSH session: `curl -s -i -X POST -H "Origin: https://example.com" -H "Content-Type: application/json" -d '{}' http://127.0.0.1:18789/control-ui/governance/session/activity`                                                                   | **403**, **"A governance change from another site was refused."** (another website cannot make changes through a signed-in browser)                                |
| 5.4 | `curl -s -i -X POST -H "Content-Type: text/plain" -d 'x' http://127.0.0.1:18789/control-ui/governance/session/activity`                                                                                                                               | **415**, **"A governance request body must be sent as application/json."**                                                                                         |
| 5.5 | Source maps: `A=$(curl -s http://127.0.0.1:18789/ \| grep -o 'assets/[^"]*\.js' \| head -1); echo $A; curl -s -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:18789/$A"; curl -s -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:18789/$A.map"` | A file name, then **200** (the page's code is served) and **404** (its source map is not). If the first line is empty, write that down                             |
| 5.6 | **Clean-up.** `systemctl --user revert openclaw-gateway.service` (removes the 2-minute limit), then `systemctl --user restart openclaw-gateway.service`. As Root: delete SecTest1, SecTest2 and SecTest3                                              | Idle limit back to 30 minutes. The test accounts are gone                                                                                                          |

## 6. Not in this plan

- **HTTPS-only cookies:** the VPS is reached through an SSH tunnel over plain HTTP, so the
  `Secure` cookie flag cannot show; it was tested over TLS on the test harness.
- **"Unused for over 90 days"** on Root's list: needs 90 days.
- **Password spraying report** (`governance.auth.spray-suspected`): §2 and §4 may trigger it,
  since everyone shares 127.0.0.1. If Root sees one in the ledger, record it; it is not a defect.
- **Dependency updates** (SC-1, SC-2): not made; they wait for a decision.
