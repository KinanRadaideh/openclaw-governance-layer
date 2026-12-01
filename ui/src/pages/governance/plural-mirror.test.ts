// The page's copy of the plural helper says what the server's says (T47 5.4, 6g.1), and the
// ledger panel's copy of the Viewer placeholder is the server's (T47 4.3).
import { describe, expect, it } from "vitest";
import { REDACTED_RESOURCE } from "../../../../src/governance/ledger-view.js";
import { pluralizeCounts as server } from "../../../../src/governance/plural.js";
import { REDACTED_FOR_VIEWER } from "./panels/oversight-panels.ts";
import { pluralizeCounts as page } from "./plural.ts";

const SAMPLES = [
  "Cannot delete ada: 1 agent(s) are still owned by them, a.",
  "Cannot delete ada: 2 agent(s) are still owned by them, a, b.",
  "Its 1 agent(s) were deleted.",
  "Its 3 agent(s) were deleted.",
  "Deleted the way OpenClaw does: 4 folder(s) moved to .Trash.",
  "1 sent attachment(s) were kept",
  "all 1,001 account(s)",
  "0 rule(s)",
  "Signing period(s) 3 began",
  "no count here",
] as const;

describe("pluralizeCounts", () => {
  it("reads as English", () => {
    expect(server(SAMPLES[0])).toBe("Cannot delete ada: 1 agent is still owned by them, a.");
    expect(server(SAMPLES[1])).toBe("Cannot delete ada: 2 agents are still owned by them, a, b.");
    expect(server(SAMPLES[2])).toBe("Its 1 agent was deleted.");
    expect(server(SAMPLES[3])).toBe("Its 3 agents were deleted.");
    expect(server(SAMPLES[4])).toBe("Deleted the way OpenClaw does: 4 folders moved to .Trash.");
    expect(server(SAMPLES[5])).toBe("1 sent attachment was kept");
    expect(server(SAMPLES[6])).toBe("all 1,001 accounts");
    expect(server(SAMPLES[7])).toBe("0 rules");
    // Not a count before the noun: left for the sentence to say.
    expect(server(SAMPLES[8])).toBe("Signing period(s) 3 began");
  });

  it("is the same on the page as on the server", () => {
    for (const sample of SAMPLES) {
      expect(page(sample)).toBe(server(sample));
    }
  });
});

describe("the ledger panel's Viewer note", () => {
  it("watches for the placeholder the server actually writes", () => {
    // The panel keeps its own copy; if the server changed its string, the note would never show.
    expect(REDACTED_FOR_VIEWER).toBe(REDACTED_RESOURCE);
  });
});
