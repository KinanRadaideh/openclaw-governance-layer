# T89: a ledger key taken once must not be useful for ever

(Decisions D1–D17. Built 2026-11-12.)

Kinan, 2026-11-12, after a conversation that went from "make the key unreadable even by the
server owner" to key rotation, to signatures on top of the HMAC chain, to a rotation that needs
no key written down at install time: "The entire previous chat is here, discussing how to do
T89. understand it, design/plan it, build it, test it (including live tests), then document it
for inclusion later into ch3." During the build he added the answer to "what would be lost or
changed with this approach" and asked that each point in it be solved where it is a problem, and
that verification be shown to work. Backlog row: `mg/REMAINING-WORK.md` §"T89". Record of the
work: `mg/WORK-LOG-2026-11-12.md`.

## 1. What the code did (verified 2026-11-12, before any change)

- One key, for ever. `ledger-key.ts` creates 32 random bytes in `ledger.key` (mode 0600) on first
  use, or takes `OPENCLAW_GOVERNANCE_LEDGER_KEY`. Every use is HMAC-SHA256: each ledger entry's
  seal (`audit-ledger.ts`, the seal covers `prevHash`, so the head commits to every entry before
  it), the policy seal, the witness receipt, the alerts' own seals, secret fingerprints.
- Whoever copies that key once (a backup, a disk image, a few minutes on the host) can rewrite
  any entry and reseal the chain from there to the end. `verifyLedgerChain` and
  `scripts/verify-ledger.mjs` then both answer "intact", because both recompute the same HMAC.
- What already stood outside the key: the checkpoint file (same machine), and the browser
  witness of T73 (a receipt for the last head a dashboard saw). The receipt is an HMAC under the
  same key, so the key's holder can mint receipts, and a browser holding a receipt from a
  rebuilt installation with a new key is answered `unverifiable` and silently starts again.

## 2. The question T89 first asked, and its answer

"Unreadable by everyone, the server owner included, yet usable" cannot be had from software on
one machine. An HMAC is computed from the key's bytes, those bytes are in the process's memory,
and the host's administrator can read that memory. The options that do keep the bytes away from
the administrator move them somewhere the administrator cannot open:

| Option                                             | Who can extract the key                 | Who can still use it to seal a forged history | Fit                                                                    |
| -------------------------------------------------- | --------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------- |
| Key file, as today                                 | the Gateway account, root, any backup   | the same                                      | in place                                                               |
| Encrypted at rest, kernel keyring, `systemd-creds` | root at run time                        | the same                                      | rejected: protects a stolen disk, not a running host                   |
| Separate signing service under its own OS user     | root                                    | the Gateway account (by asking), root         | not built; stops a compromised Gateway reading the key, not root       |
| TPM 2.0 non-exportable HMAC key                    | nobody (a vTPM: the hypervisor's owner) | anyone who can ask the TPM: root, the Gateway | the VPS has no real TPM; rejected for now                              |
| Self-hosted OpenBao Transit on a second server     | that server's root                      | anyone who can call it from the Gateway host  | allowed by scope; adds a network dependency to every append; not built |

Two things follow, and they shaped the build. First, every option leaves a row of people who can
**use** the key, and using it is enough to seal a forgery: non-extractable is not non-forgeable.
Second, the damage of the plain key file is that a single copy is useful **for ever**. Kinan's
next question, "can the key change periodically so that an attacker, if they take it, it isn't
useful forever", is the part that can be answered on one machine with no third party, and it is
what was built. Protecting the key from extraction (the table's lower rows) stays open in T89.

Sources (cited from memory in the planning conversation; check each before the report quotes
it): Bellare and Yee, "Forward-Security in Private-Key Cryptography", CT-RSA 2003; Schneier and
Kelsey, "Secure Audit Logs to Support Computer Forensics", ACM TISSEC 2(2), 1999; Ma and Tsudik,
"A New Approach to Secure Logging", ACM TOS 5(1), 2009; Crosby and Wallach, "Efficient Data
Structures for Tamper-Evident Logging", USENIX Security 2009; RFC 6962 (Certificate
Transparency, signed tree heads); RFC 8032 (Ed25519); RFC 4251 §4.1 (SSH host keys, trust on
first use); OpenBao Transit documentation (`openbao.org/docs/secrets/transit/`).

## 3. What was built, in one paragraph

The HMAC chain is untouched. On top of it the installation keeps a **signing period** (a day by
default), each with its own Ed25519 key pair. When a period ends the server signs, for every
organisation's ledger and the installation's, "this ledger had reached entry N with fingerprint
H" (a _closing statement_); signs the next period's public key with the old private key (the
_handover_); and destroys the old private key. Public keys and statements are plain files that
anyone may check. A history rewritten later, even with the HMAC key and the current private key,
contradicts the statement an ended period signed, and no key exists any more that could sign a
replacement. So that a signing history rebuilt from nothing cannot pass, two checkers that live
outside the server's files each remember the newest signing key they have seen and hold the
server to an unbroken run of handovers from it: every dashboard browser, and
`scripts/verify-ledger.mjs`, which is the one a full-control attacker cannot replace.

