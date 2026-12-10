// T47 6j.1 (2026-12-10): UserTest pressed "Would allow" on a `read /etc/hostname` question held on
// 2026-11-27, before held questions recorded their direction (finding 458's fix, 2026-11-28). The
// rule request asked for "path (read + write)", and Admin1 approved a read + write rule for a read.
// A held question with no recorded direction now takes its tool's.
import { describe, expect, it } from "vitest";
import { heldQuestionAccess } from "./pending-decisions.js";

describe("the direction a held path question asked for", () => {
  it.each([
    ["read", "read"],
    ["grep", "read"],
    ["find", "read"],
    ["ls", "read"],
    ["write", "write"],
    ["edit", "write"],
    ["apply_patch", "write"],
  ] as const)("a %s held before directions were recorded asked to %s", (toolName, access) => {
    expect(heldQuestionAccess({ toolName, resourceKind: "path" })).toBe(access);
  });

  it("nothing else changes: a recorded direction is kept as it was", () => {
    expect(heldQuestionAccess({ toolName: "read", resourceKind: "path", access: "write" })).toBe(
      "write",
    );
  });

  it("nothing else changes: a command, or a tool with no fixed direction, has none", () => {
    expect(heldQuestionAccess({ toolName: "exec", resourceKind: "command" })).toBeUndefined();
    expect(heldQuestionAccess({ toolName: "unknown_tool", resourceKind: "path" })).toBeUndefined();
  });
});
