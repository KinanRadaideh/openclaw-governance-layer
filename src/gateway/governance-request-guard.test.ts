// OWASP SCP SM-17 and IV-5 (2026-12-09): the checks a state-changing governance request passes
// before any route sees it.
import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { checkGovernanceMutation } from "./governance-request-guard.js";

function req(method: string, headers: Record<string, string>): IncomingMessage {
  return { method, headers: { host: "127.0.0.1:18789", ...headers } } as unknown as IncomingMessage;
}

const json = { "content-type": "application/json", "content-length": "12" };

describe("checkGovernanceMutation", () => {
  it("lets reads through whatever they carry", () => {
    expect(
      checkGovernanceMutation(req("GET", { origin: "http://evil.example" }), "policy"),
    ).toBeUndefined();
  });

  it("refuses a change marked cross-site by the browser", () => {
    const refused = checkGovernanceMutation(
      req("POST", { ...json, "sec-fetch-site": "cross-site" }),
      "kill",
    );
    expect(refused).toMatchObject({ status: 403, type: "cross_site_refused" });
  });

  it("refuses a change whose Origin names another host, and an opaque Origin", () => {
    expect(
      checkGovernanceMutation(req("POST", { ...json, origin: "http://evil.example" }), "kill")
        ?.status,
    ).toBe(403);
    expect(checkGovernanceMutation(req("POST", { ...json, origin: "null" }), "kill")?.status).toBe(
      403,
    );
    expect(
      checkGovernanceMutation(req("POST", { ...json, origin: "not a url" }), "kill")?.status,
    ).toBe(403);
  });

  it("accepts the Gateway's own origin, and one a reverse proxy reports it rewrote", () => {
    expect(
      checkGovernanceMutation(req("POST", { ...json, origin: "http://127.0.0.1:18789" }), "kill"),
    ).toBeUndefined();
    expect(
      checkGovernanceMutation(
        req("POST", {
          ...json,
          origin: "https://gov.example.org",
          "x-forwarded-host": "gov.example.org",
        }),
        "kill",
      ),
    ).toBeUndefined();
  });

  it("accepts a same-origin fetch and a request with no browser headers at all", () => {
    expect(
      checkGovernanceMutation(req("POST", { ...json, "sec-fetch-site": "same-origin" }), "kill"),
    ).toBeUndefined();
    expect(checkGovernanceMutation(req("POST", json), "kill")).toBeUndefined();
  });

  it("refuses a body that does not say it is JSON (IV-5)", () => {
    const plain = { "content-type": "text/plain", "content-length": "12" };
    expect(checkGovernanceMutation(req("POST", plain), "kill")).toMatchObject({ status: 415 });
    expect(checkGovernanceMutation(req("POST", { "content-length": "12" }), "kill")?.status).toBe(
      415,
    );
    expect(
      checkGovernanceMutation(
        req("POST", { "content-type": "text/plain", "transfer-encoding": "chunked" }),
        "kill",
      )?.status,
    ).toBe(415);
  });

  it("accepts JSON with a charset, an empty POST, and the raw upload route", () => {
    expect(
      checkGovernanceMutation(
        req("POST", { "content-type": "application/json; charset=utf-8", "content-length": "2" }),
        "kill",
      ),
    ).toBeUndefined();
    expect(checkGovernanceMutation(req("POST", {}), "logout")).toBeUndefined();
    expect(
      checkGovernanceMutation(
        req("POST", { "content-type": "application/octet-stream", "content-length": "200" }),
        "agent/attachment",
      ),
    ).toBeUndefined();
  });

  it("still refuses a cross-site upload", () => {
    expect(
      checkGovernanceMutation(
        req("POST", {
          "content-type": "application/octet-stream",
          "content-length": "200",
          origin: "http://evil.example",
        }),
        "agent/attachment",
      )?.status,
    ).toBe(403);
  });
});