## 4. Decisions

**D1. Signatures are added on top; the HMAC chain does not change.** No ledger format change, no
migration, no change to the policy seal, the receipts or the fingerprints. One signature per
ledger per period covers the whole history up to that head, because each seal covers the one
before it. The alternatives (sign every entry; replace HMAC by signatures) cost a new format and
a switch-over point and protect nothing more.

**D2. Ed25519, a new pair per period, the old private key destroyed at the handover.** Forward
security: a private key stolen today cannot sign for a period that has ended. Public keys never
need to be secret or deleted, so verification needs no secret at all
(`ledger-signing-verify.ts` reads neither the ledger key nor a private key).

**D3. One lineage for the installation; closing statements per ledger.** The lineage
(`ledger-signing/lineage.jsonl`) is installation-wide for the reason the ledger key is: one
history of keys, stated once, which every browser of every organisation remembers. Each ledger's
closing statements sit beside it as `audit-ledger.jsonl.signed-heads`, a name an organisation's
deletion already retains and the ledger never reads as an archive segment.

**D4. A period is one day; `OPENCLAW_GOVERNANCE_LEDGER_SIGNING_PERIOD_MINUTES` changes it.** The
period is the window in which a stolen current key can still re-sign. A day keeps rollovers rare
and the files small (one line per ledger per day); an operator who wants a smaller window sets a
smaller number, at the cost of nothing but those lines.

**D5. Signing is begun by the first dashboard visit, and closed by whatever happens next.** The
first witness exchange begins period 1. After that a period that has run its length is closed
before the next ledger entry is appended, on a dashboard's witness exchange, and before a
verification, whichever comes first. A server that was down catches up on its first append: one
long period, closed late, never a skipped one. Appending never _begins_ signing (so a process
that never serves a dashboard writes no key) and a rollover that fails never costs the entry
that triggered it; the verifier reports a period that has run more than twice its length.

**D6. The rollover's order is its crash safety.** Closing statements first (skipped if already
written, so a rollover that died is resumed, not repeated); then the next key to `next.json`;
then the lineage line that names it; then the old key is overwritten and replaced. The lineage
therefore never names a key nobody holds, and a death before the last step leaves a key that
should be gone, which the next call finishes. Tested by reconstructing that state.

**D7. A signing key that is missing, damaged or not the one the lineage names begins a new
period with no handover, and writes a sealed alert.** Nothing stops; the ledger is still
written. The lineage shows a _break_ at that period. Every organisation's chain receives a
sealed `governance.ledger.signing-key-replaced` alert, shown in the existing integrity banner,
which Root acknowledges with the reason. **This is the recorded procedure for the ordinary
causes** (a restore from a backup that leaves the private key out, a key file lost to a disk
fault): from inside they look the same as a replaced signing history, so the code decides
nothing, states what it found, and Root's acknowledgement is the record. An attacker gains
nothing from the procedure: the alert cannot be removed without cutting the chain, and
acknowledging it is a sealed statement in Root's name that the history changed.

**D8. A break is stated beside the verdict, not as a failure of it.** The signed-history verdict
lists `breaks` separately from `problems`, on the precedent of "intact since N integrity
alerts" (T73): a verdict that read "does not agree" for ever after one legitimate restore would
teach its readers to ignore it. What _is_ a problem: a handover the earlier key did not sign, a
statement not signed by its period's key, a ledger that no longer holds what a period signed
(rewritten, or shortened), a statement that is missing, a period closed twice or out of order.
A signed entry lost inside a gap the ledger itself already recorded is not reported a second time.

**D9. Removing the statements is itself detected.** A rollover writes a statement for every
ledger that exists, the empty ones included, and takes the new period's start time _before_ it
lists them. So every ledger whose first entry is older than the running period's start has a
statement for the period before; none there is reported, as is a hole in the run of periods.

**D10. The browser remembers the key, and checks the handovers itself.** Trust on first use, as
SSH's `known_hosts`: on its first visit the browser keeps the running period's public key; on
every later visit the server sends the lineage from that period to the running one and the
browser verifies each handover's signature with the public keys, and that the head it is handed
is signed by the key the lineage ends at (so a copy of the public records, held by somebody
without the private key, does not pass). Nobody records anything at install time, which is what
Kinan asked for.

**D11. A history that does not continue never replaces the remembered key.** The notice returns
on every visit, to every tier, until the person accepts the change. Accepting is confirmed in a
dialog and **recorded before anything is forgotten**: `integrity/signing-accept` writes a
`governance.ledger.signing-anchor-accept` entry under the account's name, so Root can see who
accepted a changed history and when. If the record cannot be written the remembered key stays.

**D12. The server also checks the remembered key, and only what it can prove becomes an alert.**
With the key the browser keeps the installation's receipt for it (an HMAC under the ledger key
over the period and the key). A receipt that verifies proves this installation once showed that
key, so a lineage naming a different key for that period is written into the chain as a sealed
alert for Root. A receipt that does not verify proves nothing to the server (the ledger key was
replaced too, or the browser knew another installation) and raises nothing, so a signed-in
account cannot fabricate an alert. The browser still shows its own finding.

