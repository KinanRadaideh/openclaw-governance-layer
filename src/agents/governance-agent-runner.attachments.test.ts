// T47 3.2.3 (2026-11-27): a file attached in the governance dashboard was recorded in the
// ledger and never reached the agent ("I don't see any attached file"). OpenClaw's own chat
// delivers attachments through `parseMessageWithAttachments`; the governance runner now hands
// its files to the same parser and passes what it returns to the run, as the gateway's own
// `agent` method does.
import { afterEach, describe, expect, it, vi } from "vitest";

const command = vi.hoisted(() => ({ run: vi.fn() }));
const attachments = vi.hoisted(() => ({ parse: vi.fn() }));

vi.mock("../commands/agent.js", () => ({ agentCommandFromIngress: command.run }));
vi.mock("../cli/deps.js", () => ({ createDefaultDeps: () => ({}) }));
vi.mock("../gateway/chat-attachments.js", () => ({
  parseMessageWithAttachments: attachments.parse,
}));

const { installGovernanceAgentRunner } = await import("./governance-agent-runner.js");
const { clearAgentRunner, runAgentPrompt } = await import("../governance/agent-runner.js");

afterEach(() => {
  clearAgentRunner();
  command.run.mockReset();
  attachments.parse.mockReset();
});

const request = {
  agentId: "main",
  sessionKey: "agent:main:governance:user1",
  message: "What does the attached file say?",
  runId: "run-attach-1",
};

const note = {
  content: Buffer.from("t47 note").toString("base64"),
  mimeType: "text/plain",
  fileName: "t47-note.txt",
};

describe("files sent with a governance prompt reach the agent", () => {
  it("passes them through OpenClaw's attachment parser and on to the run", async () => {
    installGovernanceAgentRunner();
    const media = [
      { path: "/state/media/inbound/abc", url: "media://inbound/abc", contentType: "text/plain" },
    ];
    attachments.parse.mockResolvedValueOnce({
      message: "What does the attached file say?\n[media attached: media://inbound/abc]",
      images: [],
      imageOrder: [],
      media,
      offloadedRefs: [],
    });
    command.run.mockResolvedValueOnce({ payloads: [{ text: "It says t47 note." }] });

    const outcome = await runAgentPrompt({ ...request, files: [note] });

    expect(attachments.parse).toHaveBeenCalledWith(
      request.message,
      [{ type: "file", mimeType: "text/plain", fileName: "t47-note.txt", content: note.content }],
      expect.objectContaining({ acceptNonImage: true }),
    );
    expect(command.run).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "What does the attached file say?\n[media attached: media://inbound/abc]",
        images: [],
        imageOrder: [],
        media,
      }),
      expect.anything(),
      expect.anything(),
    );
    expect(outcome).toMatchObject({ ok: true, reply: "It says t47 note." });
  });

  it("leaves a prompt without files exactly as it was", async () => {
    installGovernanceAgentRunner();
    command.run.mockResolvedValueOnce({ payloads: [{ text: "ok" }] });

    await runAgentPrompt(request);

    expect(attachments.parse).not.toHaveBeenCalled();
    const opts = command.run.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(opts.message).toBe(request.message);
    expect(opts).not.toHaveProperty("images");
    expect(opts).not.toHaveProperty("media");
  });

  it("does not start the run when a file cannot be handed over, and says why", async () => {
    installGovernanceAgentRunner();
    attachments.parse.mockRejectedValueOnce(new Error("attachment t47-note.txt: empty payload"));

    const outcome = await runAgentPrompt({ ...request, files: [note] });

    expect(command.run).not.toHaveBeenCalled();
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toContain("empty payload");
  });
});
