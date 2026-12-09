// Escalations raised from dashboard prompts, waiting for this account's answer (T68).
//
// Delivered here rather than as the Control UI's modal card: a Gateway connection
// carries no governance tier, so only a signed-in account that manages the agent may
// see and answer one, and the Gateway shows it to nobody else. A controller of its
// own, on `ConversationController`'s pattern, because the subject owns its state, its
// poll and its effects, and the page is at its line limit.
import type { ReactiveController, ReactiveControllerHost } from "lit";
import { reportPageAttention } from "../../app/page-attention.ts";
import { t } from "../../i18n/index.ts";
import {
  GovernanceApiError,
  type GovernanceApi,
  type GovernanceApproval,
  type GovernanceApprovalDecision,
  type GovernanceApprovalNotice,
  type GovernanceIdentity,
} from "./api.ts";
import { canManageAnyAgent, isSessionLost } from "./identity.ts";
import { lifetimeMinutes, NEVER } from "./panels/rule-lifetime.ts";

/**
 * How often waiting approvals are re-read while the page is open.
 *
 * An agent may be given as little as five seconds for an answer
 * (`MIN_HITL_TIMEOUT_SECONDS`), so the page's fifteen-second refresh would let a
 * short escalation expire before its card appeared.
 */
export const APPROVAL_POLL_MS = 2_000;
/**
 * The same read while the tab is hidden (R2 of the QA of 2026-10-19). Slower, never stopped:
 * since T86 D7 every channel's question waits here, and a poll that stood down let a
 * five-minute question expire unseen behind another tab. Browsers may stretch it further
 * (Chrome wakes a long-hidden tab's timers about once a minute), still inside that timeout.
 */
export const HIDDEN_APPROVAL_POLL_MS = 10_000;

export type ApprovalSlice = {
  approvals: readonly GovernanceApproval[];
  notices: readonly GovernanceApprovalNotice[];
  errors: ReadonlyMap<string, string>;
  answering: ReadonlySet<string>;
  nowMs: number;
  /** Who is reading, so a question from their own conversation says "your" (QA of 2026-10-07). */
  viewer?: string;
  decide: (id: string, decision: GovernanceApprovalDecision) => void;
  dismissNotice: (id: string) => void;
  /** The lifetime chosen beside one card's "Always allow" (T86 D5); `NEVER` until chosen. */
  lifetimeFor: (id: string) => string;
  setLifetime: (id: string, value: string) => void;
};

/** What the controller needs from the page. */
export type ApprovalHostBridge = {
  api: () => GovernanceApi;
  identity: () => GovernanceIdentity | null;
  onSessionLost: () => void;
  /**
   * After an answer lands. "Always allow" files a rule request, and the page's own
   * refresh is fifteen seconds away, so the request the operator just made was
   * nowhere on screen (finding 402). Optional so a test host need not supply it.
   */
  onAnswered?: () => void;
};

type ApprovalHost = ReactiveControllerHost & HTMLElement & { updateComplete: Promise<unknown> };

/** Brings a newly arrived card into view: the band is above sections the operator may be deep inside. */
async function revealWaitingApprovals(host: ApprovalHost): Promise<void> {
  await host.updateComplete;
  const section = host.querySelector("#governance-waiting-approvals");
  // Guarded: jsdom has no scrollIntoView (see scrollRefusalIntoView).
  if (typeof section?.scrollIntoView === "function") {
    section.scrollIntoView({ block: "nearest" });
  }
}

/**
 * A system notification for questions that arrived while the tab was hidden, only where this
 * site may already show them (the Control UI's notification setting asks; this never does).
 * Best effort: some browsers (Android Chrome) refuse the page-side constructor.
 */
function notifyArrivedApprovals(arrived: readonly GovernanceApproval[]): void {
  const newest = arrived.at(-1);
  if (!newest || typeof Notification === "undefined" || Notification.permission !== "granted") {
    return;
  }
  try {
    const body = newest.description || newest.title;
    const tag = "openclaw-governance-approvals";
    const shown = new Notification(t("governance.approvals.notifyTitle"), { body, tag });
    shown.addEventListener("click", () => window.focus());
  } catch {
    // The tab title still carries the count.
  }
}

