// Decision 11, option A (Kinan, 2026-12-17): outbound messages are governed. Recipient rules
// (channel + target), unmatched sends put to a person under `enforce`, and a message carrying a
// credential refused. Until today the five sending tools were recorded as `ungoverned` and never
// judged (T8, D13 option B), so every test below that expects anything but "allow" with an
// `ungoverned` record fails on HEAD.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const resolveConversation = vi.hoisted(() => vi.fn());
vi.mock("../config/sessions/conversation-registry.js", () => ({
  resolveConversation,
  resolveConversationRegistryScope: (params: { agentId: string }) => ({ agentId: params.agentId }),
}));

import { buildAgentPeerSessionKey } from "../routing/session-key.js";
import { tailLedger } from "./audit-ledger.js";
import { BASELINE_MESSAGING_RULES, seedRuleId } from "./baseline-policy.js";
import {
  extractConversationRecipient,
  extractHeartbeatRecipient,
  extractMessageRecipients,
  extractSessionRecipient,
  OUTBOUND_SECRET_RULE_ID,
  outboundMessageCarriesSecret,
  outboundMessagePreview,
} from "./outbound-messaging.js";
import { evaluateGovernancePolicy } from "./policy-engine.js";
import {
  addRule,
  loadPolicy,
  policyFilePathForTests,
  savePolicy,
  setMode,
} from "./policy-store.js";
import { defaultPolicyDocument } from "./policy-types.js";
import { writeGovernanceJson } from "./state-file.js";
import { seedGroupWithAgents } from "./test-group.js";

const ACTOR = { name: "test-operator", role: "root" } as const;
const SECRET = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
const DISCORD_SESSION = buildAgentPeerSessionKey({
  agentId: "agent-a",
  channel: "discord",
  peerKind: "channel",
  peerId: "1234567890",
});

let dir: string;
let workspace: string;
let group: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-outbound-"));
  workspace = await mkdtemp(join(tmpdir(), "governance-outbound-ws-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  group = await seedGroupWithAgents(["agent-a"]);
  await setMode(group, "enforce", ACTOR);
  resolveConversation.mockReset();
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  await rm(dir, { recursive: true, force: true });
  await rm(workspace, { recursive: true, force: true });
});

const message = (params: Record<string, unknown>) => ({ toolName: "message", params });
const recipients = (params: Record<string, unknown>, sessionKey?: string) =>
  extractMessageRecipients(message(params), undefined, undefined, { sessionKey });

async function judge(
  toolName: string,
  params: Record<string, unknown>,
  sessionKey = DISCORD_SESSION,
) {
  return evaluateGovernancePolicy({ toolName, params }, { sessionKey, cwd: workspace });
}

function verdict(decision: Awaited<ReturnType<typeof evaluateGovernancePolicy>>): string {
  if (!decision) {
    return "allow";
  }
  if ("block" in decision) {
    return "block";
  }
  return "requireApproval" in decision ? "ask" : "allow";
}

