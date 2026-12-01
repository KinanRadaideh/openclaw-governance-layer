// Counts in words a person reads (T47 5.4, 6g.1): "1 agent", "2 agents", never "1 agent(s)".
//
// The governance messages were written with bracketed plurals, "2 account(s)", "1 agent(s)
// are still owned", which read as a form letter and, with one, as wrong. This rewrites a
// count followed by a bracketed noun, and the "are" or "were" after it, into plain English.
// English only, like the governance pages. Ledger entries keep their wording: they are
// records, and the report quotes them.
//
// A copy of `src/governance/plural.ts` for the page, which does not import server code; checked
// against the original by `plural-mirror.test.ts`.

const COUNTED = /\b(\d[\d,]*)((?: [A-Za-z-]+)*?) ([A-Za-z-]+)\(s\)(?: (are|were)\b)?/g;

/** Rewrites every "<n> <noun>(s)" in `text` to the singular or plural, with its verb. */
export function pluralizeCounts(text: string): string {
  return text.replace(
    COUNTED,
    (_match, count: string, between: string, noun: string, verb: string | undefined) => {
      const one = Number(count.replaceAll(",", "")) === 1;
      const agreed = verb ? ` ${one ? (verb === "are" ? "is" : "was") : verb}` : "";
      return `${count}${between} ${noun}${one ? "" : "s"}${agreed}`;
    },
  );
}