**D13. The check that counts is the one the server does not supply.** The dashboard's code is
served by the server it checks; whoever controls the server can serve a page without the check.
So the browser's check is stated as what it is: it catches a rewrite by anyone who did not also
replace the dashboard. `scripts/verify-ledger.mjs` imports nothing from the product and runs
against a copy of the governance directory on another machine. It now (a) verifies the lineage
and every closing statement with public keys only, re-implemented and pinned against the
production verifier; (b) remembers the running key on its first run, in a file of its own, and
holds every later run to an unbroken run of handovers from it; (c) remembers each ledger's head
and reports an entry it saw that is gone or changed, which covers the running period that no
signature covers yet. `--accept-signing-history` is the deliberate act, typed by a person.

**D14. What is harmless today stays harmless where it can, and is recorded where it cannot.**

| Event                                                  | What happens                                                                                                            | Why                                                                              |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Deleting and recreating an organisation                | nothing                                                                                                                 | the lineage and the remembered key are the installation's, not an organisation's |
| A copy of the server moved with its files              | nothing                                                                                                                 | the lineage continues                                                            |
| Signing key lost; restore that leaves the key out      | break + sealed alert; Root acknowledges; browsers and the checker ask to accept                                         | D7                                                                               |
| Restore of an older copy, key included                 | the browsers' remembered period is gone: sealed alert (the server can prove it); browsers and the checker ask to accept | D12                                                                              |
| Reinstall, or a new server with new keys               | browsers and the checker ask to accept; the acceptance is recorded in the new ledger                                    | D11                                                                              |
| Private window, cleared site data, another web address | that browser starts again, as a first visit                                                                             | a browser's storage is per address                                               |

**D15. Backups may, and should, leave the private key out.** `ledger-signing/current.json` is the
only secret this feature adds. A backup that holds it gives its holder that period's key back; a
restore without it is D7's path, which costs one acknowledged alert. Stated in the operator
notes (C161).

**D16. Destroying a key is overwriting a file, and is said to be only that.** The file's bytes
are overwritten and synced before it is replaced. A journalling filesystem, an SSD's spare
blocks, a snapshot or a backup taken during the period may still hold it (L60).

**D17. Not built.** Signing at clean shutdown (the next append closes the period; a head signed
at shutdown would need the key destroyed then too, which is a rollover); a time anchor by
sequential work and a TPM endorsement anchor (rejected in the planning conversation: the first
proves only a minimum duration of control, the second needs hardware the VPS lacks and a vendor's
certificate authority); protecting the HMAC key itself from extraction (§2); alerts for the
installation chain's own statements beyond its verdict (L58 stands).

## 5. What it protects against, stated once

| Attacker                                                          | Before                                            | Now                                                                                                                                             |
| ----------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Copies `ledger.key` once (backup, image), acts later from outside | rewrites any history, undetected                  | cannot sign for ended periods: every rewrite of an entry an ended period covered is reported by the dashboard's verdict and the offline checker |
| Copies `ledger.key` and the current signing key once              | the same                                          | can rewrite only entries since the last closed period (at most one period), and a checker that remembers the head reports that too              |
| Controls the server's files, rebuilds everything consistently     | undetected by the server; browsers silently reset | every browser and offline checker that saw the installation before refuses the new lineage                                                      |
| Controls the server and serves a modified dashboard               | undetected                                        | the browsers prove nothing; the offline checker, run elsewhere against a copy, still refuses                                                    |
| Stays in control from the start, before anyone looked             | undetected                                        | undetected: there is no earlier state anybody else remembers                                                                                    |

## 6. Files

- New: `src/governance/ledger-signing.ts` (periods, rollover, recovery),
  `ledger-signing-verify.ts` (the public-key check), `ledger-signing-witness.ts` (the server's
  half of the browser exchange); `ui/src/pages/governance/signing-anchor.ts` (the browser's
  memory and its own check).
- Changed: `audit-ledger.ts` (close a due period before an append; the new alert kind),
  `admin-audit.ts` (two action names), `paths.ts`, `installation-ledger-view.ts` (verdict type),
  `src/gateway/governance-dashboard-integrity.ts` (witness exchange, `integrity/signing-accept`),
  `governance-dashboard-oversight.ts` (`ledger/verify` adds `signing`),
  `scripts/verify-ledger.mjs`; UI `integrity-controller.ts`, `panels/integrity-panel.ts`,
  `panels/oversight-panels.ts`, `api.ts`, `api.ledger.ts`, `en-governance.ts`.
- Tests: `src/governance/ledger-signing.test.ts`, `ledger-signing-script.test.ts`,
  `src/gateway/governance-integrity-routes.test.ts` (added to),
  `ui/src/pages/governance/signing-anchor.test.ts`, `signing-notice.test.ts`.
