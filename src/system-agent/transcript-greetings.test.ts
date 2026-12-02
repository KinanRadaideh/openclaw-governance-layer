// T47 (Mohammad, 2026-12-02): Ask OpenClaw's history showed a greeting for every page load and
// every Governance sign-in. `withoutGreetingTurns` leaves them out of the history shown.
import { describe, expect, it } from "vitest";
import { withoutGreetingTurns } from "./transcript-store.js";

const user = (text: string, at: number) => ({ role: "user" as const, text, at });
const assistant = (text: string, at: number) => ({ role: "assistant" as const, text, at });

describe("withoutGreetingTurns", () => {
  it("drops greetings saved on their own and keeps every exchange", () => {
    expect(
      withoutGreetingTurns([
        assistant("Hi, first visit", 1),
        user("status", 2),
        assistant("All healthy.", 2),
        assistant("Hi, second visit", 3),
        assistant("Hi, third visit", 4),
        user("audit", 5),
        assistant("No changes.", 5),
        assistant("Second part of the same answer.", 5),
      ]),
    ).toEqual([
      user("status", 2),
      assistant("All healthy.", 2),
      user("audit", 5),
      assistant("No changes.", 5),
      assistant("Second part of the same answer.", 5),
    ]);
  });

  it("keeps a person's turn even when its save has no answer", () => {
    expect(withoutGreetingTurns([user("status", 1), assistant("Hi", 2)])).toEqual([
      user("status", 1),
    ]);
  });

  it("returns nothing for an empty history", () => {
    expect(withoutGreetingTurns([])).toEqual([]);
  });
});
