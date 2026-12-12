// OWASP SCP batch 3 (2026-12-09): what Root's list and a sign-in say about an account.
import { beforeAll, describe, expect, it } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { enGovernance } from "../../i18n/locales/en-governance.ts";
import { keepSignInNotice, signInNoticeLines } from "./account-security.ts";
import {
  accountStatusParts,
  isAccountUnused,
  UNUSED_ACCOUNT_DAYS,
} from "./panels/account-status-view.ts";

beforeAll(() => {
  i18n.registerLocaleStrings("en", enGovernance);
});

const NOW = Date.parse("2027-06-01T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const base = { id: "u1", username: "alice", role: "administrator" as const, assignedAgents: [] };

describe("accountStatusParts", () => {
  it("says never signed in, and unused past the limit", () => {
    const parts = accountStatusParts({ ...base, createdAt: daysAgo(UNUSED_ACCOUNT_DAYS + 5) }, NOW);
    expect(parts.join(" ")).toMatch(/never signed in/);
    expect(parts.join(" ")).toMatch(/unused for over 90 days/);
  });

  it("names the last sign-in and is not unused when recent", () => {
    const parts = accountStatusParts(
      { ...base, createdAt: daysAgo(400), lastSignInAt: daysAgo(2) },
      NOW,
    );
    expect(parts.join(" ")).toMatch(/last signed in/);
    expect(isAccountUnused({ createdAt: daysAgo(400), lastSignInAt: daysAgo(2) }, NOW)).toBe(false);
  });

  it("says disabled and temporary password", () => {
    const parts = accountStatusParts(
      { ...base, createdAt: daysAgo(1), disabledAt: daysAgo(1), mustChangePassword: true },
      NOW,
    );
    expect(parts.join(" ")).toMatch(/disabled since/);
    expect(parts.join(" ")).toMatch(/temporary password/);
  });
});

describe("signInNoticeLines", () => {
  it("is empty for a first sign-in", () => {
    expect(signInNoticeLines({ failedSinceLast: 0 })).toEqual([]);
    expect(signInNoticeLines(undefined)).toEqual([]);
  });

  it("names the previous sign-in, the failures and a reset", () => {
    const lines = signInNoticeLines({
      previousSignInAt: daysAgo(1),
      failedSinceLast: 3,
      lastFailedAt: daysAgo(0),
      passwordReset: { at: daysAgo(0), by: "boss" },
    });
    expect(lines).toHaveLength(3);
    expect(lines[1]).toMatch(/3 failed sign-in attempt/);
    expect(lines[2]).toMatch(/boss reset your password/);
  });
});

describe("keepSignInNotice", () => {
  const notice = { failedSinceLast: 2, previousSignInAt: daysAgo(1) };
  it("keeps the sign-in's notice across a refresh for the same account", () => {
    const kept = keepSignInNotice(
      { username: "alice", role: "root", signInNotice: notice },
      { username: "alice", role: "root" },
    );
    expect(kept.signInNotice).toEqual(notice);
  });

  it("drops it when another account is now signed in", () => {
    const next = keepSignInNotice(
      { username: "alice", role: "root", signInNotice: notice },
      { username: "bob", role: "root" },
    );
    expect(next.signInNotice).toBeUndefined();
  });
});
