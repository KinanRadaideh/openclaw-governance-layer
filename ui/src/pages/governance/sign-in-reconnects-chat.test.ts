// @vitest-environment node
// T47 6k.3 (2026-12-02): a Governance sign-in, first-Root registration or sign-out tells the app
// to reopen its Gateway connection, so the Chat page and Ask OpenClaw follow without a reload.
// A refused sign-in changes no cookie and announces nothing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { onGovernanceSessionChanged } from "../../lib/governance-session-signal.ts";
import { GovernanceApi } from "./api.ts";

function reply(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

const IDENTITY = { username: "ROOT", role: "root", groupId: "g1" };

describe("Governance sign-in and sign-out announce the change", () => {
  let stop: (() => void) | null = null;

  afterEach(() => {
    stop?.();
    stop = null;
    vi.unstubAllGlobals();
  });

  function watch() {
    const heard = vi.fn();
    stop = onGovernanceSessionChanged(heard);
    return heard;
  }

  it("announces a successful sign-in", async () => {
    vi.stubGlobal("fetch", reply(200, IDENTITY));
    const heard = watch();
    await new GovernanceApi("", null).login("ROOT", "password1");
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("announces a successful first-Root registration", async () => {
    vi.stubGlobal("fetch", reply(200, IDENTITY));
    const heard = watch();
    await new GovernanceApi("", null).bootstrapRoot("ROOT", "password1");
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("announces a successful sign-out", async () => {
    vi.stubGlobal("fetch", reply(200, { ok: true }));
    const heard = watch();
    await new GovernanceApi("", null).logout();
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("announces nothing when the sign-in is refused", async () => {
    vi.stubGlobal("fetch", reply(401, { error: { message: "Wrong username or password." } }));
    const heard = watch();
    await expect(new GovernanceApi("", null).login("ROOT", "wrong")).rejects.toThrow();
    expect(heard).not.toHaveBeenCalled();
  });

  it("announces nothing for an ordinary read", async () => {
    vi.stubGlobal("fetch", reply(200, IDENTITY));
    const heard = watch();
    await new GovernanceApi("", null).whoami();
    expect(heard).not.toHaveBeenCalled();
  });
});