describe("the recipients a message call names", () => {
  it("is the turn's own conversation when nothing that chooses a destination is named", async () => {
    expect(await recipients({ action: "send", text: "hi" })).toEqual(["message:send:source"]);
    expect(await recipients({ action: "react", messageId: "42", emoji: "👍" })).toEqual([
      "message:react:source",
    ]);
    expect(await recipients({ action: "send", text: "hi", silent: true })).toEqual([
      "message:send:source",
    ]);
  });

  // QA 2026-12-17 (finding 462): a thread id chooses the destination. Discord sends to
  // `channel:<threadId>` whatever the target says (`resolveDiscordOutboundTarget`), and upstream's
  // own source-reply check refuses "another thread". Only the turn's own thread is the source.
  it("judges a thread other than the turn's own, and takes the turn's own as the source", async () => {
    expect(
      await recipients({ action: "send", text: "hi", threadId: "9" }, DISCORD_SESSION),
    ).toEqual(["message:send:current:threadId=9"]);
    expect(
      await recipients(
        { action: "send", target: "1234567890", text: "hi", threadId: "9" },
        DISCORD_SESSION,
      ),
    ).toEqual(["message:send:source", "message:send:current:threadId=9"]);
    const threadSession = `${DISCORD_SESSION}:thread:777`;
    for (const threadId of ["777", 777, "1234567890"]) {
      expect(await recipients({ action: "send", text: "hi", threadId }, threadSession)).toEqual([
        "message:send:source",
      ]);
    }
    expect(
      await recipients({ action: "send", text: "hi", threadId: "778" }, threadSession),
    ).toEqual(["message:send:current:threadId=778"]);
  });

  it("names each target, on the channel named or the current one", async () => {
    expect(
      await recipients({ action: "send", channel: "Telegram", target: "123", text: "x" }),
    ).toEqual(["message:send:telegram:123"]);
    expect(await recipients({ action: "send", to: "#other", text: "x" })).toEqual([
      "message:send:current:#other",
    ]);
    expect(
      await recipients({ action: "send", channel: "slack", targets: ["C1", "C2"], text: "x" }),
    ).toEqual(["message:send:slack:C1", "message:send:slack:C2"]);
    expect(await recipients({ action: "channel-info", channelId: 555 })).toEqual([
      "message:channel-info:current:555",
    ]);
  });

  it("counts a target naming the session's own conversation as that conversation", async () => {
    for (const target of ["1234567890", "channel:1234567890", "discord:channel:1234567890"]) {
      expect(await recipients({ action: "send", target, text: "x" }, DISCORD_SESSION)).toEqual([
        "message:send:source",
      ]);
    }
    expect(
      await recipients(
        { action: "send", channel: "discord", target: "1234567890", text: "x" },
        DISCORD_SESSION,
      ),
    ).toEqual(["message:send:source"]);
  });

  it("does not, when another channel, account or Gateway is named, or another peer", async () => {
    const send = { action: "send", target: "1234567890", text: "x" };
    expect(await recipients({ ...send, channel: "telegram" }, DISCORD_SESSION)).toEqual([
      "message:send:telegram:1234567890",
    ]);
    expect(await recipients({ ...send, accountId: "other-bot" }, DISCORD_SESSION)).toEqual([
      "message:send:current:1234567890",
    ]);
    expect(
      await recipients(
        { ...send, gatewayUrl: "ws://elsewhere:1", gatewayToken: "t0k" },
        DISCORD_SESSION,
      ),
    ).toEqual([
      "message:send:current:1234567890",
      "message:send:current:gatewayUrl=ws://elsewhere:1",
    ]);
    expect(await recipients({ action: "send", target: "999", text: "x" }, DISCORD_SESSION)).toEqual(
      ["message:send:current:999"],
    );
    // A main session names no peer, so nothing is taken as its own conversation.
    expect(
      await recipients({ action: "send", target: "1234567890", text: "x" }, "agent:agent-a:main"),
    ).toEqual(["message:send:current:1234567890"]);
  });

  it("lists a field the gate cannot read as content, instead of assuming the source", async () => {
    expect(await recipients({ action: "send", chatId: "-100777", text: "x" })).toEqual([
      "message:send:current:chatId=-100777",
    ]);
    expect(
      await recipients({ action: "kick", channel: "discord", guildId: "1", userId: "2" }),
    ).toEqual(["message:kick:discord:guildId=1;userId=2"]);
  });

  it("never takes an action with no conversation, or a bare channel, as the source", async () => {
    expect(await recipients({ action: "broadcast", message: "x" })).toEqual([
      "message:broadcast:all:default",
    ]);
    expect(await recipients({ action: "send", channel: "telegram", text: "x" })).toEqual([
      "message:send:telegram:default",
    ]);
    expect(await recipients({ action: "send", accountId: "bot-2", text: "x" })).toEqual([
      "message:send:current:default",
    ]);
    expect(await recipients({ action: "made-up", text: "x" })).toEqual([
      "message:made-up:current:default",
    ]);
  });

  it("resolves a conversation reference to its channel and target", async () => {
    resolveConversation.mockReturnValue({ channel: "telegram", target: "123" });
    const ref = `conv_${"a".repeat(32)}`;
    const event = {
      toolName: "conversations_send",
      params: { conversationRef: ref, message: "x" },
    };
    expect(
      await extractConversationRecipient(event, undefined, undefined, { agentId: "agent-a" }),
    ).toEqual(["message:send:telegram:123"]);
    expect(resolveConversation).toHaveBeenCalledWith({ agentId: "agent-a" }, ref);
    resolveConversation.mockReturnValue(undefined);
    expect(
      await extractConversationRecipient(event, undefined, undefined, { agentId: "agent-a" }),
    ).toEqual([`message:send:unresolved:${ref}`]);
    resolveConversation.mockImplementation(() => {
      throw new Error("Invalid conversationRef");
    });
    expect(
      await extractConversationRecipient(event, undefined, undefined, { agentId: "agent-a" }),
    ).toEqual([`message:send:unresolved:${ref}`]);
  });

  it("names a session send's recipient in the order the tool resolves it", async () => {
    const session = (params: Record<string, unknown>) =>
      extractSessionRecipient({ toolName: "sessions_send", params: { message: "x", ...params } });
    expect(await session({ sessionKey: "agent:b:main", label: "l", agentId: "c" })).toEqual([
      "message:send:session:agent:b:main",
    ]);
    expect(await session({ label: "helper", agentId: "b" })).toEqual([
      "message:send:session:label=helper;agent=b",
    ]);
    expect(await session({ agentId: "b" })).toEqual(["message:send:session:agent=b"]);
    expect(await session({})).toEqual(["message:send:session:unresolved"]);
  });

  it("gives a heartbeat the operator's configured target", async () => {
    const beat = (notify: boolean) =>
      extractHeartbeatRecipient({ toolName: "heartbeat_respond", params: { notify } });
    expect(await beat(true)).toEqual(["message:send:heartbeat:configured"]);
    expect(await beat(false)).toEqual(["message:record:heartbeat:configured"]);
  });
});

