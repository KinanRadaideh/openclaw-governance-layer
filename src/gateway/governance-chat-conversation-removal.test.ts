// T47 6m.6 (2026-12-09): a recreated `deltest2` read its predecessor's Chat page conversation.
// T47 6m.8 (2026-12-10): ROOT deleted `deltest3` mid-story, and the story ran on and streamed to the
// deleted account's page. Account deletion now stops the account's running Chat answers, then runs
// OpenClaw's `sessions.delete` for every conversation held under the deleted name, on every agent,
// and touches nobody else's.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import type { ChatAbortOps } from "./chat-abort.js";

const aborted = vi.hoisted(() => [] as Array<{ runId: string; stopReason?: string }>);
vi.mock("./chat-abort.js", () => ({
  abortChatRunById: (
    ops: { chatAbortControllers: Map<string, unknown> },
    params: { runId: string; stopReason?: string },
  ) => {
    aborted.push({ runId: params.runId, stopReason: params.stopReason });
    return { aborted: ops.chatAbortControllers.has(params.runId) };
  },
}));

import {
  accountChatConversations,
  removeAccountChatConversations,
  stopAccountChatRuns,
} from "./governance-chat-conversation-removal.js";
import type { GatewayRequestContext, GatewayRequestHandler } from "./server-methods/types.js";

const cfg = {
  agents: { list: [{ id: "zebra-quill" }, { id: "test1" }] },
} as unknown as OpenClawConfig;

const stores: Record<string, string[]> = {
  "zebra-quill": [
    "agent:zebra-quill:chat-deltest2",
    "agent:zebra-quill:chat-deltest2:4f1c",
    "agent:zebra-quill:chat-deltest20",
    "agent:zebra-quill:chat-usertest",
    "agent:zebra-quill:main",
  ],
  test1: ["agent:test1:chat-deltest2", "agent:test1:chat-admin1"],
};
const sessionKeys = (agentId: string) => stores[agentId] ?? [];
const context = { getRuntimeConfig: () => cfg } as unknown as GatewayRequestContext;
const deleted = vi.fn<GatewayRequestHandler>(async ({ respond }) => {
  respond(true, { ok: true, deleted: true }, undefined);
});

function runs(entries: Record<string, string>): ChatAbortOps {
  return {
    chatAbortControllers: new Map(
      Object.entries(entries).map(([runId, sessionKey]) => [runId, { sessionKey }]),
    ),
  } as unknown as ChatAbortOps;
}

beforeEach(() => {
  aborted.length = 0;
  deleted.mockClear();
});

describe("a deleted account's Chat page conversations", () => {
  it("are the conversations under its name on every agent, and no one else's", () => {
    expect(accountChatConversations("deltest2", cfg, sessionKeys)).toEqual([
      { agentId: "zebra-quill", sessionKey: "agent:zebra-quill:chat-deltest2" },
      { agentId: "zebra-quill", sessionKey: "agent:zebra-quill:chat-deltest2:4f1c" },
      { agentId: "test1", sessionKey: "agent:test1:chat-deltest2" },
    ]);
  });

  it("are each deleted with OpenClaw's own sessions.delete, transcript included", async () => {
    const result = await removeAccountChatConversations("deltest2", context, deleted, {
      sessionKeys,
    });

    expect(result).toEqual({ removed: 3, failed: [] });
    expect(deleted.mock.calls.map(([options]) => options.params)).toEqual([
      { key: "agent:zebra-quill:chat-deltest2", agentId: "zebra-quill", deleteTranscript: true },
      {
        key: "agent:zebra-quill:chat-deltest2:4f1c",
        agentId: "zebra-quill",
        deleteTranscript: true,
      },
      { key: "agent:test1:chat-deltest2", agentId: "test1", deleteTranscript: true },
    ]);
  });

  it("are reported, not dropped, when OpenClaw refuses one", async () => {
    const handler = vi.fn<GatewayRequestHandler>(async ({ params, respond }) => {
      const key = (params as { key: string }).key;
      if (key === "agent:test1:chat-deltest2") {
        respond(false, undefined, {
          code: "UNAVAILABLE",
          message: "Session agent:test1:chat-deltest2 is still active; try again.",
        } as never);
        return;
      }
      respond(true, { ok: true, deleted: true }, undefined);
    });

    const result = await removeAccountChatConversations("deltest2", context, handler, {
      sessionKeys,
    });

    expect(result.removed).toBe(2);
    expect(result.failed).toEqual([
      "agent:test1:chat-deltest2: Session agent:test1:chat-deltest2 is still active; try again.",
    ]);
  });

  it("nothing else changes: an account with no Chat conversations deletes nothing", async () => {
    const result = await removeAccountChatConversations("viewer1", context, deleted, {
      sessionKeys,
    });

    expect(result).toEqual({ removed: 0, failed: [] });
    expect(deleted).not.toHaveBeenCalled();
  });
});

describe("a deleted account's running Chat answers (T47 6m.8)", () => {
  it("are stopped, and only that account's", () => {
    const ops = runs({
      "run-story": "agent:zebra-quill:chat-deltest3",
      "run-new-chat": "agent:test1:chat-deltest3:9a2b",
      "run-other": "agent:zebra-quill:chat-usertest",
      "run-similar": "agent:zebra-quill:chat-deltest30",
    });

    expect(stopAccountChatRuns("deltest3", ops)).toEqual(["run-story", "run-new-chat"]);
    expect(aborted).toEqual([
      { runId: "run-story", stopReason: "governance-account-deleted" },
      { runId: "run-new-chat", stopReason: "governance-account-deleted" },
    ]);
  });

  it("are waited out before the conversations are deleted", async () => {
    const ops = runs({ "run-story": "agent:zebra-quill:chat-deltest2" });
    const order: string[] = [];
    let looks = 0;
    const sleep = vi.fn(async () => {
      looks += 1;
      if (looks === 3) {
        ops.chatAbortControllers.delete("run-story");
        order.push("run ended");
      }
    });
    const handler = vi.fn<GatewayRequestHandler>(async ({ respond }) => {
      order.push("deleted");
      respond(true, { ok: true, deleted: true }, undefined);
    });

    await removeAccountChatConversations("deltest2", context, handler, {
      sessionKeys,
      ops,
      sleep,
    });

    expect(aborted.map((entry) => entry.runId)).toEqual(["run-story"]);
    expect(order[0]).toBe("run ended");
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it("nothing else changes: with nothing running, nothing is stopped or waited for", async () => {
    const sleep = vi.fn(async () => {});

    await removeAccountChatConversations("deltest2", context, deleted, {
      sessionKeys,
      ops: runs({ "run-other": "agent:zebra-quill:chat-usertest" }),
      sleep,
    });

    expect(aborted).toEqual([]);
    expect(sleep).not.toHaveBeenCalled();
    expect(deleted).toHaveBeenCalledTimes(3);
  });
});
