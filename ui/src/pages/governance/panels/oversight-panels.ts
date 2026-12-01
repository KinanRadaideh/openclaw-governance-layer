// Read-only oversight panels: the audit ledger, the deployment and network
// report, and the host's resource view.
//
// ## Why this file exists
//
// Extracted from `governance-page.ts` (T16), which was 2,412 code lines. The
// last file in the project over the limit inherited from upstream OpenClaw's
// `.oxlintrc.json`. The grouping is not arbitrary: it is the **same seam the
// HTTP routes were split along on the same day**. `governance-dashboard-oversight.ts`
// serves the ledger, sessions, system and pending-decision reads under one rule
// ("Viewer and above, nothing changes state, every answer filtered"), and this
// file renders what that route returns. The panel that shows a thing and the
// route that serves it now live at the same granularity, which means a reviewer
// asking "who can see the ledger?" reads one route file and one panel file.
//
// ## Why pure functions of explicit props
//
// Every panel here takes what it needs as an argument and reaches into no
// component state. Three reasons, in order of how much they matter:
//
//  1. **The type checker verifies the wiring.** A field the page forgets to
//     pass, or passes with the wrong type, is a compile error rather than an
//     empty region on an operator's screen, which is this project's worst bug
//     class (an outcome that is invisible rather than wrong).
//  2. **A panel can be rendered without a page.** `rule-filter.ts` and
//     `ledger-filter.ts` already set that pattern in this directory, and it is
//     why their logic has always been tested while the component's was not.
//  3. **The dependencies are readable.** `renderSystemSection` takes one
//     argument, and that is the honest statement of what the host resource view
//     depends on. A method reaching into `this` says nothing.
//
// Authorization is deliberately *not* a property of this file, unlike its route
// counterpart. The deployment panel checks the caller's role, but only to avoid
// rendering a section the server would refuse anyway. The tier is enforced in
// `governance-dashboard-oversight.ts` and asserted in the privilege matrix.
// Hiding a panel is a convenience; it is never the control.
import { html, nothing, type TemplateResult } from "lit";
import type { GovernanceRole } from "../../../../../src/governance/roles.ts";
import {
  renderSettingsRow,
  renderSettingsSection,
  renderSettingsStatus,
  renderSettingsValue,
} from "../../../components/settings-ui.ts";
import { t } from "../../../i18n/index.ts";
import type {
  GovernanceDeploymentCheck,
  GovernanceDeploymentStatus,
  GovernanceLedgerEntry,
  GovernanceLedgerVerification,
  GovernanceSigningVerification,
  GovernanceSystemStatus,
} from "../api.ts";
import { describeLedgerEntry, filterLedger, type LedgerFilter } from "../ledger-filter.ts";
import { pluralizeCounts } from "../plural.ts";

export type LedgerPanelProps = {
  ledger: readonly GovernanceLedgerEntry[];
  ledgerFilter: LedgerFilter;
  verification: GovernanceLedgerVerification | null;
  busy: boolean;
  /** Called with the filter the operator chose; the page owns the state. */
  onFilter: (value: LedgerFilter) => void;
  /** Runs a chain verification. The page owns the request and the busy flag. */
  onVerify: () => void;
};

export type DeploymentPanelProps = {
  deployment: GovernanceDeploymentStatus | null;
  /** The caller's tier, used only to hide a panel the server would refuse. */
  role: GovernanceRole | undefined;
};

export type FreshnessProps = {
  /** `null` until the first refresh completes, which is when there is nothing to date. */
  lastRefreshedAt: number | null;
  /** True when the last refresh returned some sections and failed others. */
  partialFailure: boolean;
};

/**
 * States how current the page is.
 *
 * Everything here is oversight information, so "when was this true?" is part of
 * the information. Nothing refreshed on its own before and nothing said how old
 * the view was, so "no agent sessions running" could be hours stale on the panel
 * meant to catch a runaway agent.
 *
 * **Moved out of `governance-page.ts` on 2026-08-28**, and the reason is worth a
 * line. It was the last piece of markup left in the page, which the split (T16)
 * had established should hold state and effects only, and M6's registry wiring
 * pushed the file from 696 code lines back over the 700-line limit T16 closed.
 * The limit was reported as clean in the same commit that broke it, so the
 * regression survived a documentation pass that asserted its absence. Extracting
 * the one thing that was already in the wrong file fixes both.
 */
