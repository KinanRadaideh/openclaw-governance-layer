// Live probe client for the T89 fixture gateway on 18899.
// node t89-live.mjs <who: root|admin> <action: witness|verify|accept> [anchorFile]
import fs from "node:fs";

const fx =
  "C:/Users/kinan/AppData/Local/Temp/claude/b2f79993682ab666/ed175aec-da36-40dc-8d3c-73fc159b32d8/scratchpad/t89";
const accounts = JSON.parse(fs.readFileSync(`${fx}/accounts.json`, "utf8"));
const token = fs.readFileSync(`${fx}/gateway-token.txt`, "utf8").trim();
const base = "http://127.0.0.1:18899/control-ui/governance";
const [who, action, anchorFile] = process.argv.slice(2);
const auth = { authorization: `Bearer ${token}` };

const acct = who === "admin" ? accounts.admin : accounts.root;
const login = await fetch(`${base}/login`, {
  method: "POST",
  headers: { ...auth, "content-type": "application/json", origin: "http://127.0.0.1:18899" },
  body: JSON.stringify({ username: acct.u, password: acct.p }),
});
if (login.status !== 200) {
  console.log("login failed", login.status);
  process.exit(1);
}
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
const headers = {
  ...auth,
  cookie,
  origin: "http://127.0.0.1:18899",
  "content-type": "application/json",
};

// The anchor this probe keeps between runs, as a browser's localStorage would.
const anchorPath = anchorFile ?? `${fx}/anchor/probe-anchor-${who}.json`;
const readAnchor = () => {
  try {
    return JSON.parse(fs.readFileSync(anchorPath, "utf8"));
  } catch {
    return undefined;
  }
};

if (action === "witness") {
  const anchor = readAnchor();
  const res = await fetch(`${base}/integrity/witness`, {
    method: "POST",
    headers,
    body: JSON.stringify(anchor ? { anchor } : {}),
  });
  const body = await res.json();
  const s = body.signing;
  console.log("witness", res.status, "receipt-status", body.status, "head-seq", body.head?.seq);
  if (!s) {
    console.log("signing: null");
    process.exit(0);
  }
  console.log(
    `signing: period ${s.period} key ${s.publicKey.slice(0, 12)} anchor ${s.anchor}` +
      (s.alertSeq !== undefined ? ` alertSeq ${s.alertSeq}` : ""),
  );
  console.log(
    "lineage:",
    s.lineage.map((r) => `${r.period}${r.handover ? "(h)" : ""}`).join(" "),
    "| signed head:",
    s.head ? `#${s.head.seq} period ${s.head.period} ${s.head.kind}` : "none",
  );
  // Keep the key, as the dashboard's first-use trust does; on a contradiction keep the old one.
  if (s.anchor !== "contradicted") {
    fs.writeFileSync(
      anchorPath,
      JSON.stringify({ period: s.period, publicKey: s.publicKey, keyReceipt: s.keyReceipt }),
    );
  }
} else if (action === "verify") {
  const res = await fetch(`${base}/ledger/verify`, { method: "POST", headers, body: "{}" });
  const body = await res.json();
  const short = (v) =>
    v && {
      ok: v.ok,
      n: v.entriesChecked,
      reason: v.reason,
      alerts: v.alerts?.length,
    };
  const signing = (v) =>
    v && {
      est: v.established,
      ok: v.ok,
      period: v.currentPeriod,
      checked: v.periodsChecked,
      through: v.signedThroughSeq,
      breaks: v.breaks,
      problems: v.problems,
    };
  console.log("verify", res.status);
  console.log("organisation:", JSON.stringify(short(body)));
  console.log("org signing:", JSON.stringify(signing(body.signing)));
  console.log("installation:", JSON.stringify(short(body.installation)));
  console.log("inst signing:", JSON.stringify(signing(body.installation?.signing)));
} else if (action === "accept") {
  const anchor = readAnchor();
  const res = await fetch(`${base}/integrity/signing-accept`, {
    method: "POST",
    headers,
    body: JSON.stringify({ period: anchor.period, publicKey: anchor.publicKey }),
  });
  console.log("accept", res.status, JSON.stringify(await res.json()));
}