export class ApprovalController implements ReactiveController {
  private approvals: GovernanceApproval[] = [];
  private notices: GovernanceApprovalNotice[] = [];
  /**
   * Answers the server refused because the question was already gone (finding 386). Kept
   * here, not on the card: the read that follows the refusal removes the card, and the
   * refusal went with it, so an operator who pressed Allow after a colleague's Deny was
   * never told which answer was used. The server's notices replace `notices` each read.
   */
  private lateAnswers: GovernanceApprovalNotice[] = [];
  private readonly dismissed = new Set<string>();
  private readonly errors = new Map<string, string>();
  private readonly answering = new Set<string>();
  /** Per card, so a lifetime chosen on one question never rides along with another. */
  private readonly lifetimes = new Map<string, string>();
  private timer: ReturnType<typeof setInterval> | undefined;
  /** Redraws the countdowns each second while a card is up (T47, 2026-12-08). */
  private countdownTimer: ReturnType<typeof setInterval> | undefined;
  /**
   * The server's clock minus this browser's, from the last read. A card's expiry is the
   * server's time, so the countdown adds this to `Date.now()`: a viewer whose clock ran
   * 7 s slow saw a 30 s card at 37 s, and it vanished at "9 s left" (T47, 2026-12-08).
   */
  private clockOffsetMs = 0;
  private reading = false;
  private lastReadAt = 0;
  /** The count the shell last heard; unset at first, so a page with none waiting still says so. */
  private reportedWaiting: number | undefined;
  /**
   * Bumped by `forget`. A read or an answer that straddles a sign-out must not write
   * the previous account's cards back behind the sign-in form (finding 280's shape).
   */
  private generation = 0;

  constructor(
    private readonly host: ApprovalHost,
    private readonly bridge: ApprovalHostBridge,
  ) {
    host.addController(this);
  }

  /**
   * How many questions from one agent wait for this account (finding 402). Every card
   * this controller holds is one the account may answer, so it is a plain count.
   */
  waitingFor(agentId: string): number {
    return agentId ? this.approvals.filter((approval) => approval.agentId === agentId).length : 0;
  }

  hostConnected(): void {
    this.timer = setInterval(() => this.tick(), APPROVAL_POLL_MS);
    this.countdownTimer = setInterval(() => {
      if (this.approvals.length > 0 && !document.hidden) {
        this.host.requestUpdate();
      }
    }, 1_000);
    document.addEventListener("visibilitychange", this.readOnReturn);
  }

  hostDisconnected(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    clearInterval(this.countdownTimer);
    this.countdownTimer = undefined;
    document.removeEventListener("visibilitychange", this.readOnReturn);
  }

  /** Every change to the cards re-renders the host, so the tab title follows them all. */
  hostUpdated(): void {
    if (this.approvals.length !== this.reportedWaiting) {
      this.reportedWaiting = this.approvals.length;
      reportPageAttention(this.host, this.reportedWaiting);
    }
  }

  private tick(): void {
    if (!document.hidden || Date.now() - this.lastReadAt >= HIDDEN_APPROVAL_POLL_MS) {
      void this.refresh();
    }
  }

  /** Up to ten seconds old on return otherwise, and the person has just looked. */
  private readonly readOnReturn = (): void => {
    if (!document.hidden) {
      void this.refresh();
    }
  };

  slice(): ApprovalSlice {
    return {
      approvals: this.approvals,
      notices: [...this.lateAnswers, ...this.notices],
      errors: this.errors,
      answering: this.answering,
      nowMs: this.serverNow(),
      viewer: this.bridge.identity()?.username,
      decide: (id, decision) => void this.answer(id, decision),
      dismissNotice: (id) => {
        this.dismissed.add(id);
        this.notices = this.notices.filter((notice) => notice.id !== id);
        this.lateAnswers = this.lateAnswers.filter((notice) => notice.id !== id);
        this.host.requestUpdate();
      },
      lifetimeFor: (id) => this.lifetimes.get(id) ?? NEVER,
      setLifetime: (id, value) => {
        this.lifetimes.set(id, value);
        this.host.requestUpdate();
      },
    };
  }

  private clearCards(): void {
    if (this.approvals.length === 0 && this.notices.length === 0 && this.lateAnswers.length === 0) {
      return;
    }
    this.approvals = [];
    this.notices = [];
    this.lateAnswers = [];
    this.errors.clear();
    this.host.requestUpdate();
  }

  /** Clears everything on sign-out, and retires any read or answer still in the air. */
  forget(): void {
    this.generation += 1;
    this.approvals = [];
    this.notices = [];
    this.lateAnswers = [];
    this.dismissed.clear();
    this.errors.clear();
    this.answering.clear();
    this.lifetimes.clear();
    this.host.requestUpdate();
  }

  /** Now, by the server's clock (see `clockOffsetMs`). */
  private serverNow(): number {
    return Date.now() + this.clockOffsetMs;
  }

