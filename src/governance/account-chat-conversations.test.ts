// T47 6m.6 (2026-12-09): ROOT deleted `deltest2` and created a new `deltest2`; the new account
// opened OpenClaw's Chat page and read its predecessor's conversation in full ("the Ahmad matter
// is confidential"), and the agent answered from it. The Chat page names an account's
// conversations after its username, and account deletion never removed them. It now asks the
// Gateway's remover to delete them, and says so in the deletion's ledger entry.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearChatConversationRemover,
  registerChatConversationRemover,
} from "./account-chat-conversations.js";
import { BOOTSTRAP_ACTOR } from "./admin-audit.js";
import { tailLedger } from "./audit-ledger.js";
import { createUser, deleteAccount, newGroupId } from "./user-store.js";

let dir: string;
let groupId: string;
let adminId: string;

const ROOT = { name: "kinan", role: "root" } as const;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-chat-purge-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  groupId = newGroupId();
  await createUser(
    { username: "kinan", password: "correct-horse-battery", role: "root", groupId },
    BOOTSTRAP_ACTOR,
  );
  const admin = await createUser(
    { username: "admin1", password: "another-good-password", role: "administrator", groupId },
    ROOT,
  );
  adminId = admin.id;
});

afterEach(async () => {
  clearChatConversationRemover();
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  await rm(dir, { recursive: true, force: true });
});

async function createDeltest() {
  return await createUser(
    {
      username: "deltest2",
      password: "the-leavers-password",
      role: "user",
      groupId,
      managedBy: adminId,
    },
    ROOT,
  );
}

async function deletionEntry(): Promise<string> {
  const entries = await tailLedger(groupId, 50);
  const deletion = entries.find(
    (entry) => (entry as { toolName?: string }).toolName === "governance.account.delete",
  );
  return (deletion as { resource?: string } | undefined)?.resource ?? "";
}

describe("deleting an account deletes its Chat page conversations", () => {
  it("asks the Gateway to delete the conversations held under the released name, and records it", async () => {
    const remover = vi.fn(async (_username: string) => ({ removed: 2, failed: [] }));
    registerChatConversationRemover(remover);
    const leaver = await createDeltest();

    const deletion = await deleteAccount(leaver.id, ROOT);

    expect(remover).toHaveBeenCalledWith("deltest2");
    expect(deletion?.cleanupError).toBeUndefined();
    expect(await deletionEntry()).toContain("2 Chat conversation(s) deleted");
  });

  it("reports a conversation that stayed, so the deletion is not called clean", async () => {
    registerChatConversationRemover(async () => ({
      removed: 0,
      failed: ["agent:zebra-quill:chat-deltest2: Session is still active; try again."],
    }));
    const leaver = await createDeltest();

    const deletion = await deleteAccount(leaver.id, ROOT);

    expect(deletion).toBeDefined();
    expect(deletion?.cleanupError).toContain("Chat conversations not removed");
    expect(deletion?.cleanupError).toContain("agent:zebra-quill:chat-deltest2");
  });

  it("nothing else changes: with no Gateway, or none to delete, the entry reads as before", async () => {
    const leaver = await createDeltest();

    const deletion = await deleteAccount(leaver.id, ROOT);

    expect(deletion?.cleanupError).toBeUndefined();
    const described = await deletionEntry();
    expect(described).toContain("conversation turn(s) removed");
    expect(described).not.toContain("Chat conversation");
  });
});