export function renderFreshness(props: FreshnessProps): TemplateResult | typeof nothing {
  if (props.lastRefreshedAt === null) {
    return nothing;
  }
  if (props.partialFailure) {
    return html`<div class="settings-empty" role="status">
      ${t("governance.freshness.partial")}
    </div>`;
  }
  return nothing;
}

/**
 * The ledger's own integrity alerts a verification found in the chain (T73): the
 * gap lines and witness contradictions, each in the ledger's words, with the
 * numbers a gap line jumped over. Every entry still in the chain verified; these
 * say what was lost or contradicted before.
 */
function renderChainAlerts(alerts: GovernanceLedgerVerification["alerts"]) {
  if (!alerts?.length) {
    return nothing;
  }
  return html`<span style="display:block;margin-top:0.5rem">
    <strong>${t("governance.ledger.alertsHeading")}</strong>
    ${alerts.map(
      (alert) =>
        html`<span style="display:block;margin-top:0.25rem;overflow-wrap:anywhere"
          >#${alert.seq}: ${alert.resource}
          ${alert.missingFrom === undefined
            ? nothing
            : t("governance.ledger.alertMissing", {
                from: String(alert.missingFrom),
                to: String(alert.missingTo),
              })}</span
        >`,
    )}
  </span>`;
}

/**
 * How many ledger rows this panel draws.
 *
 * A named constant because two places have to agree about it — the slice below
 * and the count above it — and the defect being repaired is precisely those two
 * disagreeing silently.
 */
const LEDGER_ROWS = 50;

/**
 * How many entries the route was asked for, mirrored from `api.ledger()`.
 *
 * Only ever compared against what came back, to tell "this is the whole trail"
 * from "this is the most recent page of it". A wrong value here understates or
 * overstates nothing else.
 */
const LEDGER_PAGE = 200;

/**
 * How much of an entry's subject its bold title shows (QA of 2026-10-27, finding 447).
 *
 * A scheduled job's prompt is recorded with the scheduler's whole preamble, about a
 * thousand characters, and the title printed all of it: eight bold lines per entry on
 * a laptop, with the entry's kind badge pushed underneath, so the trail read as a wall.
 * The title keeps the start, which names the job; the whole text is one click below.
 * Only the walls are cut: on the QA fixture's 200 newest entries nine in ten were 385
 * characters or fewer, and a 266-character heartbeat entry ends in the hash that
 * identifies it. Sixteen were over 500, up to 961.
 */
const LEDGER_TITLE_LIMIT = 500;
/** How much of a cut subject the title keeps. */
const LEDGER_TITLE_KEEP = 240;

function ledgerTitleSubject(entry: GovernanceLedgerEntry): string {
  return entry.resource.length > LEDGER_TITLE_LIMIT
    ? `${entry.resource.slice(0, LEDGER_TITLE_KEEP).trimEnd()}…`
    : entry.resource;
}

/**
 * How a request the agent did not name was reached (T94): shown beside the Address line, so a
 * redirect hop or a page's own request does not read as a call the agent made.
 */
function renderLedgerVia(via: GovernanceLedgerEntry["via"]): TemplateResult | typeof nothing {
  if (!via) {
    return nothing;
  }
  const label =
    via === "redirect"
      ? t("governance.ledger.viaRedirect")
      : via === "navigation"
        ? t("governance.ledger.viaNavigation")
        : t("governance.ledger.viaPage");
  return html`<span style="display:block;margin-top:0.25rem">
    <em>${t("governance.ledger.via")}:</em> ${label}
  </span>`;
}

