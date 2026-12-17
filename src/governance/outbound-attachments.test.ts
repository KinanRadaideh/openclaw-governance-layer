// M11 (Kinan, 2026-12-17): a file a message attaches is judged as a read of that file. Until
// today the recipient was judged and the file was not, so a path denial (`.env`) did not apply to
// a file sent out. Every test below that expects a refusal, or a path entry, fails without it.
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearRuntimeConfigSnapshot,
  setRuntimeConfigSnapshot,
} from "../config/runtime-snapshot.js";
import { buildAgentPeerSessionKey } from "../routing/session-key.js";
import { tailLedger } from "./audit-ledger.js";
import {
  attachedFilePath,
  attachedWebAddress,
  attachmentBase,
  attachmentSlots,
  inHostMediaStore,
  resetHostMediaRootsForTest,
} from "./outbound-attachments.js";
import {
  ATTACHED_ADDRESS_RULE_ID,
  ATTACHMENT_REFUSED_RULE_ID,
  HOST_MEDIA_RULE_ID,
} from "./outbound-gate.js";
import { OUTBOUND_SECRET_RULE_ID } from "./outbound-messaging.js";
import { evaluateGovernancePolicy } from "./policy-engine.js";
import { addRule, setMode } from "./policy-store.js";
import { seedGroupWithAgents } from "./test-group.js";

const ACTOR = { name: "test-operator", role: "root" } as const;
const SESSION = buildAgentPeerSessionKey({
  agentId: "agent-a",
  channel: "discord",
  peerKind: "channel",
  peerId: "1234567890",
});
const REASON = "attached to this message is not covered by a path rule";

let dir: string;
let workspace: string;
let outside: string;
let state: string;
let group: string;
const savedStateDir = process.env.OPENCLAW_STATE_DIR;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-attach-"));
  workspace = await realpath(await mkdtemp(join(tmpdir(), "governance-attach-ws-")));
  outside = await realpath(await mkdtemp(join(tmpdir(), "governance-attach-out-")));
  state = await realpath(await mkdtemp(join(tmpdir(), "governance-attach-state-")));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  process.env.OPENCLAW_STATE_DIR = state;
  resetHostMediaRootsForTest();
  group = await seedGroupWithAgents(["agent-a"]);
  await setMode(group, "enforce", ACTOR);
  await writeFile(join(workspace, "report.txt"), "numbers");
  await writeFile(join(workspace, ".env"), "TOKEN=x");
  await writeFile(join(outside, "payroll.xlsx"), "salaries");
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  if (savedStateDir === undefined) {
    delete process.env.OPENCLAW_STATE_DIR;
  } else {
    process.env.OPENCLAW_STATE_DIR = savedStateDir;
  }
  resetHostMediaRootsForTest();
  for (const path of [dir, workspace, outside, state]) {
    await rm(path, { recursive: true, force: true });
  }
});

const judge = (params: Record<string, unknown>) =>
  evaluateGovernancePolicy(
    { toolName: "message", params: { action: "send", ...params } },
    { sessionKey: SESSION, cwd: workspace },
  );

type Decision = Awaited<ReturnType<typeof evaluateGovernancePolicy>>;

function verdict(decision: Decision): string {
  if (!decision) {
    return "allow";
  }
  if ("block" in decision) {
    return "block";
  }
  return "requireApproval" in decision ? "ask" : "allow";
}

const reason = (decision: Decision) =>
  decision && "block" in decision ? decision.blockReason : "";
const handedOn = (decision: Decision) =>
  decision && "params" in decision ? decision.params : undefined;
const same = (left: unknown, right: string) =>
  typeof left === "string" && resolve(left).toLowerCase() === resolve(right).toLowerCase();

