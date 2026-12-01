// T47 2.1.5, 3.1.4, 4.5, 4.6, 5.7: the tier refusal said the role needed and the caller's,
// but not what to do instead.
import { describe, expect, it } from "vitest";
import { tierRefusalMessage } from "./roles.js";

describe("tierRefusalMessage", () => {
  it("keeps the tier needed and the caller's tier", () => {
    expect(tierRefusalMessage("root", "administrator")).toMatch(
      /^Requires the root role or higher; you are administrator\./,
    );
  });

  it("says who can help, for each tier", () => {
    expect(tierRefusalMessage("root", "administrator")).toContain(
      "Only Root can do this: ask Root.",
    );
    expect(tierRefusalMessage("administrator", "user")).toContain(
      "Ask an Administrator or Root to do it for you.",
    );
    expect(tierRefusalMessage("user", "viewer")).toContain(
      "Ask Root to change your account's role",
    );
  });
});