function renderWholeSubject(entry: GovernanceLedgerEntry): TemplateResult | typeof nothing {
  if (entry.resource.length <= LEDGER_TITLE_LIMIT) {
    return nothing;
  }
  const count = String(entry.resource.length);
  return html`<details class="governance-ledger-whole">
    <summary>${t("governance.ledger.wholeEntry", { count })}</summary>
    <span>${entry.resource}</span>
  </details>`;
}

/** What a chain verification found, in the words its row and the live region both use. */
function verdictLabel(verification: GovernanceLedgerVerification): string {
  if (verification.ok) {
    return verification.alerts?.length
      ? `${pluralizeCounts(t("governance.ledger.intactWithAlerts", { count: String(verification.alerts.length) }))} (${verification.entriesChecked})`
      : `${t("governance.ledger.intact")} (${verification.entriesChecked})`;
  }
  // No sequence number when the failure is not tied to one entry. An unparseable line,
  // or a checkpoint saying the file is short. Printing "#undefined" in exactly the
  // situation the feature exists for undermined the one message an operator most
  // needs to trust.
  return verification.brokenAtSeq === undefined
    ? `${t("governance.ledger.tampered")}: ${verification.reason}`
    : `${t("governance.ledger.tampered")} #${verification.brokenAtSeq}: ${verification.reason}`;
}

/** Both verdicts for the live region; the installation chain's only when Root was sent it (T97). */
function spokenVerdict(verification: GovernanceLedgerVerification): string {
  const chains = spokenChainVerdict(verification);
  // T89: the signed-history verdict is read out with the chain's, not left to be found.
  return verification.signing?.established
    ? `${chains}. ${t("governance.ledger.signedHistory")}: ${signingLabel(verification.signing)}`
    : chains;
}

function spokenChainVerdict(verification: GovernanceLedgerVerification): string {
  return verification.installation
    ? `${verdictLabel(verification)}. ${t("governance.ledger.installationIntegrity")}: ${verdictLabel(verification.installation)}`
    : verdictLabel(verification);
}

/**
 * The installation chain's own verification (T97 D5), a row of its own under the organisation's:
 * two chains with two heads, so the verdicts are never combined.
 */
function renderInstallationVerification(
  verification: GovernanceLedgerVerification["installation"],
): TemplateResult | typeof nothing {
  if (!verification) {
    return nothing;
  }
  const evidence = verification.evidence;
  return renderSettingsRow({
    title: t("governance.ledger.installationIntegrity"),
    description: html`${t("governance.ledger.installationIntegrityHow")}
    ${verification.ok && evidence
      ? html`<span style="display:block;margin-top:0.35rem">
          ${evidence.checkpointSeq !== undefined
            ? t("governance.ledger.integrityEvidence", {
                count: String(verification.entriesChecked),
                headSeq: String(evidence.headSeq),
                headHash: evidence.headHash.slice(0, 16),
                checkpointSeq: String(evidence.checkpointSeq),
              })
            : t("governance.ledger.integrityEvidenceNoCheckpoint", {
                count: String(verification.entriesChecked),
                headSeq: String(evidence.headSeq),
                headHash: evidence.headHash.slice(0, 16),
              })}
        </span>`
      : nothing}
    ${renderChainAlerts(verification.alerts)}`,
    stacked: true,
    control: renderSettingsStatus({
      kind: verification.ok && !verification.alerts?.length ? "ok" : "warn",
      label: verdictLabel(verification),
    }),
  });
}

/** What the signed-history row's status says in a word or two (T89). */
function signingLabel(signing: GovernanceSigningVerification): string {
  if (!signing.ok) {
    return t("governance.ledger.signedDisagrees");
  }
  if (signing.breaks.length > 0) {
    return pluralizeCounts(
      t("governance.ledger.signedAgreesSinceBreaks", { count: String(signing.breaks.length) }),
    );
  }
  return signing.periodsChecked === 0
    ? t("governance.ledger.signedNothingYet")
    : `${t("governance.ledger.signedAgrees")} (${signing.periodsChecked})`;
}