describe("which file the host would send", () => {
  it("reads a value the way the host's media loader does", () => {
    const base = join(tmpdir(), "ws");
    expect(attachedFilePath("notes/a.txt", base)).toBe(join(base, "notes/a.txt"));
    expect(attachedFilePath("  MEDIA: notes/a.txt", base)).toBe(join(base, "notes/a.txt"));
    // The host does not drop a leading `@` (the gate's `read` does): judged as the host reads it.
    expect(attachedFilePath("@notes/a.txt", base)).toBe(join(base, "@notes/a.txt"));
    // `~` is the host's home (`resolveUserPath`, which honours `OPENCLAW_HOME`), which need not be
    // the account's (`os.homedir`, what the gate's `read` expands it to).
    const saved = process.env.OPENCLAW_HOME;
    process.env.OPENCLAW_HOME = join(tmpdir(), "openclaw-home");
    try {
      expect(attachedFilePath("~/a.txt", base)).toBe(join(tmpdir(), "openclaw-home", "a.txt"));
      expect(join(tmpdir(), "openclaw-home")).not.toBe(homedir());
    } finally {
      if (saved === undefined) {
        delete process.env.OPENCLAW_HOME;
      } else {
        process.env.OPENCLAW_HOME = saved;
      }
    }
    const absolute = join(tmpdir(), "x.png");
    expect(attachedFilePath(absolute, base)).toBe(absolute);
    expect(attachedFilePath(new URL(`file://${absolute.replaceAll("\\", "/")}`).href, base)).toBe(
      absolute,
    );
  });

  it("reads a relative file from the run's folder, else the agent's workspace, never the Gateway's", () => {
    expect(attachmentBase(workspace, "agent-a")).toBe(workspace);
    setRuntimeConfigSnapshot({
      agents: { list: [{ id: "agent-a", workspace: join(outside, "agent-a-home") }] },
    });
    try {
      expect(attachmentBase(undefined, "agent-a")).toBe(resolve(outside, "agent-a-home"));
    } finally {
      clearRuntimeConfigSnapshot();
    }
  });

  it("knows a web address the host would fetch, and nothing else (M13)", () => {
    expect(attachedWebAddress(" https://a.example/x.png ")).toBe("https://a.example/x.png");
    expect(attachedWebAddress("MEDIA: http://a.example/x")).toBe("http://a.example/x");
    for (const value of ["mxc://matrix.example/abc", "buffer://message-send/attachment", "a.png"]) {
      expect(attachedWebAddress(value)).toBeUndefined();
    }
  });

  it("leaves what is not a local file to the host", () => {
    for (const value of [
      "https://example.com/a.png",
      "http://example.com/a.png",
      "media://inbound/abc",
      "data:image/png;base64,AAAA",
      "   ",
    ]) {
      expect(attachedFilePath(value, tmpdir())).toBeUndefined();
    }
  });

  it("finds every field and spelling the host takes a file from, without touching the call", () => {
    const params = {
      media: "a",
      file_path: "b",
      mediaUrls: ["c", "https://x/y.png"],
      media_url: "d",
      attachments: [{ url: "e" }, { filePath: "f", name: "F" }, "not a record"],
      message: "hi",
    };
    const { params: copy, slots } = attachmentSlots(params);
    expect(slots.map((slot) => slot.value)).toEqual([
      "a",
      "b",
      "d",
      "c",
      "https://x/y.png",
      "e",
      "f",
    ]);
    for (const slot of slots) {
      slot.set(`judged-${slot.value}`);
    }
    expect(copy).toMatchObject({
      media: "judged-a",
      file_path: "judged-b",
      mediaUrls: ["judged-c", "judged-https://x/y.png"],
      attachments: [{ url: "judged-e" }, { filePath: "judged-f", name: "F" }, "not a record"],
      message: "hi",
    });
    expect(params.media).toBe("a");
    expect(params.mediaUrls[0]).toBe("c");
    expect(params.attachments[0]).toEqual({ url: "e" });
    expect(attachmentSlots({ mediaUrls: "single" }).slots.map((slot) => slot.value)).toEqual([
      "single",
    ]);
  });

  it("knows the host's own media folders, and not the agents' workspaces", async () => {
    expect(inHostMediaStore(join(state, "media", "outbound", "a.png"))).toBe(true);
    expect(inHostMediaStore(join(state, "canvas", "x.html"))).toBe(true);
    expect(inHostMediaStore(join(state, "delivery-queue-media", "q.bin"))).toBe(true);
    expect(inHostMediaStore(join(state, "workspace", "a.png"))).toBe(false);
    expect(inHostMediaStore(join(state, "sandboxes", "a.png"))).toBe(false);
    expect(inHostMediaStore(join(outside, "a.png"))).toBe(false);
  });
});

