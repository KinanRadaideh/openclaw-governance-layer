# T89 and the stop-time breakdown: the by-hand test plan (Mohammad)

**Written 2026-11-30, against `26bc5f364c4`** (pushed). Every row is Mohammad's. It covers what
that push added and the VPS has not run yet: **signing periods on top of the ledger (T89)**,
and **the lock entry's breakdown of the time to a confirmed stop** (`3a1d108296e`, report item
C163). Same form as `T47-TEST-PLAN.md`. Results go in `docs-notes/T89-RESULTS.md`, one row per
test, written as soon as the test is done: what actually happened, the exact wording, and a
screenshot of every notice.

## 0. Before you start

### What is being tested, in one paragraph

Every **signing period** (a day normally, 2 minutes for this test) the server signs a
statement of how far each audit ledger had got, hands over to a new signing key and destroys
the old one. Someone who later steals the ledger's key can still rewrite recent entries, but
not entries an ended period signed: the signatures no longer match. Each browser, and the
checking script, also remembers the newest signing key it has seen, so a history rebuilt from
nothing is noticed. Separately, the emergency kill switch's ledger entry now says **where the
time to a confirmed stop went**.

### Setup (on the VPS, in an SSH session)

1. **Update the VPS** to `26bc5f364c4` or later (the usual update), then check:
   `cd /opt/openclaw-governance && git log -1 --oneline` names `26bc5f364c4` or newer.
2. **Shorten the signing period to 2 minutes**, or §1 takes days:

   ```bash
   systemctl --user edit openclaw-gateway.service
   ```

   In the editor, add these two lines, save and close:

   ```ini
   [Service]
   Environment=OPENCLAW_GOVERNANCE_LEDGER_SIGNING_PERIOD_MINUTES=2
   ```

   then `systemctl --user restart openclaw-gateway.service`. Row 3.9 removes it again.

3. **Four browser profiles** (not private windows: a private window forgets everything, and
   §3 tests what a browser remembers). One each for Root, Admin1, a User and a Viewer. Sign
   in to each once now, through the SSH tunnel as usual.

## 1. Signing periods

| #   | Do this                                                                                                                                                                                            | Expect                                                                                                                                         |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.1 | (Run after T47 1.8, when signing starts again from nothing: on an installation where a period has already ended it cannot show.) Right after the restart, as **Admin1**: Audit ledger → **Verify** | Beside the chain result, a **Signed history** row reading **"Nothing signed yet"**, saying no period has ended yet and which period is running |
| 1.2 | Wait 3 minutes. Add a rule and remove it (this writes the ledger). Verify again                                                                                                                    | **"Agrees"**: "Agrees with what N ended period(s) signed, through entry #…". Write down the entry number                                       |
| 1.3 | Straight away, add and remove two more rules. Verify                                                                                                                                               | Still Agrees, with the **same** "through entry #" as 1.2: the new entries belong to the period still running                                   |
| 1.4 | Wait 3 minutes, add and remove a rule, Verify                                                                                                                                                      | The number of ended periods and the "through entry #" have both gone up                                                                        |
| 1.5 | Close every browser and wait 6 minutes. Then open Admin1, add and remove a rule, Verify                                                                                                            | Agrees. Periods that ended while nobody was signed in were closed at that first action                                                         |
| 1.6 | As the **User**, then the **Viewer**: Verify                                                                                                                                                       | Both see the Signed history row with the same result as Admin1                                                                                 |
| 1.7 | As **Root**: Verify                                                                                                                                                                                | Two signed-history rows: the organisation's, and **"Installation ledger signed history"**, each with its own result                            |

## 2. The checking script (on the VPS, in an SSH session)

All of §2 works on a **copy** of the governance folder, so the real ledger is never touched.

| #   | Do this                                                                                                                                                                                                                 | Expect                                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2.1 | `cd /opt/openclaw-governance && node scripts/verify-ledger.mjs`                                                                                                                                                         | Exit 0 (`echo $?` prints 0). A line `signed history: agrees with what N ended periods signed, through entry #…`. First run: it says it remembered the key |
| 2.2 | Wait 3 minutes, add and remove a rule on the dashboard, run 2.1 again                                                                                                                                                   | Exit 0. The history continues from the key it remembered                                                                                                  |
| 2.3 | Make a copy and check it once, so the checker remembers it: `cp -r ~/.openclaw/governance ~/gov-copy` then `node scripts/verify-ledger.mjs --dir ~/gov-copy --anchor ~/gov-copy-anchor.json`                            | Exit 0, same verdict as 2.1                                                                                                                               |
| 2.4 | Find the organisation folder: `ls ~/gov-copy/groups/` (ignore `installation`). Delete the last 3 lines of its ledger: `sed -i '$d' ~/gov-copy/groups/<folder>/audit-ledger.jsonl`, three times. Run the 2.3 check again | **Exit 1**, saying the history was shortened. Copy every line it prints into the results                                                                  |
| 2.5 | Fresh copy: `rm -rf ~/gov-copy && cp -r ~/.openclaw/governance ~/gov-copy`, then `rm -rf ~/gov-copy/ledger-signing`, then the 2.3 check again                                                                           | **Exit 1**, saying the signing history no longer continues from the key it remembers                                                                      |
| 2.6 | Run the 2.5 check again with `--accept-signing-history` on the end                                                                                                                                                      | Record what it prints and its exit status. Then clean up: `rm -rf ~/gov-copy ~/gov-copy-anchor.json`                                                      |