  async refresh(): Promise<void> {
    if (this.reading) {
      return;
    }
    // A card must not outlive the account's right to answer it. Demoted to Viewer while
    // signed in, the account stops polling here, and without this the card it was shown
    // would stay on screen, pressable, until the next sign-out.
    if (!canManageAnyAgent(this.bridge.identity())) {
      this.clearCards();
      return;
    }
    const generation = this.generation;
    this.reading = true;
    this.lastReadAt = Date.now();
    try {
      const sentAt = Date.now();
      const view = await this.bridge.api().listApprovals();
      if (generation !== this.generation) {
        return;
      }
      if (typeof view.nowMs === "number") {
        // Against the middle of the round trip, so a slow answer does not skew it.
        this.clockOffsetMs = view.nowMs - (sentAt + Date.now()) / 2;
      }
      const known = new Set(this.approvals.map((approval) => approval.id));
      const arrived = view.approvals.filter((approval) => !known.has(approval.id));
      const waiting = new Set(view.approvals.map((approval) => approval.id));
      for (const id of this.errors.keys()) {
        if (!waiting.has(id)) {
          this.errors.delete(id);
        }
      }
      for (const id of this.lifetimes.keys()) {
        if (!waiting.has(id)) {
          this.lifetimes.delete(id);
        }
      }
      this.approvals = view.approvals;
      this.notices = view.notices.filter((notice) => !this.dismissed.has(notice.id));
      this.host.requestUpdate();
      if (arrived.length > 0) {
        if (document.hidden) {
          notifyArrivedApprovals(arrived);
        }
        await revealWaitingApprovals(this.host);
      }
    } catch (err) {
      if (generation === this.generation && isSessionLost(err)) {
        this.bridge.onSessionLost();
      } else if (
        generation === this.generation &&
        err instanceof GovernanceApiError &&
        err.status === 403
      ) {
        // The server no longer lets this account read approvals (its role or its agents
        // changed before the page's own refresh noticed), so nothing on screen is its to answer.
        this.clearCards();
      }
      // Anything else waits for the next tick; the page's own refresh reports an
      // unreachable Gateway, and a blip should not put an error over every card.
    } finally {
      this.reading = false;
    }
  }

  private async answer(id: string, decision: GovernanceApprovalDecision): Promise<void> {
    if (this.answering.has(id)) {
      return;
    }
    const generation = this.generation;
    this.answering.add(id);
    this.errors.delete(id);
    this.host.requestUpdate();
    // Looked up before the answer is sent (finding 427): the two-second read can remove the
    // card while the answer is in flight, and a notice that looked it up afterwards found
    // nothing and named the question by its internal id.
    const asked = this.approvals.find((approval) => approval.id === id);
    try {
      // The lifetime goes with "Always allow" only, the one answer that files a rule request.
      const ttlMinutes =
        decision === "allow-always" ? lifetimeMinutes(this.lifetimes.get(id) ?? NEVER) : null;
      await this.bridge.api().decideApproval(id, decision, ttlMinutes ?? undefined);
      if (generation === this.generation) {
        this.approvals = this.approvals.filter((approval) => approval.id !== id);
        if (decision === "allow-always") {
          // Said, because nothing else on the card said where the "always" went: it is
          // a request, decided by an Administrator, not a rule (finding 402).
          this.lateAnswers = [
            ...this.lateAnswers.filter((notice) => notice.id !== `filed:${id}`),
            {
              id: `filed:${id}`,
              agentId: asked?.agentId ?? "",
              message: t("governance.approvals.alwaysFiled", { title: asked?.title ?? id }),
              severity: "info",
              at: Date.now(),
            },
          ];
        }
        this.bridge.onAnswered?.();
      }
    } catch (err) {
      if (generation !== this.generation) {
        return;
      }
      if (isSessionLost(err)) {
        this.bridge.onSessionLost();
        return;
      }
      // Kept on the card it is about, until the next read shows the approval gone.
      this.errors.set(id, err instanceof Error ? err.message : String(err));
      if (err instanceof GovernanceApiError && err.status === 404) {
        this.lateAnswers = [
          ...this.lateAnswers.filter((notice) => notice.id !== `late:${id}`),
          {
            id: `late:${id}`,
            agentId: asked?.agentId ?? "",
            // T47 6g.6c: which of the causes applied, where the page can know. The server says
            // only "no longer waiting", so that one organisation cannot probe another's
            // approvals; the card's own expiry is enough to tell a lapse from the rest.
            message: t(
              asked && this.serverNow() >= asked.expiresAtMs
                ? "governance.approvals.answerNotUsedExpired"
                : "governance.approvals.answerNotUsed",
              { title: asked?.title ?? id },
            ),
            severity: "warning",
            at: Date.now(),
          },
        ];
      }
    } finally {
      this.answering.delete(id);
      this.host.requestUpdate();
    }
    void this.refresh();
  }
}