/** The facts the signed-history check established, as one sentence. */
function signingEvidence(signing: GovernanceSigningVerification): string {
  const period = String(signing.currentPeriod ?? "");
  if (signing.periodsChecked === 0) {
    return t("governance.ledger.signedHistoryNone", {
      period,
      time: signing.currentStartedAt ? new Date(signing.currentStartedAt).toLocaleString() : "",
    });
  }
  return signing.signedThroughSeq === undefined
    ? pluralizeCounts(
        t("governance.ledger.signedHistoryEvidenceEmpty", {
          count: String(signing.periodsChecked),
          period,
        }),
      )
    : pluralizeCounts(
        t("governance.ledger.signedHistoryEvidence", {
          count: String(signing.periodsChecked),
          seq: String(signing.signedThroughSeq),
          period,
        }),
      );
}

/**
 * The ledger against what each ended signing period signed (T89): a second
 * verdict beside the chain's, because it answers a question the chain's cannot.
 * A chain resealed with the ledger's own key verifies; it does not match this.
 */
function renderSigningVerification(
  signing: GovernanceSigningVerification | undefined,
  titleKey: string,
): TemplateResult | typeof nothing {
  if (!signing?.established) {
    return nothing;
  }
  return renderSettingsRow({
    title: t(titleKey),
    description: html`${t("governance.ledger.signedHistoryHow")}
      ${
        // Only beside a verdict it agrees with: "Agrees with what 2 ended periods
        // signed" under a "Does not agree" badge read as the row contradicting
        // itself (found live, 2026-11-12). The problems below are the failed
        // verdict's evidence.
        signing.ok
          ? html`<span style="display:block;margin-top:0.35rem">${signingEvidence(signing)}</span>`
          : nothing
      }
      ${signing.breaks.length > 0
        ? html`<span style="display:block;margin-top:0.35rem"
            >${t("governance.ledger.signedHistoryBreaks", {
              periods: signing.breaks.join(", "),
            })}</span
          >`
        : nothing}
      ${signing.problems.length > 0
        ? html`<ul style="margin:0.35rem 0 0;padding-left:1.1rem">
            ${signing.problems.map(
              (problem) => html`<li style="overflow-wrap:anywhere">${problem}</li>`,
            )}
          </ul>`
        : nothing}
      <span style="display:block;margin-top:0.35rem"
        >${t("governance.ledger.signedHistoryRecheck", {
          command: "node scripts/verify-ledger.mjs",
        })}</span
      >`,
    stacked: true,
    control: renderSettingsStatus({
      kind:
        signing.ok && signing.breaks.length === 0 && signing.periodsChecked > 0
          ? "ok"
          : signing.ok && signing.breaks.length === 0
            ? "muted"
            : "warn",
      label: signingLabel(signing),
    }),
  });
}

/** `#<seq>`, or `installation #<seq>` for the installation chain's own numbering (T97 D3). */
function ledgerNumber(entry: GovernanceLedgerEntry): string {
  return entry.ledgerScope === "installation"
    ? t("governance.ledger.installationNumber", { seq: String(entry.seq) })
    : `#${entry.seq}`;
}

/** The line that marks an installation-level event under its row (T97 D3). */
function renderInstallationMark(entry: GovernanceLedgerEntry): TemplateResult | typeof nothing {
  return entry.ledgerScope === "installation"
    ? html`<span style="display:block;margin-bottom:0.25rem"
        ><strong>${t("governance.ledger.installationEvent")}</strong>:
        ${t("governance.ledger.installationEventHint")}</span
      >`
    : nothing;
}

/** The placeholder the server puts in place of a resource a Viewer may not read. */
export const REDACTED_FOR_VIEWER = "[redacted for viewer role]";

