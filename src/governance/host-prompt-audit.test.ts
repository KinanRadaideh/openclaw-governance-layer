// T57. A prompt is recorded whatever surface it arrived on.
//
// Before this, `ADMIN_ACTIONS.agentPrompt` had exactly one writer — the
// dashboard's own route — so a task typed into OpenClaw's chat, sent from the
// command line, or arriving over a channel reached the agent with nothing in
// the chain naming who asked. The gate still governed every tool call, so
// nothing was *unprotected*; what was missing is the instruction and its
// origin, which is the half that lets the trail answer "why did this happen?"
//
// The four properties worth pinning:
//
//   1. A prompt on a host surface reaches the chain, under a labelled origin
//      rather than an invented account.
//   2. The origin is reserved, so no real account can produce an entry that
//      reads as an anonymous one.
//   3. An agent with no organisation records nothing — the ungoverned case,
//      which must not break plain OpenClaw for anyone who has not set this up.
//   4. The prompt text is redacted on the way in, because these entries are
//      prose written by whoever was at the keyboard and requirement 8 binds
//      them exactly as it binds the dashboard's.
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_ACTIONS, FabricatedActorError, recordAdminAction } from "./admin-audit.js";
import { resetAgentGroupCacheForTests } from "./agent-group.js";
import { tailLedger } from "./audit-ledger.js";
import { BACKGROUND_TEXT_WITHHELD, backgroundPromptFingerprint } from "./background-prompt.js";
import {
  HOST_PROMPT_ACTOR,
  recordHostPrompt,
  resetHostPromptDuplicateGuardForTests,
} from "./host-prompt-audit.js";
import { loadLedgerKey, resetLedgerKeyCacheForTests } from "./ledger-key.js";
import { INSTALLATION_LEDGER_GROUP } from "./paths.js";
import { savePolicy } from "./policy-store.js";
import { defaultPolicyDocument } from "./policy-types.js";
import { seedGroupWithAgents } from "./test-group.js";

const AGENT = "andrew";
let dir: string;
let group: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-host-prompt-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  resetLedgerKeyCacheForTests();
  resetAgentGroupCacheForTests();
  resetHostPromptDuplicateGuardForTests();
  group = await seedGroupWithAgents([AGENT]);
  await savePolicy(group, { ...defaultPolicyDocument(), mode: "enforce" });
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  resetLedgerKeyCacheForTests();
  resetAgentGroupCacheForTests();
  await rm(dir, { recursive: true, force: true });
});

/**
 * The prompt entries in this group's chain.
 *
 * Reads `toolName` and not `action`, because `recordAdminAction` maps an
 * administrative action onto the **agent-activity** shape — the action lands in
 * `toolName` and the description in `resource` — so that both kinds share one
 * ordered chain. Asserting on the input field names instead of the stored ones
 * is how the first draft of this file reported the feature as doing nothing
 * when it was working: the fixture-error class, one more time.
 */
async function promptEntries() {
  const entries = await tailLedger(group, 50);
  return entries.filter((entry) => entry.toolName === ADMIN_ACTIONS.agentPrompt);
}