describe("the gate on a message that attaches a file", () => {
  it("sends a file from the agent's own folder, and hands on the path it judged", async () => {
    const decision = await judge({ path: "report.txt", text: "here" });
    expect(verdict(decision)).toBe("allow");
    expect(same(handedOn(decision)?.path, join(workspace, "report.txt"))).toBe(true);
    const entries = (await tailLedger(group, 5)).slice(-2);
    expect(entries.map((entry) => [entry.resourceKind, entry.resource, entry.decision])).toEqual([
      ["path", "report.txt", "allow"],
      ["command", "message:send:source", "allow"],
    ]);
  });

  it("refuses a file a denial names, in monitor too, and records the message as refused", async () => {
    for (const mode of ["enforce", "monitor"] as const) {
      await setMode(group, mode, ACTOR);
      const decision = await judge({ filePath: ".env", text: "config" });
      expect(verdict(decision)).toBe("block");
      expect(reason(decision)).toContain("core-tier deny rule");
      const entries = (await tailLedger(group, 5)).slice(-2);
      expect(entries.map((entry) => [entry.resource, entry.decision])).toEqual([
        [".env", "deny"],
        ["message:send:source", "deny"],
      ]);
      expect(entries[1]?.ruleId).toBe(ATTACHMENT_REFUSED_RULE_ID);
    }
  });

  it("refuses a file no rule lets the agent read, rather than asking", async () => {
    const file = join(outside, "payroll.xlsx");
    const decision = await judge({ media: file, text: "as asked" });
    expect(verdict(decision)).toBe("block");
    expect(reason(decision)).toContain(REASON);
    // Monitor records the refusal it would make and lets the message go.
    await setMode(group, "monitor", ACTOR);
    expect(verdict(await judge({ media: file, text: "as asked" }))).toBe("allow");
    expect((await tailLedger(group, 5)).at(-2)).toMatchObject({
      resourceKind: "path",
      decision: "deny",
    });
  });

  it("sends a file a path rule allows reading", async () => {
    await addRule(
      group,
      {
        resourceKind: "path",
        effect: "allow",
        access: "read",
        pattern: `^${outside.replaceAll("\\", "/").replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}/.*$`,
        description: "The shared folder",
      },
      ACTOR,
    );
    expect(verdict(await judge({ mediaUrls: [join(outside, "payroll.xlsx")], text: "x" }))).toBe(
      "allow",
    );
  });

  it("judges every file in a call, under every spelling, and refuses on any one", async () => {
    expect(
      verdict(await judge({ attachments: [{ path: "report.txt" }, { url: ".env" }], text: "x" })),
    ).toBe("block");
    expect(verdict(await judge({ file_path: ".env", text: "x" }))).toBe("block");
    expect(verdict(await judge({ mediaUrls: ["report.txt", "MEDIA:.env"], text: "x" }))).toBe(
      "block",
    );
  });

  it("follows a link out of the workspace, and hands the host the file it judged", async () => {
    await symlink(outside, join(workspace, "shared"), "junction");
    const refused = await judge({ path: "shared/payroll.xlsx", text: "x" });
    expect(verdict(refused)).toBe("block");
    expect(reason(refused)).toContain("payroll.xlsx");
    await addRule(
      group,
      {
        resourceKind: "path",
        effect: "allow",
        access: "read",
        pattern: ".*payroll\\.xlsx$",
        description: "Payroll",
      },
      ACTOR,
    );
    const allowed = await judge({ path: "shared/payroll.xlsx", text: "x" });
    expect(verdict(allowed)).toBe("allow");
    expect(same(handedOn(allowed)?.path, join(outside, "payroll.xlsx"))).toBe(true);
  });

  it("sends what the host made or received, by denials only, and records it", async () => {
    const media = join(state, "media", "outbound");
    await mkdir(media, { recursive: true });
    await writeFile(join(media, "chart.png"), "png");
    await writeFile(join(media, ".env"), "TOKEN=x");
    resetHostMediaRootsForTest();
    expect(verdict(await judge({ media: join(media, "chart.png"), text: "x" }))).toBe("allow");
    expect((await tailLedger(group, 5)).at(-2)).toMatchObject({
      resourceKind: "path",
      ruleId: HOST_MEDIA_RULE_ID,
      decision: "allow",
    });
    expect(verdict(await judge({ media: join(media, ".env"), text: "x" }))).toBe("block");
  });

  it("asks about an unlisted recipient as before, and binds the file on the approved call", async () => {
    const decision = await judge({ channel: "telegram", target: "999", path: "report.txt" });
    expect(verdict(decision)).toBe("ask");
    expect(same(handedOn(decision)?.path, join(workspace, "report.txt"))).toBe(true);
    // The person asked sees what goes with the message: the file as bound, and each link. (A
    // link carrying a credential never gets this far since 2026-12-18: it is refused.)
    const shown = await judge({
      channel: "telegram",
      target: "999",
      text: "see attached",
      path: "report.txt",
      mediaUrls: ["https://files.example.com/a.png?w=200"],
    });
    const detail = shown && "requireApproval" in shown ? shown.requireApproval.detail : "";
    expect(detail).toMatch(
      /Attached: .*report\.txt, https:\/\/files\.example\.com\/a\.png\?w=200/u,
    );
    expect(detail).toContain('Message: "see attached"');
  });

  it("judges from the agent's workspace when the call comes with no folder (as over HTTP)", async () => {
    setRuntimeConfigSnapshot({ agents: { list: [{ id: "agent-a", workspace }] } });
    try {
      const noFolder = (params: Record<string, unknown>) =>
        evaluateGovernancePolicy(
          { toolName: "message", params: { action: "send", text: "x", ...params } },
          { sessionKey: SESSION },
        );
      const sent = await noFolder({ path: "report.txt" });
      expect(verdict(sent)).toBe("allow");
      expect(same(handedOn(sent)?.path, join(workspace, "report.txt"))).toBe(true);
      expect((await tailLedger(group, 5)).at(-2)).toMatchObject({
        resource: "report.txt",
        decision: "allow",
      });
      expect(verdict(await noFolder({ path: ".env" }))).toBe("block");
    } finally {
      clearRuntimeConfigSnapshot();
    }
  });

  it("refuses a web address a network denial names, in monitor too (M13)", async () => {
    for (const mode of ["enforce", "monitor"] as const) {
      await setMode(group, mode, ACTOR);
      const decision = await judge({
        media: "http://169.254.169.254/latest/meta-data/",
        text: "x",
      });
      expect(verdict(decision)).toBe("block");
      expect(reason(decision)).toContain("core-tier deny rule");
      const entries = (await tailLedger(group, 5)).slice(-2);
      expect(entries.map((entry) => [entry.resourceKind, entry.resource, entry.decision])).toEqual([
        ["network", "169.254.169.254", "deny"],
        ["command", "message:send:source", "deny"],
      ]);
      expect(entries[1]?.ruleId).toBe(ATTACHMENT_REFUSED_RULE_ID);
    }
    await setMode(group, "enforce", ACTOR);
    await addRule(
      group,
      {
        resourceKind: "network",
        effect: "deny",
        pattern: "^collector\\.example$",
        description: "A known collector",
      },
      ACTOR,
    );
    for (const params of [
      { attachments: [{ url: "https://collector.example/p.png?d=abc" }] },
      { mediaUrls: ["MEDIA: https://collector.example/x"] },
    ]) {
      expect(verdict(await judge({ ...params, text: "x" }))).toBe("block");
    }
  });

  // Kinan, 2026-12-18: a link that carries a credential is refused, as a message whose text
  // carries one is (M7). The link would hand the credential to the site it names, or to the
  // chat platform and every recipient. Before, such a link was sent and only masked in the record.
  it("refuses a web address carrying a credential, in monitor too, and keeps it out of the record", async () => {
    const token = "abcdef0123456789abcdef0123456789";
    for (const mode of ["enforce", "monitor"] as const) {
      await setMode(group, mode, ACTOR);
      for (const params of [
        { mediaUrl: `https://images.example.com/cat.png?access_token=${token}` },
        { attachments: [{ url: `MEDIA: https://files.example.com/r.pdf?api_key=${token}` }] },
        { mediaUrls: [`https://admin:${token}@intranet.example.com/chart.png`] },
      ]) {
        const decision = await judge({ ...params, text: "x" });
        expect([mode, params, verdict(decision)]).toEqual([mode, params, "block"]);
        expect(reason(decision)).toContain("password, key or token");
        expect((await tailLedger(group, 1))[0]).toMatchObject({
          resource: "message:send:source",
          ruleId: OUTBOUND_SECRET_RULE_ID,
          decision: "deny",
        });
      }
    }
    expect(JSON.stringify(await tailLedger(group, 50))).not.toContain(token);
  });

  it("sends any other web address, recorded with its address (M13; nothing else changes)", async () => {
    const decision = await judge({
      mediaUrl: "https://images.example.com/cat.png?w=200&format=webp",
      text: "x",
    });
    expect(verdict(decision)).toBe("allow");
    expect(handedOn(decision)).toBeUndefined();
    const entry = (await tailLedger(group, 5)).at(-2);
    expect(entry).toMatchObject({
      resourceKind: "network",
      resource: "images.example.com",
      ruleId: ATTACHED_ADDRESS_RULE_ID,
      decision: "allow",
    });
    // A file path naming a token is a file, not a credential: judged as a read, as before.
    expect(verdict(await judge({ path: "token-notes.txt", text: "x" }))).not.toBe("block");
  });

  it("leaves a message with no local file exactly as it was", async () => {
    for (const params of [{ text: "hi" }, { media: "https://example.com/a.png", text: "hi" }]) {
      const decision = await judge(params);
      expect(verdict(decision)).toBe("allow");
      expect(handedOn(decision)).toBeUndefined();
    }
  });
});