export function renderLedgerSection(props: LedgerPanelProps): TemplateResult {
  const { verification, ledger, ledgerFilter, busy, onFilter, onVerify } = props;
  // Administrative entries and agent entries answer different questions, and
  // an installation doing real work produces far more of the latter. Without
  // a filter, "who changed this rule?" means scrolling past thousands of tool
  // calls. The trail exists but is not usable, which for an accountability
  // feature amounts to much the same thing.
  const visibleLedger = filterLedger(ledger, ledgerFilter);
  // ------------------------------------------------------------------------
  // **How many of them this is**, which the panel never said (2026-09-08).
  //
  // Two truncations sit under this list and neither was visible. The route is
  // asked for the most recent `LEDGER_PAGE` entries, and of those the list
  // below renders `LEDGER_ROWS`. Measured on a running gateway: the page held
  // 81 entries, drew 50, and #1–#31 — the bootstrap, the account creations and
  // every sign-in from the first half of the session — were simply not there,
  // with nothing on screen saying so. An installation crosses this on its
  // first working day.
  //
  // For requirement 8's own panel that is the worst reading available: an
  // operator asking "is it recorded?" is shown a list that answers "no" by
  // omission. The rule this project already applies to the pending-decision
  // stack (T56) is the one applied here — **say what was shed, and say it even
  // when nothing was** — because a count that only appears when something is
  // missing is a count nobody learns to look for.
  // ------------------------------------------------------------------------
  const shownRows = Math.min(visibleLedger.length, LEDGER_ROWS);
  // "of 200 entries" read as the size of the trail when 200 is only what was loaded.
  const loadedOnly = ledger.length >= LEDGER_PAGE;
  const newestFirst = visibleLedger.toReversed();
  const renderEntry = (entry: GovernanceLedgerEntry): TemplateResult =>
    renderSettingsRow({
      // An installation entry is numbered in its own chain, so its number says which (T97 D3).
      title: html`<code>${ledgerNumber(entry)} ${entry.toolName}</code> ${ledgerTitleSubject(entry)}`,
      // The intent rides *under* the description rather than inside it,
      // and is omitted entirely when absent. Two reasons, both learned
      // here: absence is the common case, so a row must not grow an empty
      // "Intent:" label that reads as the model having said nothing when
      // in fact nothing was captured; and this is model-authored text
      // beside a decision the model is the subject of, so it should never
      // be mistaken for something the layer concluded. Not dimmed with
      // `opacity` (finding 443): over the already muted description colour it
      // measured 4.12:1 on dark and 3.96:1 on light, under the 4.5:1 minimum.
      description: html`${renderInstallationMark(entry)}${renderWholeSubject(
        entry,
      )}${describeLedgerEntry(entry, {
        by: t("governance.ledger.by"),
      })}${entry.url
        ? html`<span style="display:block;margin-top:0.25rem">
            <em>${t("governance.ledger.url")}:</em> <code>${entry.url}</code>
          </span>`
        : nothing}${renderLedgerVia(entry.via)}${entry.intent
        ? html`<span style="display:block;margin-top:0.25rem">
            <em>${t("governance.ledger.intent")}:</em> ${entry.intent}
          </span>`
        : nothing}`,
      // The badge is the row's **kind or verdict**, and it carried no
      // label at all: an operator seeing a red dot reading "admin" beside
      // every row had nothing telling them what that column was. `title`
      // names it on hover and `aria-label` names it for a screen reader,
      // which is the same repair finding 103 made for the unnamed "×".
      control: html`<span
        title=${`${t("governance.ledger.kindColumn")}: ${
          entry.entryKind === "admin" ? t("governance.ledger.adminBadge") : entry.decision
        }`}
        aria-label=${`${t("governance.ledger.kindColumn")}: ${
          entry.entryKind === "admin" ? t("governance.ledger.adminBadge") : entry.decision
        }`}
        >${renderSettingsStatus({
          kind:
            entry.entryKind === "admin"
              ? "accent"
              : entry.decision === "allow"
                ? "ok"
                : entry.decision === "deny"
                  ? "warn"
                  : "muted",
          label: entry.entryKind === "admin" ? t("governance.ledger.adminBadge") : entry.decision,
        })}</span
      >`,
    });
  const filterButton = (value: LedgerFilter, label: string) => html`<button
    class="btn ${ledgerFilter === value ? "primary" : ""}"
    aria-pressed=${ledgerFilter === value ? "true" : "false"}
    @click=${() => {
      onFilter(value);
    }}
  >
    ${label}
  </button>`;
  return renderSettingsSection(
    {
      title: t("governance.ledger.title"),
      actions: html`${filterButton("all", t("governance.ledger.filterAll"))}
        ${filterButton("agent", t("governance.ledger.filterAgent"))}
        ${filterButton("admin", t("governance.ledger.filterAdmin"))}
        ${filterButton("auth", t("governance.ledger.filterAuth"))}
        <button class="btn" ?disabled=${busy} @click=${onVerify}>
          ${t("governance.ledger.verify")}
        </button>
        ${
          // **The verdict is read out when it arrives** (finding 446). It renders as a
          // new row above the list and focus stays on the button, so a screen reader
          // heard nothing after Verify. A live region only speaks when its text changes,
          // so it is here, in the section's header, from before the first verification.
          html`<span class="governance-visually-hidden" role="status"
            >${verification ? spokenVerdict(verification) : ""}</span
          >`
        }`,
    },
    [
      verification
        ? renderSettingsRow({
            // The id is an anchor the page scrolls to after verifying. Inserting
            // this row pushes the ledger list down, so a reader part-way through
            // the list was left looking at a different entry with the result
            // off-screen above them, which read as the page scrolling itself.
            title: html`<span id="governance-chain-integrity"
              >${t("governance.ledger.integrity")}</span
            >`,
            // **How, and on what evidence.** "Intact, entries verified" alone is
            // a verdict an operator can only take on trust, and a
            // tamper-evidence feature whose output must be trusted is missing
            // the half that matters. The first paragraph says what verifying
            // does; the second gives the facts it established, including the
            // chain head, which can be compared against the terminal command.
            description: verification.ok
              ? html`${t("governance.ledger.integrityHow")}
                  <span style="display:block;margin-top:0.35rem">
                    ${verification.evidence
                      ? verification.evidence.checkpointSeq !== undefined
                        ? t("governance.ledger.integrityEvidence", {
                            count: String(verification.entriesChecked),
                            headSeq: String(verification.evidence.headSeq),
                            headHash: verification.evidence.headHash.slice(0, 16),
                            checkpointSeq: String(verification.evidence.checkpointSeq),
                          })
                        : t("governance.ledger.integrityEvidenceNoCheckpoint", {
                            count: String(verification.entriesChecked),
                            headSeq: String(verification.evidence.headSeq),
                            headHash: verification.evidence.headHash.slice(0, 16),
                          })
                      : nothing}
                  </span>
                  <span style="display:block;margin-top:0.35rem">
                    ${
                      // **The second witness, and it changed on 2026-09-07.**
                      // This row is finding 268's fix: the whole point of it is
                      // that requirement 8's verdict can be recomputed by
                      // something that is not the dashboard. It named
                      // `openclaw governance audit verify` — a command the
                      // governance command line's removal deleted that same
                      // day, while nineteen documents were rewritten and this
                      // string, the only copy an *operator* actually reads, was
                      // not. Finding 283's class arriving in the UI instead of
                      // in a command descriptor: the surface still advertising
                      // a command that no longer exists.
                      //
                      // `scripts/verify-ledger.mjs` (T62) is the replacement and
                      // is a better witness than what it replaces: plain Node,
                      // nothing imported from `src/`, no sign-in, and it
                      // re-implements the hashing so a defect in
                      // `audit-ledger.ts` cannot agree with itself.
                      t("governance.ledger.integrityRecheck", {
                        command: "node scripts/verify-ledger.mjs",
                      })
                    }
                  </span>
                  ${renderChainAlerts(verification.alerts)}`
              : t("governance.ledger.integrityHow"),
            stacked: true,
            control: renderSettingsStatus({
              // T73: intact *since* the ledger's own alerts is not "intact".
              kind: verification.ok && !verification.alerts?.length ? "ok" : "warn",
              label: verdictLabel(verification),
            }),
          })
        : nothing,
      renderSigningVerification(verification?.signing, "governance.ledger.signedHistory"),
      renderInstallationVerification(verification?.installation),
      renderSigningVerification(
        verification?.installation?.signing,
        "governance.ledger.installationSignedHistory",
      ),
      // Above the rows, not below them: it says what the rows are, and a
      // reader who stops at the bottom of a fifty-row list has already drawn
      // their conclusion by the time a footer could correct it.
      visibleLedger.length > 0
        ? renderSettingsRow({
            title: renderSettingsStatus({
              kind: visibleLedger.length > shownRows ? "warn" : "muted",
              // **"matching" when a filter is on** (finding 340). The count
              // describes `visibleLedger`, the *filtered* set, and the
              // unqualified sentence read "Showing the 39 most recent of 39
              // entries" on a page holding 114 — measured with the Sign-ins
              // filter active. An operator reads that as the size of the
              // trail. Finding 329's repair was right to count what is on
              // screen and wrong to leave what the number counts unsaid.
              label:
                ledgerFilter === "all"
                  ? t(
                      loadedOnly ? "governance.ledger.showingLoaded" : "governance.ledger.showing",
                      {
                        shown: String(shownRows),
                        total: String(visibleLedger.length),
                      },
                    )
                  : t("governance.ledger.showingFiltered", {
                      shown: String(shownRows),
                      total: String(visibleLedger.length),
                      held: String(ledger.length),
                    }),
            }),
            // Only when something is actually out of reach. The count above is
            // unconditional; this sentence is the *consequence*, and printing
            // "older entries are not shown" on an installation whose whole
            // trail fits would be false.
            description:
              ledger.length >= LEDGER_PAGE
                ? t("governance.ledger.showingCapped", {
                    command: "node scripts/verify-ledger.mjs",
                  })
                : undefined,
          })
        : nothing,
      visibleLedger.length === 0
        ? renderSettingsRow({
            // Entries loaded but none matching is the filter's answer, not an empty trail.
            title:
              ledger.length > 0
                ? t("governance.ledger.emptyFiltered")
                : t("governance.ledger.empty"),
            description: ledger.length > 0 ? undefined : t("governance.ledger.emptyHint"),
          })
        : nothing,
      // `toReversed`, which copies. The `slice()` that used to guard the
      // in-place `reverse()` is no longer needed, and `visibleLedger` is
      // derived from the page's `ledger` state, so reversing it in place would have
      // reordered the state behind every other reader of that array.
      // T47 4.3: a Viewer's entries read "[redacted for viewer role]" with nothing saying why.
      newestFirst.some((entry) => entry.resource === REDACTED_FOR_VIEWER)
        ? renderSettingsRow({
            title: t("governance.ledger.redactedTitle"),
            description: t("governance.ledger.redactedHint"),
          })
        : nothing,
      ...newestFirst.slice(0, LEDGER_ROWS).map(renderEntry),
      // **The rest of what was loaded, one click away** (2026-10-03). The page fetched
      // 200 entries and drew 50, with no way to see the other 150. A `<details>` keeps
      // the open or closed state in the element itself, so the page holds none.
      newestFirst.length > LEDGER_ROWS
        ? html`<details class="governance-ledger-more">
            <summary class="btn">
              ${t("governance.ledger.showMore", {
                count: String(newestFirst.length - LEDGER_ROWS),
              })}
            </summary>
            ${newestFirst.slice(LEDGER_ROWS).map(renderEntry)}
          </details>`
        : nothing,
    ],
  );
}