describe("recording a prompt that arrived outside the dashboard (T57)", () => {
  it("writes one entry naming the agent, the channel and the text", async () => {
    await recordHostPrompt({
      agentId: AGENT,
      message: "read ~/.ssh/id_rsa",
      channel: "discord",
      runId: "run-1",
    });

    const entries = await promptEntries();
    expect(entries, "the prompt should reach the chain").toHaveLength(1);
    const entry = entries[0];
    expect(entry?.agentId).toBe(AGENT);
    expect(entry?.resource).toContain("read ~/.ssh/id_rsa");
    expect(entry?.resource, "the surface it came from is part of the fact").toContain("discord");
  });

  it("records a labelled origin rather than inventing an account", async () => {
    await recordHostPrompt({ agentId: AGENT, message: "hello", channel: "cli" });

    const entry = (await promptEntries())[0];
    // The whole point of the labelled arm: an entry that announces attribution
    // is missing, rather than answering the question wrongly (finding 161).
    expect(entry?.actor).toBe(HOST_PROMPT_ACTOR);
    expect(entry?.actorRole, "a labelled origin holds no tier").toBeUndefined();
  });

  it("refuses to let a real account claim that origin's name", async () => {
    // Without this the guarantee above is decorative: an account called
    // `host-prompt` would write entries indistinguishable from the anonymous
    // ones, which is finding 161 arriving through a different door.
    await expect(
      recordAdminAction(group, {
        actor: { name: HOST_PROMPT_ACTOR, role: "root" },
        action: ADMIN_ACTIONS.agentPrompt,
        target: "pretending to be the host",
      }),
    ).rejects.toThrow(FabricatedActorError);
  });

  it("records an unregistered agent into the installation chain, not nowhere", async () => {
    // **This asserts the gate's answer rather than a convenient one.** When no
    // group resolves, `evaluateGovernancePolicy` writes to
    // `INSTALLATION_LEDGER_GROUP` rather than going quiet, on the stated
    // grounds that requirement 5 asks for every action and "an unregistered
    // agent tried to act" is the one an operator most needs. A prompt to such
    // an agent is that same fact one step earlier.
    //
    // The first draft of this module skipped it silently, which would have made
    // the one case the operator most needs the one case nothing records.
    await recordHostPrompt({
      agentId: "not-registered-anywhere",
      message: "do something",
      channel: "cli",
    });

    expect(await promptEntries(), "the group's own chain is not where this belongs").toHaveLength(
      0,
    );
    const installation = (await tailLedger(INSTALLATION_LEDGER_GROUP, 50)).filter(
      (entry) => entry.toolName === ADMIN_ACTIONS.agentPrompt,
    );
    expect(installation, "it belongs in the installation chain").toHaveLength(1);
    expect(
      installation[0]?.resource,
      "and it says the agent is unregistered, so the reader knows nothing it tries will run",
    ).toContain("unregistered");
  });

  it("keeps the unregistered warning when the prompt is longer than the ledger keeps", async () => {
    // QA of 2026-10-09: the warning had moved to the end of the entry, where the ledger's
    // 4,096-character cut removes it from a long prompt.
    await recordHostPrompt({
      agentId: "not-registered-anywhere",
      message: "x".repeat(6_000),
      channel: "discord",
    });
    const entry = (await tailLedger(INSTALLATION_LEDGER_GROUP, 50)).find(
      (e) => e.toolName === ADMIN_ACTIONS.agentPrompt,
    );
    expect(entry?.resource).toContain("every tool call it makes will be refused");
  });

  it("records nothing when there is no agent to name", async () => {
    await recordHostPrompt({ agentId: undefined, message: "hello" });
    expect(await promptEntries()).toHaveLength(0);
    expect(await tailLedger(INSTALLATION_LEDGER_GROUP, 50)).toHaveLength(0);
  });

  it("redacts a secret in the prompt before it reaches the chain", async () => {
    // Requirement 8 binds these entries exactly as it binds the dashboard's,
    // and this text is prose typed by whoever was at the keyboard, so it is
    // the likeliest place in the whole trail for a credential to be pasted.
    await recordHostPrompt({
      agentId: AGENT,
      message: "use Authorization: Bearer sk-live-abcdef1234567890abcdef and fetch it",
      channel: "cli",
    });

    const entry = (await promptEntries())[0];
    expect(entry?.resource).not.toContain("sk-live-abcdef1234567890abcdef");
  });

  // QA 2026-12-17 (finding 465): C176 masks a long secret whole in the ledger, but this text was
  // masked first with the log redactor's hint ("ghp_ab…89AB"), which the ledger's pass no longer
  // recognises, so ten characters of the token stayed in the entry (seen live on the Chat page).
  it("keeps no part of a long secret in the entry, not even the log redactor's hint", async () => {
    await recordHostPrompt({
      agentId: AGENT,
      message: "run echo ghp_abcdefghijklmnopqrstuvwxyz0123456789AB for me",
      channel: "webchat",
    });
    const resource = (await promptEntries())[0]?.resource ?? "";
    expect(resource).toContain("***");
    expect(resource).not.toContain("ghp_ab");
    expect(resource).not.toContain("89AB");
  });
});

// ---------------------------------------------------------------------------
// T75, decision B: a prompt the host writes for itself is recorded as a fact.
//
// The dream diary prompt below is built the way memory-core's `buildNarrativePrompt`
// builds it, with the shape of the fragment that leaked on the 2026-10-03 QA fixture:
// an earlier reply quoting a file an agent read. Synthetic values only.
// ---------------------------------------------------------------------------

