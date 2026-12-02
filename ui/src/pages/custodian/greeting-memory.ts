// Ask OpenClaw greets every new conversation with a status line and quick actions, and a new
// conversation starts on every page load and every Governance sign-in. Mohammad (T47,
// 2026-12-02): show it once, then only when it is needed, and remember the choice. The
// gateway already says whether anything needs attention: "Talk to my agent" is marked
// recommended only when the setup, the Gateway, channel health and the config are all fine
// (`buildSystemAgentGreetingQuestion`). The choice is kept in this browser.

import type { CustodianStructuredQuestion } from "./structured-question.ts";

/** The id of the greeting's quick-action card (`buildSystemAgentGreetingQuestion`). */
export const GREETING_QUICK_ACTIONS_ID = "system-agent-quick-actions";

const STORAGE_KEY = "openclaw.custodian.greetingChoice.v1";
const ROUTINE_CHOICE = "routine";
/** The two actions every greeting offers; anything else is something needing attention. */
const ROUTINE_REPLIES = new Set(["talk to agent", "audit"]);

type GreetingState =
  | { kind: "routine" }
  /** Not routine, but nothing to fix: the config was edited outside OpenClaw. The gateway
   *  raises that once and then acknowledges it, so it is always shown. */
  | { kind: "one-shot" }
  | { kind: "attention"; key: string };

export function isGreetingQuickActions(
  question: CustodianStructuredQuestion | null | undefined,
): question is CustodianStructuredQuestion {
  return question?.id === GREETING_QUICK_ACTIONS_ID;
}

function greetingState(question: CustodianStructuredQuestion): GreetingState {
  const talk = question.options.find((option) => option.reply === "talk to agent");
  if (talk?.recommended === true) {
    return { kind: "routine" };
  }
  const needs = question.options
    .map((option) => option.reply ?? option.label)
    .filter((reply) => !ROUTINE_REPLIES.has(reply))
    .toSorted();
  return needs.length === 0 ? { kind: "one-shot" } : { kind: "attention", key: needs.join("|") };
}

function readChoice(): string | null {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

/**
 * Shown when no choice was ever made, when something new needs attention, and for the
 * one-time external-edit notice; hidden when all is well and a choice was made before, or when
 * the same problem was already dismissed.
 */
export function shouldShowGreeting(question: CustodianStructuredQuestion): boolean {
  const state = greetingState(question);
  if (state.kind === "one-shot") {
    return true;
  }
  const saved = readChoice();
  if (saved === null) {
    return true;
  }
  return state.kind === "attention" && saved !== state.key;
}

/** Called when the greeting's card is answered or skipped. */
export function rememberGreetingChoice(question: CustodianStructuredQuestion): void {
  const state = greetingState(question);
  if (state.kind === "one-shot") {
    return;
  }
  try {
    globalThis.localStorage?.setItem(
      STORAGE_KEY,
      state.kind === "attention" ? state.key : ROUTINE_CHOICE,
    );
  } catch {
    // Not remembered: the greeting shows again next time, as before.
  }
}
