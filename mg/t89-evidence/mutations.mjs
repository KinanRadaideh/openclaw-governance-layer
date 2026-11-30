// Mutation sweep for T89. Each mutation must make its test command fail.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const core = (files) => ({ cwd: ".", args: ["node_modules/vitest/vitest.mjs", "run", ...files] });
const ui = (files) => ({
  cwd: "ui",
  args: ["../node_modules/vitest/vitest.mjs", "run", "--project", "unit", ...files],
});
const SIGN = core(["src/governance/ledger-signing.test.ts"]);
const SCRIPT = core(["src/governance/ledger-signing-script.test.ts"]);
const UI_ANCHOR = ui(["src/pages/governance/signing-anchor.test.ts"]);
const UI_NOTICE = ui(["src/pages/governance/signing-notice.test.ts"]);

const S = "src/governance/ledger-signing.ts";
const V = "src/governance/ledger-signing-verify.ts";
const W = "src/governance/ledger-signing-witness.ts";
const X = "scripts/verify-ledger.mjs";
const A = "ui/src/pages/governance/signing-anchor.ts";
const C = "ui/src/pages/governance/integrity-controller.ts";

const mutations = [
  ["M1 handover not signed", S, "    handover: sign(", "    notHandover: sign(", SIGN],
  [
    "M2 head signature ignores the entry number",
    S,
    "${head.period}\\n${head.seq}\\n${head.hash}",
    "${head.period}\\n0\\n${head.hash}",
    SIGN,
  ],
  [
    "M3 rewritten entry accepted",
    V,
    "    if (found === head.hash) {",
    "    if (found !== undefined) {",
    SIGN,
  ],
  [
    "M4 closing head signature not checked",
    V,
    "    if (!signatureIsValid(headMessage(statement), signature, record.publicKey)) {",
    "    if (false) {",
    SIGN,
  ],
  [
    "M5 handover signature not checked",
    V,
    "        !signatureIsValid(\n          lineageMessage(record, previous.publicKey),",
    "        false && !signatureIsValid(\n          lineageMessage(record, previous.publicKey),",
    SIGN,
  ],
  [
    "M6 missing statements not reported",
    V,
    "      if (!breaks.includes(missing + 1)) {",
    "      if (false) {",
    SIGN,
  ],
  [
    "M7 missing final statement not reported",
    V,
    "      if (current.handover) {",
    "      if (false) {",
    SIGN,
  ],
  [
    "M8 key receipt not checked",
    W,
    '  if (!timingSafeEqual(expected, Buffer.from(claim.keyReceipt, "hex"))) {',
    "  if (false) {",
    SIGN,
  ],
  [
    "M9 anchor never contradicted",
    W,
    "  if (named.length === 1 && named[0]?.publicKey === claim.publicKey) {",
    "  if (true) {",
    SIGN,
  ],
  [
    "M10 an append begins signing",
    S,
    "      absent = { home, checkedAt: Date.now() };\n      return;",
    "      absent = { home, checkedAt: Date.now() };",
    SIGN,
  ],
  [
    "M11 append does not close a due period",
    "src/governance/audit-ledger.ts",
    '  await (await import("./ledger-signing.js")).rollLedgerSigningIfDue();',
    "",
    SIGN,
  ],
  ["M12 lost key leaves no alert", S, "  await recordSigningBreak(last.period, begun);", "", SIGN],
  [
    "M13 key file not matched to the lineage",
    S,
    "  if (current && current.period === last.period && current.publicKey === last.publicKey) {",
    "  if (current && current.period === last.period) {",
    SIGN,
  ],
  [
    "M14 old key left in place after rollover",
    S,
    "  await destroyKeyFile(currentKeyPath());\n  await rename(nextKeyPath(), currentKeyPath());\n  return next;",
    "  return next;",
    SIGN,
  ],
  [
    "M15 script: remembered key not held to the lineage",
    X,
    "  if (named.length > 1 || named[0].publicKey !== anchor.publicKey) {",
    "  if (false) {",
    SCRIPT,
  ],
  [
    "M16 script: lineage rollback not noticed",
    X,
    "  if (named.length === 0) {\n    return `this checker remembers",
    "  if (false) {\n    return `this checker remembers",
    SCRIPT,
  ],
  [
    "M17 script: remembered head not checked",
    X,
    "  if (found?.hash === remembered.hash) {\n    return undefined;\n  }",
    "  if (true) {\n    return undefined;\n  }",
    SCRIPT,
  ],
  [
    "M18 script: signatures not verified",
    X,
    '    return verifySignature(null, Buffer.from(message, "utf8"), key, Buffer.from(signature, "hex"));',
    "    return true;",
    SCRIPT,
  ],
  [
    "M19 script: break does not stop the remembered key",
    X,
    "  if (brokenAfter !== undefined) {",
    "  if (false) {",
    SCRIPT,
  ],
  [
    "M20 script: anchor moves onto a refused history",
    X,
    "    (anchorHolds || args.acceptSigningHistory)",
    "    true",
    SCRIPT,
  ],
  [
    "M21 browser: handover signature not verified",
    A,
    "      verifier &&\n      !(await verifier(\n        lineageMessage(record, previous.publicKey),",
    "      false &&\n      !(await verifier(\n        lineageMessage(record, previous.publicKey),",
    UI_ANCHOR,
  ],
  [
    "M22 browser: remembered key not compared",
    A,
    "  if (!start || start.publicKey !== anchor.publicKey) {",
    "  if (!start) {",
    UI_ANCHOR,
  ],
  [
    "M23 browser: head signature not verified",
    A,
    "      signing.head.period !== signing.period ||\n      (verifier &&",
    "      signing.head.period !== signing.period ||\n      (false &&",
    UI_ANCHOR,
  ],
  [
    "M24 browser: broken history overwrites the memory",
    C,
    "        accepting: false,\n      };\n      return;\n    }\n    writeSigningAnchor(anchorFrom(signing));",
    "        accepting: false,\n      };\n    }\n    writeSigningAnchor(anchorFrom(signing));",
    UI_NOTICE,
  ],
  [
    "M25 browser: accepts without confirmation",
    C,
    "    if (!confirmed || this.signingPair !== pair || !this.signingBreak) {",
    "    if (this.signingPair !== pair || !this.signingBreak) {",
    UI_NOTICE,
  ],
  [
    "M26 browser: forgets before recording",
    C,
    "      await this.bridge.api().acceptSigningHistory(pair.anchor.period, pair.anchor.publicKey);\n      if (generation !== this.generation) {\n        return;\n      }\n      writeSigningAnchor(anchorFrom(pair.signing));",
    "      writeSigningAnchor(anchorFrom(pair.signing));\n      await this.bridge.api().acceptSigningHistory(pair.anchor.period, pair.anchor.publicKey);\n      if (generation !== this.generation) {\n        return;\n      }",
    UI_NOTICE,
  ],
  [
    "M27 browser: server's proven contradiction ignored",
    C,
    '    if (anchor && (verdict.status === "broken" || recorded)) {',
    '    if (anchor && verdict.status === "broken") {',
    UI_NOTICE,
  ],
];

const only = process.argv.slice(2);
let caught = 0;
const results = [];
for (const [name, file, find, replace, command] of mutations) {
  if (only.length > 0 && !only.some((id) => name.startsWith(`${id} `))) {
    continue;
  }
  const original = readFileSync(file, "utf8");
  const count = original.split(find).length - 1;
  if (count !== 1) {
    results.push(`${name}: NOT APPLIED (found ${count} times)`);
    continue;
  }
  writeFileSync(
    file,
    original.replace(find, () => replace),
  );
  try {
    const run = spawnSync(process.execPath, command.args, { cwd: command.cwd, encoding: "utf8" });
    const failed = run.status !== 0;
    const summary = (run.stdout.match(/Tests\s+.*/) ?? [""])[0].trim();
    if (failed) {
      caught += 1;
    }
    results.push(`${name}: ${failed ? "caught" : "SURVIVED"}  [${summary}]`);
  } finally {
    writeFileSync(file, original);
  }
  console.log(results.at(-1));
}
console.log(`\n${caught}/${results.length} caught`);
for (const line of results.filter((r) => !r.includes(": caught"))) {
  console.log(line);
}