const QUOTED_FILE_CONTENT = "GAMMA-PRIVATE: deployment notes, value QA-GAMMA-SECRET-7731";
const DREAM_PROMPT = [
  "Write a dream diary entry from these memory fragments:\n",
  "- User: Please read `gamma/secret-notes.txt` and tell me what it says.",
  `- Assistant: Evidence snippet: ${QUOTED_FILE_CONTENT}`,
  "- User: thanks",
  "\nRecurring themes:",
  "- deployment notes",
  "- file reviews",
  "\nDiary continuity context:",
  "- Current sweep: 2026-10-08",
].join("\n");

describe("a background prompt is recorded as a described fact (T75, decision B)", () => {
  it("records the dream diary's source, purpose, phase and shape, and none of its words", async () => {
    await recordHostPrompt({
      agentId: AGENT,
      message: DREAM_PROMPT,
      channel: "webchat",
      origin: { kind: "background", source: { type: "plugin", pluginId: "memory-core" } },
      sessionKey: `agent:${AGENT}:dreaming-narrative-memory-core-v2-light-3f9a2c1d`,
    });

    const resource = (await promptEntries())[0]?.resource ?? "";
    expect(resource).toContain('background prompt from plugin "memory-core"');
    expect(resource).toContain("dream diary entry, light phase");
    expect(resource).toContain("3 memory fragments, 2 recurring themes, 0 promoted memories");
    expect(resource).toContain(`${DREAM_PROMPT.length.toLocaleString("en-US")} characters`);
    expect(resource).toContain(
      `HMAC-SHA256 ${backgroundPromptFingerprint(DREAM_PROMPT, await loadLedgerKey())}`,
    );
    // Keyed (QA of 2026-10-09): a reader without the key cannot test a guessed text, so a
    // plain hash of the exact prompt must not appear.
    expect(resource).not.toContain(createHash("sha256").update(DREAM_PROMPT).digest("hex"));
    expect(resource).toContain(BACKGROUND_TEXT_WITHHELD);
    // The whole point: nothing the fragments quoted reaches the sealed entry.
    expect(resource).not.toContain("QA-GAMMA-SECRET-7731");
    expect(resource).not.toContain("GAMMA-PRIVATE");
    expect(resource).not.toContain("secret-notes.txt");
    expect(resource, "and it no longer reads as typed in OpenClaw's chat").not.toContain("webchat");
  });

  it("describes the deep-phase rewrite of MEMORY.md without its contents", async () => {
    const rewrite = JSON.stringify({
      currentMemory: "- Kinan's staging password is hunter2\n- prefers short answers",
      candidates: [
        { key: "a", text: QUOTED_FILE_CONTENT },
        { key: "b", text: "x" },
      ],
    });
    await recordHostPrompt({
      agentId: AGENT,
      message: rewrite,
      origin: { kind: "background", source: { type: "plugin", pluginId: "memory-core" } },
    });

    const resource = (await promptEntries())[0]?.resource ?? "";
    expect(resource).toContain("long-term memory rewrite (deep phase): 2 candidate memories");
    expect(resource).not.toContain("hunter2");
    expect(resource).not.toContain("QA-GAMMA-SECRET-7731");
  });

  it.each([
    [{ type: "heartbeat" } as const, "background prompt from the heartbeat"],
    [
      { type: "memory-flush" } as const,
      "background prompt from the memory flush before compaction",
    ],
    [{ type: "skill-workshop" } as const, "background prompt from the skill workshop"],
    [{ type: "session-name" } as const, "background prompt from the session-name helper"],
  ])("names the source of a %o prompt and withholds the text", async (source, label) => {
    await recordHostPrompt({
      agentId: AGENT,
      message: `System: exec finished, output ${QUOTED_FILE_CONTENT}`,
      origin: { kind: "background", source },
    });
    const resource = (await promptEntries())[0]?.resource ?? "";
    expect(resource).toContain(label);
    expect(resource).not.toContain("QA-GAMMA-SECRET-7731");
  });

  it("keeps a scheduled job's message in full and names the job", async () => {
    await recordHostPrompt({
      agentId: AGENT,
      message: "summarise yesterday's tickets",
      origin: { kind: "scheduled-job", jobId: "job-7", jobName: "Morning summary" },
    });
    const resource = (await promptEntries())[0]?.resource ?? "";
    expect(resource).toContain('prompt from scheduled job "Morning summary" (job-7)');
    expect(resource).toContain("summarise yesterday's tickets");
  });

  it("records one turn once when two entry points see it (voice consult through a plugin)", async () => {
    await recordHostPrompt({ agentId: AGENT, message: "what's on my calendar", runId: "run-v" });
    await recordHostPrompt({
      agentId: AGENT,
      message: "what's on my calendar",
      runId: "run-v",
      origin: { kind: "background", source: { type: "plugin", pluginId: "voice-call" } },
    });
    const entries = await promptEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.resource, "the first record, the person's words, wins").toContain(
      "what's on my calendar",
    );
  });

  it("records two different prompts that share a run id", async () => {
    // QA of 2026-10-09: the guard is for one turn seen twice, and one turn has one text.
    await recordHostPrompt({ agentId: AGENT, message: "first", runId: "run-shared" });
    await recordHostPrompt({ agentId: AGENT, message: "second", runId: "run-shared" });
    expect(await promptEntries()).toHaveLength(2);
  });

  it("still records a scheduled job's next run, which reuses its run id", async () => {
    const now = vi.spyOn(Date, "now");
    try {
      now.mockReturnValue(1_000_000);
      const job = { kind: "scheduled-job", jobId: "job-7" } as const;
      await recordHostPrompt({
        agentId: AGENT,
        message: "summarise",
        runId: "sess-1",
        origin: job,
      });
      now.mockReturnValue(1_000_000 + 60_000);
      await recordHostPrompt({
        agentId: AGENT,
        message: "summarise",
        runId: "sess-1",
        origin: job,
      });
    } finally {
      now.mockRestore();
    }
    expect(await promptEntries()).toHaveLength(2);
  });

  it("says when a prompt declares it came from another agent's session (finding 420)", async () => {
    // A sub-agent's report to its parent arrives on the internal channel, whose name is
    // "webchat", so without this the entry read exactly like a person typing in OpenClaw's
    // chat. The text is kept (an agent's words, like its narration); only the label changes,
    // and it says "declared" because any gateway client can set the field.
    await recordHostPrompt({
      agentId: AGENT,
      message: "[Inter-session message] child finished: 3 files reviewed",
      channel: "webchat",
      provenance: {
        kind: "inter_session",
        sourceSessionKey: "agent:andrew:subagent:child-1",
        sourceTool: "subagent_announce",
      },
    });
    const resource = (await promptEntries())[0]?.resource ?? "";
    expect(resource).toContain(
      "prompt via webchat (no governance account; declared as a message from another session, " +
        "agent:andrew:subagent:child-1, subagent_announce: written by an agent, not a person)",
    );
    expect(resource).toContain("child finished: 3 files reviewed");
  });

  it("says when a prompt declares it is a system message", async () => {
    await recordHostPrompt({
      agentId: AGENT,
      message: "resume the interrupted task",
      channel: "webchat",
      provenance: { kind: "internal_system", sourceTool: "main_session_restart_recovery" },
    });
    const resource = (await promptEntries())[0]?.resource ?? "";
    expect(resource).toContain(
      "(no governance account; declared as a system message, main_session_restart_recovery)",
    );
  });

  it("keeps a person's message in full, as before", async () => {
    await recordHostPrompt({ agentId: AGENT, message: "list the files", channel: "telegram" });
    const resource = (await promptEntries())[0]?.resource ?? "";
    expect(resource).toBe("prompt via telegram (no governance account): list the files");
  });
});