describe("the credential check", () => {
  it("finds a credential in any text a person would read", () => {
    expect(outboundMessageCarriesSecret(message({ action: "send", text: `key ${SECRET}` }))).toBe(
      true,
    );
    expect(
      outboundMessageCarriesSecret(message({ action: "send", text: "my password is hunter2" })),
    ).toBe(true);
    expect(
      outboundMessageCarriesSecret(
        message({ action: "send", presentation: { blocks: [{ type: "text", text: SECRET }] } }),
      ),
    ).toBe(true);
    expect(
      outboundMessageCarriesSecret({
        toolName: "conversations_send",
        params: { conversationRef: "conv_x", message: `token=${SECRET}` },
      }),
    ).toBe(true);
    expect(
      outboundMessageCarriesSecret({
        toolName: "heartbeat_respond",
        params: { notify: true, summary: "ok", notificationText: `found ${SECRET}` },
      }),
    ).toBe(true);
    // Under any name the tool takes its text by, not only `message`.
    for (const alias of ["content", "text", "SendMessage"]) {
      expect(
        outboundMessageCarriesSecret({
          toolName: "sessions_send",
          params: { sessionKey: "agent:b:main", message: "", [alias]: `key ${SECRET}` },
        }),
      ).toBe(true);
    }
  });

  it("leaves ordinary text, and routing and media fields, alone", () => {
    for (const text of [
      "Hi Sam, the report is ready. See you at 5pm.",
      "Please reset your password using the link we sent.",
      "commit 7932ca6531e and e0d52e43b09 are pushed",
      "Order #123456789012 shipped.",
    ]) {
      expect(outboundMessageCarriesSecret(message({ action: "send", text }))).toBe(false);
    }
    expect(
      outboundMessageCarriesSecret(
        message({ action: "send", text: "hi", gatewayToken: SECRET, buffer: SECRET }),
      ),
    ).toBe(false);
  });

  it("shows the person asked the text, redacted", () => {
    expect(outboundMessagePreview(message({ action: "send", text: "the report is ready" }))).toBe(
      'Message: "the report is ready"',
    );
    expect(outboundMessagePreview(message({ action: "react", emoji: "" }))).toBe("");
    expect(outboundMessagePreview(message({ action: "send", text: "x".repeat(900) }))).toMatch(
      /^Message: "x{600}…"$/u,
    );
  });
});

