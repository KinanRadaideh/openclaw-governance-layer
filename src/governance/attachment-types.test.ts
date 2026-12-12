// OWASP SCP FM-3 (2026-12-09): attachments are limited to the types a prompt needs, judged on
// their content.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AttachmentTypeRefusedError, sniffMimeType, storeAttachment } from "./attachment-store.js";
import { seedGroupWithAgents } from "./test-group.js";

let dir: string;
let group: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "governance-attachment-types-"));
  process.env.OPENCLAW_GOVERNANCE_DIR = dir;
  group = await seedGroupWithAgents(["agent-a"]);
});

afterEach(async () => {
  delete process.env.OPENCLAW_GOVERNANCE_DIR;
  await rm(dir, { recursive: true, force: true });
});

const bytes = (...parts: Array<number[] | string>) =>
  Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p) : Buffer.from(p))));

const store = (content: Buffer, name = "f") =>
  storeAttachment(group, { content, declaredName: name, storedBy: "alice", agentId: "agent-a" });

describe("sniffMimeType", () => {
  it.each([
    ["Windows PE", bytes([0x4d, 0x5a, 0x90, 0])],
    ["Linux ELF", bytes([0x7f, 0x45, 0x4c, 0x46, 2])],
    ["Mach-O 64", bytes([0xcf, 0xfa, 0xed, 0xfe])],
    ["Mach-O universal", bytes([0xca, 0xfe, 0xba, 0xbe])],
  ])("names a %s executable as one", (_label, content) => {
    expect(sniffMimeType(content)).toBe("application/x-executable");
  });

  it("recognises WebP and UTF-8 text in any language", () => {
    expect(sniffMimeType(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 "))).toBe("image/webp");
    expect(sniffMimeType(Buffer.from("ملاحظات ✓ notes\n", "utf8"))).toBe("text/plain");
  });

  it("does not call text with control characters text", () => {
    expect(sniffMimeType(Buffer.from("abc\u0000def"))).toBe("application/octet-stream");
  });
});

describe("storeAttachment refuses what a prompt does not need", () => {
  it("refuses executables and unrecognised binaries before writing anything", async () => {
    await expect(
      store(
        bytes(
          [0x4d, 0x5a],
          Array.from({ length: 100 }, () => 0),
        ),
      ),
    ).rejects.toThrow(/an executable program/);
    await expect(store(bytes([0, 1, 2, 250, 251, 7]))).rejects.toBeInstanceOf(
      AttachmentTypeRefusedError,
    );
    const files = await readdir(dir, { recursive: true });
    expect(files.some((name) => /attachments[\\/][0-9a-f]{64}$/.test(name))).toBe(false);
  });

  it("accepts text, images, PDF and ZIP-based documents, whatever the name says", async () => {
    for (const [content, name] of [
      [Buffer.from("notes\n"), "virus.exe"],
      [
        bytes(
          [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
          Array.from({ length: 20 }, () => 1),
        ),
        "p.png",
      ],
      [bytes("%PDF-1.7\n"), "d.pdf"],
      [
        bytes(
          [0x50, 0x4b, 0x03, 0x04],
          Array.from({ length: 20 }, () => 0),
        ),
        "report.docx",
      ],
    ] as Array<[Buffer, string]>) {
      await expect(store(content, name)).resolves.toMatchObject({ declaredName: name });
    }
  });
});