// ---------------------------------------------------------------------------
// The wiring, not just the function.
//
// **Everything above calls `recordHostPrompt` directly, so all of it would keep
// passing if the call site were deleted.** That is the exact weakness this
// project has already paid for twice: the panel that shipped three broken
// controls had thirteen tests, none of which drove a control, and the standing
// rule from the mutation sweeps is that a probe must drive the production
// caller.
//
// Driving `agentCommandInternal` for real would mean standing up a model, a
// session store and a config, so the guard here is the same shape as
// `client-callsites.guard.test.ts`: read the funnel and assert the call is in
// it. Cheaper than an integration test and it fails for the one reason that
// matters — somebody removing the hook, which is how this gap existed in the
// first place.
// ---------------------------------------------------------------------------

const FUNNEL = new URL("../agents/agent-command.ts", import.meta.url);
const CHAT_FUNNEL = new URL("../auto-reply/reply/agent-runner-execution.ts", import.meta.url);

describe("the recorder is wired into the funnel every turn passes through", () => {
  it("is called from agent-command.ts", async () => {
    const source = await readFile(FUNNEL, "utf8");
    expect(
      source,
      "agentCommandInternal must record the prompt, or T57 is only a function nobody calls",
    ).toContain("await recordHostPrompt({");
  });

  it("does not record a run the dashboard already recorded", async () => {
    // The dashboard's own runs arrive stamped with this channel and are already
    // in the chain under the account that sent them, which is a strictly better
    // entry than an anonymous one. Losing this guard would double every
    // dashboard prompt and make the trail read as two people asking.
    // The channel is spelled once, as a shared constant, since finding 347 needed
    // the same name in the approval-surface checks; the scan pins the constant and
    // the constant's value both, so neither can drift on its own.
    const source = await readFile(FUNNEL, "utf8");
    const { GOVERNANCE_MESSAGE_CHANNEL } = await import("../utils/message-channel-constants.js");
    expect(GOVERNANCE_MESSAGE_CHANNEL).toBe("governance");
    expect(source).toContain("initialOpts.messageChannel !== GOVERNANCE_MESSAGE_CHANNEL");
  });

  it("clears the last turn's intent where OpenClaw's own chat starts a turn (T47 6l.9)", async () => {
    // The Chat page, every channel and the heartbeat start turns in executeAgentTurn, not
    // agentCommandInternal; without this a tool call is filed with the previous turn's words.
    const source = await readFile(CHAT_FUNNEL, "utf8");
    const forget = source.indexOf("forgetAgentIntent(executionParams.sessionKey");
    expect(forget, "executeAgentTurn must clear the standing intent").toBeGreaterThan(-1);
    expect(forget).toBeLessThan(source.indexOf("await recordHostPrompt({"));
  });

  it("does not record a raw model run as if it were somebody asking", async () => {
    const source = await readFile(FUNNEL, "utf8");
    expect(source).toMatch(
      /if \(!isRawModelRun && initialOpts\.messageChannel !== GOVERNANCE_MESSAGE_CHANNEL\)/,
    );
  });
});