describe("the gate on an outbound message", () => {
  it("asks before a send into another thread, which on Discord is another channel", async () => {
    expect(verdict(await judge("message", { action: "send", threadId: "555", text: "x" }))).toBe(
      "ask",
    );
  });

  it("lets the reply to the turn's own conversation go unasked", async () => {
    expect(verdict(await judge("message", { action: "send", text: "done" }))).toBe("allow");
    const entry = (await tailLedger(group, 5)).at(-1);
    expect(entry).toMatchObject({ decision: "allow", resource: "message:send:source" });
    expect(entry?.ruleId).toBe(seedRuleId(BASELINE_MESSAGING_RULES[0]!));
  });

  it("asks a person before sending to a recipient no rule names, and shows what is sent", async () => {
    const decision = await judge("message", {
      action: "send",
      channel: "telegram",
      targets: ["111", "222"],
      text: "quarterly numbers attached",
    });
    expect(verdict(decision)).toBe("ask");
    const approval =
      decision && "requireApproval" in decision ? decision.requireApproval : undefined;
    expect(approval?.title).toBe("Governance: message to an unlisted recipient");
    expect(approval?.detail).toContain('"message:send:telegram:111"');
    expect(approval?.detail).toContain("Also to: message:send:telegram:222");
    expect(approval?.detail).toContain('Message: "quarterly numbers attached"');
    const entries = (await tailLedger(group, 5)).slice(-2);
    expect(entries.map((entry) => [entry.resource, entry.decision])).toEqual([
      ["message:send:telegram:111", "ask"],
      ["message:send:telegram:222", "ask"],
    ]);
  });

  it("refuses an unlisted recipient outright under the strict ask setting", async () => {
    const doc = await loadPolicy(group);
    await savePolicy(group, { ...doc, ask: "off" });
    const decision = await judge("sessions_send", { agentId: "agent-b", message: "hello" });
    expect(verdict(decision)).toBe("block");
    expect((await tailLedger(group, 5)).at(-1)).toMatchObject({
      decision: "deny",
      resource: "message:send:session:agent=agent-b",
    });
  });

  it("sends to a recipient a rule names, whichever sending tool names it", async () => {
    await addRule(
      group,
      {
        resourceKind: "command",
        effect: "allow",
        pattern: "^message:send:telegram:123$",
        description: "The team's Telegram chat",
      },
      ACTOR,
    );
    expect(
      verdict(
        await judge("message", { action: "send", channel: "telegram", target: "123", text: "x" }),
      ),
    ).toBe("allow");
    resolveConversation.mockReturnValue({ channel: "telegram", target: "123" });
    const ref = `conv_${"b".repeat(32)}`;
    expect(verdict(await judge("conversations_send", { conversationRef: ref, message: "x" }))).toBe(
      "allow",
    );
    expect(verdict(await judge("conversations_turn", { conversationRef: ref, message: "x" }))).toBe(
      "allow",
    );
    // And only that one.
    expect(
      verdict(
        await judge("message", { action: "send", channel: "telegram", target: "124", text: "x" }),
      ),
    ).toBe("ask");
  });

  it("lets a heartbeat result and its notification through on the shipped rule", async () => {
    for (const notify of [true, false]) {
      expect(
        verdict(
          await judge("heartbeat_respond", {
            outcome: "ok",
            notify,
            summary: "all quiet",
            notificationText: "all quiet",
          }),
        ),
      ).toBe("allow");
    }
  });

  it("refuses a message carrying a credential even to its own conversation, and keeps it out of the record", async () => {
    const decision = await judge("message", { action: "send", text: `use ${SECRET}` });
    expect(verdict(decision)).toBe("block");
    const reason = decision && "block" in decision ? decision.blockReason : "";
    expect(reason).toContain("looks like a password, key or token");
    expect(reason).not.toContain(SECRET);
    const entry = (await tailLedger(group, 5)).at(-1);
    expect(entry).toMatchObject({
      decision: "deny",
      ruleId: OUTBOUND_SECRET_RULE_ID,
      resource: "message:send:source",
    });
    expect(JSON.stringify(await tailLedger(group, 20))).not.toContain("abcdefghijklmnop");
  });

  it("refuses it under monitor too, and whatever a rule allows", async () => {
    await addRule(
      group,
      {
        resourceKind: "command",
        effect: "allow",
        pattern: "^message:.*$",
        description: "Everything",
      },
      ACTOR,
    );
    await setMode(group, "monitor", ACTOR);
    expect(
      verdict(await judge("sessions_send", { sessionKey: "agent:b:main", message: `p ${SECRET}` })),
    ).toBe("block");
  });

  it("records an unlisted send under monitor and lets it go", async () => {
    await setMode(group, "monitor", ACTOR);
    expect(verdict(await judge("message", { action: "broadcast", message: "hello all" }))).toBe(
      "allow",
    );
    expect((await tailLedger(group, 5)).at(-1)).toMatchObject({
      decision: "ask",
      resource: "message:broadcast:all:default",
    });
  });
});