## 3. A lost signing key, and what each browser remembers (do this LAST: it writes an alert Root must clear)

| #   | Do this                                                                                                                                                                                                                                            | Expect                                                                                                                                                                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3.1 | Sign in once in all four profiles (each browser now remembers the current key). Sign out of all                                                                                                                                                    | —                                                                                                                                                                                                    |
| 3.2 | Pretend a backup was restored without the signing key: `systemctl --user stop openclaw-gateway.service`, then `mv ~/.openclaw/governance/ledger-signing/current.json ~/current.json.moved`, then `systemctl --user start openclaw-gateway.service` | Starts normally                                                                                                                                                                                      |
| 3.3 | As **Admin1**: add and remove a rule, then reload the page                                                                                                                                                                                         | An **integrity alert** at the top saying the signing key of period N could not be used. Admin1 sees it but has **no Acknowledge** button                                                             |
| 3.4 | As Admin1: Verify                                                                                                                                                                                                                                  | Signed history: **"Agrees since 1 break(s)"**, naming the period that started with no handover. **Not** "Does not agree"                                                                             |
| 3.5 | Sign in as the **Viewer**                                                                                                                                                                                                                          | A notice: "This browser remembers this installation's ledger signing key from …", why it no longer fits, "Tell Root before relying on the ledger", and a button **"Trust the history as it is now"** |
| 3.6 | Sign out and in again as the Viewer, pressing nothing                                                                                                                                                                                              | The notice is back                                                                                                                                                                                   |
| 3.7 | Press **Trust the history as it is now**, then **Trust it**                                                                                                                                                                                        | Notice gone. As Admin1, the ledger has a `governance.ledger.signing-anchor-accept` entry **under the Viewer's name**. Viewer signs in again: no notice                                               |
| 3.8 | As **Root**: acknowledge the alert from 3.3, with a reason ("test of a lost signing key, T89 3.2")                                                                                                                                                 | The alert leaves the top of the page for Root and Admin1; the acknowledgement and reason are in the ledger                                                                                           |
| 3.9 | Clean up: `rm ~/current.json.moved` (never put it back), then `systemctl --user edit openclaw-gateway.service`, delete the two lines added in setup, save, and `systemctl --user restart openclaw-gateway.service`                                 | Back to one-day periods. Verify as Admin1: still "Agrees since 1 break(s)"                                                                                                                           |

## 4. Where the stop time went

Two profiles side by side: the **User** prompting, **Admin1** pressing Lock down.

| #   | Do this                                                                                                                                                                                                                                                                                                                                           | Expect                                                                                                                                                                                                                                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4.1 | User, on the governance page's **Talk**: prompt their agent "write a long story, 5000 words. take your time" (the run and closing parts are measured for Talk prompts only; a Chat-page run's entry shows only the policy save, as T47 #2566 did on 12-08). While the text is coming in, Admin1: Emergency kill switch → **Lock down** that agent | The ledger's lock entry reads "…signalled in Xms, confirmed stopped in Yms **(run returned …ms after the signal, …ms closing the stopped turn after that, policy lock saved …ms after the stop)**". Write down all five numbers. (Since finding K, 2026-12-08, the lock is marked in memory before the signal and saved after the stop, so the save is no longer part of "confirmed stopped".) |
| 4.2 | Add up signalled + run returned + closing                                                                                                                                                                                                                                                                                                         | Equals "confirmed stopped in", give or take 1 ms                                                                                                                                                                                                                                                                                                                                               |
| 4.3 | Look at the notice Admin1's page showed for that Lock down                                                                                                                                                                                                                                                                                        | It shows the two times only, **not** the breakdown (the breakdown is in the ledger entry only, by design)                                                                                                                                                                                                                                                                                      |
| 4.4 | Release the agent. Press **Lock down** again with nothing running                                                                                                                                                                                                                                                                                 | The entry has only "(policy lock saved …ms after the stop)": no run or closing parts                                                                                                                                                                                                                                                                                                           |
| 4.5 | Release. User: ask the agent for something no rule allows (e.g. "run `uname -a`"), so it waits at an approval card. While the card waits, Admin1: **Lock down**                                                                                                                                                                                   | Record the full entry. This is the case that took 1,393.8 ms on 11-28 (T47 6c.13); the breakdown shows which part is slow. Release afterwards                                                                                                                                                                                                                                                  |