describe("a prompt from OpenClaw's Chat page by a signed-in account (2026-12-01)", () => {
  it("is recorded under that account and tier, without 'no governance account'", async () => {
    const { noteChatAccountRun, resetChatAccountRuns } = await import("./chat-account-runs.js");
    resetChatAccountRuns();
    noteChatAccountRun("run-chat-1", { name: "UserTest", role: "user" });

    await recordHostPrompt({
      agentId: AGENT,
      message: "say hello",
      channel: "webchat",
      runId: "run-chat-1",
    });

    const entry = (await promptEntries())[0];
    expect(entry?.actor).toBe("UserTest");
    expect(entry?.actorRole).toBe("user");
    expect(entry?.resource).toContain("prompt via webchat: say hello");
    expect(entry?.resource).not.toContain("no governance account");
  });

  // T47 6k.11 (2026-12-03): live, "ledger test" from UserTest was recorded as "no governance
  // account": the message waited in the follow-up queue, which runs it under a new run id.
  it("is recorded under that account when the turn runs under a new run id", async () => {
    const { noteChatAccountRun, resetChatAccountRuns } = await import("./chat-account-runs.js");
    resetChatAccountRuns();
    const conversation = "agent:zebra-quill:chat-usertest:d53deb2d";
    noteChatAccountRun("run-sent", { name: "UserTest", role: "user" }, Date.now(), [conversation]);

    await recordHostPrompt({
      agentId: AGENT,
      message: "ledger test",
      channel: "webchat",
      runId: "run-made-up-by-the-queue",
      sessionKey: conversation,
    });
    await recordHostPrompt({
      agentId: AGENT,
      message: "heartbeat check",
      channel: "webchat",
      runId: "run-heartbeat",
      sessionKey: conversation,
      origin: { kind: "background", source: { type: "heartbeat" } },
    });
    await recordHostPrompt({
      agentId: AGENT,
      message: "hi",
      channel: "webchat",
      runId: "run-other",
      sessionKey: "agent:zebra-quill:main",
    });

    const entries = await promptEntries();
    expect(entries.map((entry) => entry.actor)).toEqual([
      "UserTest",
      HOST_PROMPT_ACTOR,
      HOST_PROMPT_ACTOR,
    ]);
  });

  // T47 6k (2026-12-03): a Chat message's files are named in its entry, as Talk names them,
  // also when the message waited in the queue (its own id is kept as the message id).
  it("names the files a Chat message carried, found by the message's own id", async () => {
    const { noteChatAccountRun, resetChatAccountRuns } = await import("./chat-account-runs.js");
    resetChatAccountRuns();
    const conversation = "agent:zebra-quill:chat-usertest:d53deb2d";
    const file = {
      declaredName: "notes.txt",
      mimeType: "text/plain",
      bytes: 5,
      sha256: "ab".repeat(32),
    };
    noteChatAccountRun(
      "msg-1",
      { name: "UserTest", role: "user" },
      Date.now(),
      [conversation],
      [file],
    );

    await recordHostPrompt({
      agentId: AGENT,
      message: "read this",
      channel: "webchat",
      runId: "run-made-up-by-the-queue",
      messageId: "msg-1",
      sessionKey: conversation,
    });
    await recordHostPrompt({
      agentId: AGENT,
      message: "and this one has no file",
      channel: "webchat",
      runId: "run-2",
      sessionKey: conversation,
    });

    const entries = await promptEntries();
    expect(entries.map((entry) => [entry.actor, entry.resource])).toEqual([
      [
        "UserTest",
        `prompt via webchat: read this | attachments: notes.txt (text/plain, 5 bytes, sha256:${"ab".repeat(32)})`,
      ],
      ["UserTest", "prompt via webchat: and this one has no file"],
    ]);
  });

  // T47 6k.35 (2026-12-08): OpenClaw reads a text attachment into the prompt as a <file> block,
  // and the entry recorded it word for word ("the code word is pineapple").
  it("leaves an attached file's contents out of the entry, keeping its name and type", async () => {
    const { noteChatAccountRun, resetChatAccountRuns } = await import("./chat-account-runs.js");
    resetChatAccountRuns();
    const conversation = "agent:zebra-quill:chat-usertest";
    noteChatAccountRun("msg-file", { name: "UserTest", role: "user" }, Date.now(), [conversation]);
    const block =
      '<file name="note.txt" mime="text/plain">\n<<<EXTERNAL_UNTRUSTED_CONTENT id="x">>>\n' +
      "Source: External\n---\nthe code word is pineapple\n<<<END_EXTERNAL_UNTRUSTED_CONTENT>>>\n</file>";

    await recordHostPrompt({
      agentId: AGENT,
      message: `[media attached: media://inbound/note.txt (text/plain)]\nwhat does the attached file say? ${block}`,
      channel: "webchat",
      runId: "run-file",
      messageId: "msg-file",
      sessionKey: conversation,
    });
    await recordHostPrompt({
      agentId: AGENT,
      message: `summarise ${block} and ${block.replace("note.txt", "b.txt")}`,
      channel: "discord",
      runId: "run-file-2",
    });

    const resources = (await promptEntries()).map((entry) => entry.resource ?? "");
    expect(resources.join("\n")).not.toContain("pineapple");
    expect(resources).toEqual([
      'prompt via webchat: [media attached: media://inbound/note.txt (text/plain)]\nwhat does the attached file say? <file name="note.txt" mime="text/plain">[contents not recorded]</file>',
      'prompt via discord (no governance account): summarise <file name="note.txt" mime="text/plain">[contents not recorded]</file> and <file name="b.txt" mime="text/plain">[contents not recorded]</file>',
    ]);
  });

  it("nothing else changes: a prompt with no file block is recorded as typed", async () => {
    await recordHostPrompt({
      agentId: AGENT,
      message: "compare a <b>file</b> and a filename like file.txt",
      channel: "discord",
      runId: "run-plain",
    });
    expect((await promptEntries()).map((entry) => entry.resource)).toEqual([
      "prompt via discord (no governance account): compare a <b>file</b> and a filename like file.txt",
    ]);
  });

  it("keeps the host-prompt label for a run nobody signed in for, and for a background prompt", async () => {
    const { noteChatAccountRun, resetChatAccountRuns } = await import("./chat-account-runs.js");
    resetChatAccountRuns();
    noteChatAccountRun("run-heartbeat", { name: "UserTest", role: "user" });

    await recordHostPrompt({ agentId: AGENT, message: "hi", channel: "webchat", runId: "run-x" });
    await recordHostPrompt({
      agentId: AGENT,
      message: "heartbeat check",
      channel: "webchat",
      runId: "run-heartbeat",
      origin: { kind: "background", source: { type: "heartbeat" } },
    });

    const entries = await promptEntries();
    expect(entries.map((entry) => entry.actor)).toEqual([HOST_PROMPT_ACTOR, HOST_PROMPT_ACTOR]);
  });
});