describe("nothing else changes", () => {
  it("leaves other tools' questions and verdicts as they were", async () => {
    expect(verdict(await judge("exec", { command: "pwd" }))).toBe("allow");
    const decision = await judge("exec", { command: "curl https://example.com" });
    const approval =
      decision && "requireApproval" in decision ? decision.requireApproval : undefined;
    expect(approval?.title).toBe("Governance: unlisted command");
    expect(approval?.detail).not.toContain("Message:");
    expect(approval?.detail).not.toContain("Also to:");
    // A command that merely mentions a key is judged by the command rules, not refused as a message.
    expect(verdict(await judge("exec", { command: `echo ${SECRET}` }))).toBe("ask");
  });
});

describe("an installation made before decision 11 gets the messaging rules once", () => {
  const legacy = () => ({ ...defaultPolicyDocument(), version: 5 as never, rules: [] });
  const messagingIds = BASELINE_MESSAGING_RULES.map((rule) => seedRuleId(rule));

  it("adds both rules to a version-5 document", async () => {
    await writeGovernanceJson(policyFilePathForTests(group), legacy());
    const ids = new Set((await loadPolicy(group)).rules.map((rule) => rule.id));
    expect(messagingIds.every((id) => ids.has(id))).toBe(true);
    expect(verdict(await judge("message", { action: "send", text: "done" }))).toBe("allow");
  });

  it("does not bring a rule back after an Administrator removed it", async () => {
    await writeGovernanceJson(policyFilePathForTests(group), legacy());
    const upgraded = await loadPolicy(group);
    await savePolicy(group, {
      ...upgraded,
      rules: upgraded.rules.filter((rule) => rule.id !== messagingIds[0]),
    });
    expect((await loadPolicy(group)).rules.some((rule) => rule.id === messagingIds[0])).toBe(false);
    expect(verdict(await judge("message", { action: "send", text: "done" }))).toBe("ask");
  });

  it("ships them in a fresh installation", async () => {
    const ids = new Set((await loadPolicy(group)).rules.map((rule) => rule.id));
    expect(messagingIds.every((id) => ids.has(id))).toBe(true);
    expect(messagingIds).toHaveLength(2);
  });
});