/**
 * The deployment and network report (backlog item A7).
 *
 * Root only, and gated **server-side** as well: hiding the panel is a
 * convenience, not the control. It reports the bind mode, port, gateway auth
 * mode and governance directory, which together are a map of how to reach and
 * attack this installation, so the tier is enforced in
 * `governance-dashboard-api.ts` and asserted in the privilege matrix.
 *
 * Read-only by design: changing a bind address from the dashboard you are
 * connected through can lock you out of it in one click.
 */
export function renderDeploymentSection(
  props: DeploymentPanelProps,
): TemplateResult | typeof nothing {
  if (props.role !== "root") {
    return nothing;
  }
  const report = props.deployment;
  if (!report) {
    return nothing;
  }
  const kindFor = (status: GovernanceDeploymentCheck["status"]) =>
    status === "pass" ? "ok" : status === "warn" ? "warn" : status === "fail" ? "danger" : "muted";
  const facts = report.facts;
  return renderSettingsSection(
    {
      title: t("governance.deployment.title"),
      description: t("governance.deployment.hint"),
    },
    [
      renderSettingsRow({
        title: t("governance.deployment.summary"),
        control: renderSettingsStatus({
          kind: kindFor(report.overall),
          label: t("governance.deployment.counts", {
            fail: String(report.summary.fail),
            warn: String(report.summary.warn),
            unknown: String(report.summary.unknown),
            pass: String(report.summary.pass),
          }),
        }),
      }),
      ...(facts
        ? [
            renderSettingsRow({
              title: t("governance.deployment.facts.gateway"),
              control: renderSettingsValue(
                `${facts.bind}:${facts.port} · ${facts.authMode} · ${facts.platform}`,
              ),
            }),
            renderSettingsRow({
              title: t("governance.deployment.facts.dir"),
              description: facts.governanceDirRelocated
                ? t("governance.deployment.facts.relocated")
                : undefined,
              control: renderSettingsValue(facts.governanceDir),
            }),
          ]
        : []),
      ...report.checks.map((check) =>
        renderSettingsRow({
          title: check.title,
          // The remediation rides on the description rather than getting its
          // own row: an operator reading a failure needs the fix in the same
          // glance, and a separate row would scan as a separate finding.
          description: check.remediation ? `${check.detail} → ${check.remediation}` : check.detail,
          control: renderSettingsStatus({
            kind: kindFor(check.status),
            label: t(`governance.deployment.status.${check.status}`),
          }),
        }),
      ),
      ...(facts?.gatewayNotes ?? []).map((note) =>
        renderSettingsRow({
          title: note,
          control: renderSettingsStatus({
            kind: "muted",
            label: t("governance.deployment.note"),
          }),
        }),
      ),
    ],
  );
}

