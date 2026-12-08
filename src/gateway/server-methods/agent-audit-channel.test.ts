// T47 finding M (2026-12-08): a command-line prompt was recorded as "prompt via webchat".
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { auditChannelForAgentRun } from "./agent-audit-channel.js";

const client = (info: Record<string, unknown> | undefined) =>
  (info ? { connect: { client: info } } : undefined) as never;

describe("the surface a Gateway agent run is recorded under", () => {
  it('names a command-line run on the internal channel "cli"', () => {
    expect(auditChannelForAgentRun(client({ id: "cli", mode: "cli" }), "webchat")).toBe("cli");
  });

  it('names the ACP bridge "acp"', () => {
    expect(
      auditChannelForAgentRun(client({ id: "cli", mode: "cli", displayName: "ACP" }), "webchat"),
    ).toBe("acp");
  });

  it("nothing else changes: the Chat page, other channels and in-process runs keep their own", () => {
    // OpenClaw's Chat page: a webchat client on the internal channel.
    expect(auditChannelForAgentRun(client({ id: "webchat", mode: "webchat" }), "webchat")).toBe(
      undefined,
    );
    // The command line delivering to a real channel: that channel is recorded.
    expect(auditChannelForAgentRun(client({ id: "cli", mode: "cli" }), "discord")).toBe(undefined);
    // A backend client (the command line with a model override) and an in-process run.
    expect(
      auditChannelForAgentRun(client({ id: "gateway-client", mode: "backend" }), "webchat"),
    ).toBe(undefined);
    expect(auditChannelForAgentRun(client(undefined), "webchat")).toBe(undefined);
  });

  it("is passed to the run and used by the ledger, and public ingress cannot set it", async () => {
    const phase = await readFile(
      new URL("./agent-run-execution-phase.ts", import.meta.url),
      "utf8",
    );
    expect(phase).toContain("auditChannelForAgentRun(");
    expect(phase).toContain("...(auditChannel ? { auditChannel } : {})");
    const command = await readFile(
      new URL("../../agents/agent-command.ts", import.meta.url),
      "utf8",
    );
    expect(command).toContain(
      "channel: initialOpts.auditChannel ?? initialOpts.messageChannel ?? initialOpts.channel",
    );
    expect(command).toContain("auditChannel: undefined,");
  });
});
