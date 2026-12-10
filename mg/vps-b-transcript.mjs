// Read-only: prints the newest transcript messages of one agent (T47 finding B, 2026-12-09).
// Run on the VPS: node vps-b-transcript.mjs [agentId] [count]
import { execSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

const agentId = process.argv[2] ?? "zebra-quill";
const count = Number(process.argv[3] ?? 40);
const files = process.env.AGENT_DB
  ? [process.env.AGENT_DB]
  : execSync(
      `find /root /home /opt /var -name openclaw-agent.sqlite -path '*${agentId}*' 2>/dev/null || true`,
      { encoding: "utf8" },
    )
      .split("\n")
      .filter(Boolean);
if (files.length === 0) {
  console.log(`no openclaw-agent.sqlite found for ${agentId}`);
}

const short = (value) => (typeof value === "string" ? value.slice(0, 8) : "-");
const textOf = (message) => {
  const content = message?.content;
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((block) => (block?.type === "text" && typeof block.text === "string" ? block.text : ""))
    .join(" ");
};

for (const file of files) {
  console.log(`\n=== ${file}`);
  const db = new DatabaseSync(file, { readOnly: true });
  const rows = db
    .prepare(
      "SELECT session_id, seq, created_at, event_json FROM transcript_events ORDER BY created_at DESC, seq DESC LIMIT ?",
    )
    .all(count)
    .toReversed();
  for (const row of rows) {
    let event;
    try {
      event = JSON.parse(row.event_json);
    } catch {
      console.log(`${row.seq} (unparsable)`);
      continue;
    }
    const message = event?.message;
    const time = new Date(row.created_at).toISOString().slice(11, 19);
    const text = textOf(message).replace(/\s+/g, " ").trim();
    console.log(
      [
        time,
        `sid=${short(row.session_id)}`,
        `#${row.seq}`,
        event?.type ?? "-",
        `id=${short(event?.id)}`,
        `parent=${short(event?.parentId)}`,
        `role=${message?.role ?? "-"}`,
        `stop=${message?.stopReason ?? "-"}`,
        `model=${message?.model ?? "-"}`,
        `idem=${message?.idempotencyKey ?? "-"}`,
        `abort=${message?.openclawAbort ? message.openclawAbort.origin : "-"}`,
        `len=${text.length}`,
        JSON.stringify(text.slice(0, 50)),
      ].join(" "),
    );
  }
  db.close();
}