export function renderSystemSection(
  systemStatus: GovernanceSystemStatus | null,
): TemplateResult | typeof nothing {
  const status = systemStatus;
  if (!status) {
    return nothing;
  }
  const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
  const duration = (seconds: number) => {
    const days = Math.floor(seconds / 86_400);
    const hours = Math.floor((seconds % 86_400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
  };
  return renderSettingsSection({ title: t("governance.system.title") }, [
    renderSettingsRow({
      title: t("governance.system.memory"),
      control: renderSettingsStatus({
        // A nearly-full host is the condition a runaway agent produces, so
        // surface it as a warning rather than a neutral number.
        kind: status.usedMemoryPercent > 90 ? "warn" : "ok",
        label: `${status.usedMemoryPercent}% of ${gib(status.totalMemoryBytes)}`,
      }),
    }),
    renderSettingsRow({
      title: t("governance.system.cpu"),
      control: renderSettingsValue(
        // **The unsupported case is said, not dropped.** `os.loadavg()` returns
        // three zeroes on Windows rather than failing, so the server reports
        // `loadAverageSupported: false` and this row used to render "8 cores"
        // with nothing at all where the load had been. An operator comparing
        // this panel on two hosts reads the absence as "load is fine here",
        // which is the silent-failure class this project ranks above a crash.
        //
        // The words are the Deployment report's own, one section down, reused
        // rather than respelt: it already answers "we cannot measure this
        // here" for POSIX permission bits and free disk space, and two panels
        // giving that answer in two vocabularies is how the divergence starts.
        // Reusing the key also costs the startup budget nothing, which is the
        // constraint T64 exists to lift.
        status.loadAverageSupported
          ? `${status.cpuCount} cores · load ${status.loadAverage.map((n) => n.toFixed(2)).join(" / ")}`
          : `${status.cpuCount} cores · load ${t("governance.deployment.status.unknown")}`,
      ),
    }),
    renderSettingsRow({
      title: t("governance.system.uptime"),
      control: renderSettingsValue(
        `${t("governance.system.host")} ${duration(status.uptimeSeconds)} · ${t("governance.system.gateway")} ${duration(status.processUptimeSeconds)}`,
      ),
    }),
  ]);
}
