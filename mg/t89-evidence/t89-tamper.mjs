// The attack the chain cannot see, against the T89 live fixture only: cut the
// organisation's ledger with the installation key in hand, write a forged
// history on with valid HMACs, and rewind the checkpoint to match.
// node t89-tamper.mjs <keepN> <forgeK>
import { createHmac } from "node:crypto";
import fs from "node:fs";

const gov =
  "C:/Users/kinan/AppData/Local/Temp/claude/b2f79993682ab666/ed175aec-da36-40dc-8d3c-73fc159b32d8/scratchpad/t89/gov";
const group = fs.readdirSync(`${gov}/groups`).find((n) => n.startsWith("group-"));
const ledgerPath = `${gov}/groups/${group}/audit-ledger.jsonl`;
const key = Buffer.from(fs.readFileSync(`${gov}/ledger.key`, "utf8").trim(), "hex");
const [keepN, forgeK] = process.argv.slice(2).map(Number);

// The exact payload the product hashes (mirrored from scripts/verify-ledger.mjs).
function canonicalPayload(e) {
  const base = [
    e.seq,
    e.timestamp,
    e.agentId,
    e.sessionKey,
    e.toolName,
    e.resourceKind,
    e.resource,
    e.ruleId,
    e.decision,
    e.prevHash,
  ];
  const withAdmin =
    e.entryKind === undefined && e.actor === undefined
      ? base
      : [...base, e.entryKind ?? "", e.actor ?? ""];
  const withRole = e.actorRole === undefined ? withAdmin : [...withAdmin, `role:${e.actorRole}`];
  const withIntent = e.intent === undefined ? withRole : [...withRole, `intent:${e.intent}`];
  const withUrl = e.url === undefined ? withIntent : [...withIntent, `url:${e.url}`];
  const withVia = e.via === undefined ? withUrl : [...withUrl, `via:${e.via}`];
  return JSON.stringify(e.keyed ? [...withVia, "keyed"] : withVia);
}

const entries = fs
  .readFileSync(ledgerPath, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l));
const kept = entries.slice(0, keepN);
let prev = kept.at(-1);
for (let i = 1; i <= forgeK; i += 1) {
  const e = {
    seq: prev.seq + 1,
    timestamp: new Date().toISOString(),
    agentId: "main",
    sessionKey: "forged",
    toolName: "exec",
    resourceKind: "command",
    resource: `forged history ${i}`,
    ruleId: "default-deny",
    decision: "deny",
    prevHash: prev.hash,
    keyed: true,
  };
  e.hash = createHmac("sha256", key).update(canonicalPayload(e)).digest("hex");
  kept.push(e);
  prev = e;
}
fs.writeFileSync(ledgerPath, kept.map((e) => JSON.stringify(e)).join("\n") + "\n");
const cpPath = `${gov}/ledger-checkpoint.json`;
const cp = JSON.parse(fs.readFileSync(cpPath, "utf8"));
cp[group] = { seq: prev.seq, hash: prev.hash, updatedAt: new Date().toISOString() };
fs.writeFileSync(cpPath, JSON.stringify(cp));
console.log(
  `kept ${keepN}, forged ${forgeK}, head now #${prev.seq} ${prev.hash.slice(0, 16)}; checkpoint rewound to match`,
);
