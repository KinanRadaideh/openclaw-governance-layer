// How the verifier compares the ledger with its checkpoint, moved out of `audit-ledger.ts`
// (2026-12-17) to keep that file within the 700-line limit when L20's check was added.

/** Where the ledger and its checkpoint disagree, or `undefined` when they agree. */
export function checkpointMismatch(
  checkpoint: { seq: number; hash: string },
  lastSeq: number,
  lastHash: string | undefined,
  hashOf: (seq: number) => string | undefined,
): { brokenAtSeq: number; reason: string } | undefined {
  if (checkpoint.seq > lastSeq) {
    const removed = checkpoint.seq - lastSeq;
    return {
      brokenAtSeq: lastSeq,
      reason:
        `ledger ends at entry ${lastSeq} but the checkpoint records entry ` +
        `${checkpoint.seq}: ${removed} entr` +
        `${removed === 1 ? "y was" : "ies were"} removed from the end`,
    };
  }
  if (checkpoint.seq === lastSeq && lastHash !== undefined && checkpoint.hash !== lastHash) {
    return {
      brokenAtSeq: lastSeq,
      reason: "the final entry does not match the checkpoint recorded when it was written",
    };
  }
  // Behind the head: the append path's membership check (L20, 2026-12-17). The entry the
  // checkpoint names must still be in the chain with the hash recorded for it. A number the
  // chain skips can only be inside a declared gap here, which the gap line already reports.
  if (checkpoint.seq < lastSeq) {
    const hash = hashOf(checkpoint.seq);
    if (hash !== undefined && hash !== checkpoint.hash) {
      return {
        brokenAtSeq: checkpoint.seq,
        reason:
          `entry ${checkpoint.seq} does not match the checkpoint recorded when it was ` +
          "written: it was replaced after the checkpoint was taken",
      };
    }
  }
  return undefined;
}
