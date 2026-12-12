// Checks every state-changing governance request makes before any route sees it (OWASP Secure
// Coding Practices SM-17 and IV-5; added 2026-12-09).
//
// **Cross-site requests (SM-17).** A change already needs the Gateway credential in an
// `Authorization` header, which a page on another site cannot attach, and a `SameSite=Strict`
// session cookie, which a browser does not send from another site. Both are strong, and both
// rest on assumptions: the first disappears when the Gateway runs with authentication mode
// `none` or behind a trusted proxy that supplies identity, and the second depends on the browser.
// This adds the check that depends on neither: a browser always says where a request came from,
// and a change whose `Origin` names another host, or whose `Sec-Fetch-Site` says `cross-site`,
// is refused before authentication runs. Requests with neither header are not browser requests
// from another site (a script or `curl`), and stay governed by the credentials as before.
//
// **Declared content type (IV-5).** A body is parsed as JSON only when the request says it is
// JSON. A `text/plain` body is what an HTML form on another site can send without a preflight,
// so refusing it closes the same door from the other side, and it makes the request's character
// set explicit: JSON is UTF-8 by definition.
import type { IncomingMessage } from "node:http";

/** Routes whose body is not JSON: the attachment upload sends the file's own bytes. */
const RAW_BODY_ROUTES = new Set(["agent/attachment"]);

export type GuardRefusal = { status: 403 | 415; type: string; message: string };

function hostOf(value: string): string | undefined {
  try {
    return new URL(value).host.toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * Returns why a state-changing governance request must be refused, or `undefined` to let it
 * through. Reads only headers, so it runs before the body is read and before authentication.
 */
export function checkGovernanceMutation(
  req: IncomingMessage,
  route: string,
): GuardRefusal | undefined {
  const method = (req.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") {
    return undefined;
  }
  const fetchSite = req.headers["sec-fetch-site"];
  if (typeof fetchSite === "string" && fetchSite.toLowerCase() === "cross-site") {
    return {
      status: 403,
      type: "cross_site_refused",
      message: "A governance change from another site was refused.",
    };
  }
  const origin = req.headers.origin;
  // The host the browser addressed: the `Host` header, or the one a reverse proxy in front of the
  // Gateway reports it rewrote. A page on another site cannot set `X-Forwarded-Host` on a
  // cross-site request without a CORS preflight, which the Gateway never grants, so accepting it
  // as an alternative cannot let a cross-site request through.
  const hosts = [req.headers.host, req.headers["x-forwarded-host"]]
    .flatMap((value) => (typeof value === "string" ? value.split(",") : []))
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  if (typeof origin === "string" && origin !== "null") {
    const originHost = hostOf(origin);
    if (!originHost || (hosts.length > 0 && !hosts.includes(originHost))) {
      return {
        status: 403,
        type: "cross_site_refused",
        message: "A governance change from another site was refused.",
      };
    }
  } else if (origin === "null") {
    // An opaque origin: a sandboxed frame or a file. Never the dashboard.
    return {
      status: 403,
      type: "cross_site_refused",
      message: "A governance change from an opaque origin was refused.",
    };
  }
  if (RAW_BODY_ROUTES.has(route)) {
    return undefined;
  }
  const length = Number(req.headers["content-length"] ?? "0");
  const chunked = /chunked/i.test(req.headers["transfer-encoding"] ?? "");
  if (length === 0 && !chunked) {
    return undefined;
  }
  const contentType = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (contentType !== "application/json") {
    return {
      status: 415,
      type: "unsupported_media_type",
      message: "A governance request body must be sent as application/json.",
    };
  }
  return undefined;
}
