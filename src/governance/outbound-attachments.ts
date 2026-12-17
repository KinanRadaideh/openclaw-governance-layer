// Files attached to an outbound message, judged as reads (decision 11, M11, Kinan 2026-12-17).
//
// A `message` call can attach a file by naming it. The recipient was judged (C179) but the file
// was not, so a path denial such as `.env` did not apply to a file sent out, the very leak the
// supervisor asked about. Each attached file is now judged as a read of that file, through the
// same gate and the same path rules as `read` (`outbound-gate.ts`, the T86 D2-A precedent).
//
// **What counts as an attached file is read the way the host reads it** (finding 428: judge
// exactly what the tool uses). The host takes a file from these fields (`message-action-params.ts`,
// `message-action-runner.ts`): `media`, `path`, `filePath`, `mediaUrl`, `fileUrl`, `image`, the
// `mediaUrls` list (a string or a list), and in each `attachments` entry `media`, `mediaUrl`,
// `path`, `filePath`, `fileUrl`, `url`; each also under its snake_case spelling
// (`resolveSnakeCaseParamKey`). Every one present is judged, which is at least what the host uses.
//
// **And it is turned into a path the way the host turns it** (`loadWebMedia`, `web-media.ts`),
// not the way the gate's own path tools are: the host drops a leading `MEDIA:`, reads `file://`,
// expands `~` with its own home resolver (which honours `OPENCLAW_HOME`), and resolves a relative
// path against the agent's folder; it does not drop a leading `@` or rewrite Unicode spaces, as
// the gate's `resolveToCwd` does for `read`. Each difference would let the gate judge one file
// while the host sent another, so the host's own steps are used, and the gate then hands the host
// the exact canonical path it judged (the binding of Chapter 3's Path Canonicalization).
//
// Not paths: web addresses and other remote sources the host fetches or passes on
// (`isPassThroughRemoteMediaSource`); an `http(s)` one is judged as a network access instead
// (M13, `attachedWebAddress`). Not judged: `media://` references to what the host already
// received (its own store), `data:` addresses (the host refuses them) and inline bytes.
import { realpathSync } from "node:fs";
import path from "node:path";
import { isPassThroughRemoteMediaSource } from "@openclaw/media-core/media-source-url";
import { resolveAgentWorkspaceDir } from "../agents/agent-scope-config.js";
import { resolveDeliveryQueueMediaDir, resolveStateDir } from "../config/paths.js";
import { getRuntimeConfigSnapshot } from "../config/runtime-snapshot.js";
import { safeFileURLToPath } from "../infra/local-file-access.js";
import { resolvePreferredOpenClawTmpDir } from "../infra/tmp-openclaw-dir.js";
import { resolveConfigDir, resolveUserPath } from "../utils.js";

/** The top-level fields the host reads a file from (`BASE_ACTION_MEDIA_SOURCE_PARAM_KEYS`). */
const FILE_KEYS = ["media", "path", "filePath", "mediaUrl", "fileUrl", "image"];
/** The fields of one `attachments` entry (`STRUCTURED_ATTACHMENT_MEDIA_SOURCE_PARAM_KEYS`). */
const ATTACHMENT_FILE_KEYS = ["media", "mediaUrl", "path", "filePath", "fileUrl", "url"];
const LIST_KEYS = ["mediaUrls"];

/** `filePath` and `file_path`: both spellings the host accepts (`toSnakeCaseKey`). */
function spellings(key: string): string[] {
  const snake = key.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);
  return snake === key ? [key] : [key, snake];
}

/** One place in a call that names an attached file, and the value written there. */
export type AttachmentSlot = { value: string; set: (next: string) => void };

/**
 * A copy of the call's parameters and every attached-file slot in that copy, so the gate can
 * write the judged path into the copy and hand it on without touching what it was given.
 */
export function attachmentSlots(params: Record<string, unknown>): {
  params: Record<string, unknown>;
  slots: AttachmentSlot[];
} {
  const copy: Record<string, unknown> = { ...params };
  const slots: AttachmentSlot[] = [];
  const fieldSlots = (holder: Record<string, unknown>, keys: string[]) => {
    for (const key of keys.flatMap(spellings)) {
      const value = holder[key];
      if (typeof value === "string" && value.trim()) {
        slots.push({ value, set: (next) => (holder[key] = next) });
      }
    }
  };
  fieldSlots(copy, FILE_KEYS);
  for (const key of LIST_KEYS.flatMap(spellings)) {
    const value = copy[key];
    if (Array.isArray(value)) {
      const list = [...value];
      copy[key] = list;
      for (const [index, item] of list.entries()) {
        if (typeof item === "string" && item.trim()) {
          slots.push({ value: item, set: (next) => (list[index] = next) });
        }
      }
    } else {
      fieldSlots(copy, [key]);
    }
  }
  if (Array.isArray(copy.attachments)) {
    copy.attachments = copy.attachments.map((entry: unknown) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return entry;
      }
      const record = { ...(entry as Record<string, unknown>) };
      fieldSlots(record, ATTACHMENT_FILE_KEYS);
      return record;
    });
  }
  return { params: copy, slots };
}

/**
 * The folder a relative attachment is read from: the run's folder, which the gate is given as
 * `cwd` (the sandbox's when the run is sandboxed, as the host's `resolveSandboxedMediaSource`
 * uses); without one, the agent's own workspace, which the host's media loader falls back to
 * (`resolveAgentScopedOutboundMediaAccess`), and never the Gateway process's folder.
 */
export function attachmentBase(cwd: string | undefined, agentId: string | undefined): string {
  if (cwd) {
    return cwd;
  }
  const cfg = getRuntimeConfigSnapshot();
  return cfg && agentId ? path.resolve(resolveAgentWorkspaceDir(cfg, agentId)) : process.cwd();
}

/**
 * The absolute path the host would read for one attached value, or undefined when the value is
 * not a local file (see the file header). `base` is the folder a relative path is read from.
 */
export function attachedFilePath(value: string, base: string): string | undefined {
  let source = value.trim();
  // `stripLegacyMediaDirectivePrefix`: a `media://` reference keeps its scheme.
  if (!/^media:\/\//iu.test(source)) {
    source = source.replace(/^\s*MEDIA\s*:\s*/iu, "");
  }
  if (
    !source ||
    /^media:\/\//iu.test(source) ||
    /^data:/iu.test(source) ||
    isPassThroughRemoteMediaSource(source)
  ) {
    return undefined;
  }
  if (source.startsWith("file://")) {
    try {
      source = safeFileURLToPath(source);
    } catch {
      return undefined; // The host refuses an address it cannot read as a file.
    }
  }
  if (source.startsWith("~")) {
    source = resolveUserPath(source);
  }
  return path.isAbsolute(source) || /^[A-Za-z]:[\\/]/u.test(source)
    ? source
    : path.resolve(base, source);
}

/**
 * The web address the host would fetch for one attached value (M13), or undefined when it is not
 * one: `http(s)` only, after the host's `MEDIA:` prefix is dropped. A Matrix `mxc:` address and
 * the host's own `buffer:` are not web addresses this host reaches by name.
 */
export function attachedWebAddress(value: string): string | undefined {
  const source = value
    .trim()
    .replace(/^\s*MEDIA\s*:\s*/iu, "")
    .trim();
  return /^https?:\/\//iu.test(source) ? source : undefined;
}

let hostMediaRoots: string[] | undefined;

function canonicalRoot(root: string): string {
  try {
    return realpathSync(root);
  } catch {
    return path.resolve(root);
  }
}

/**
 * The folders the host writes the media it makes and receives to (`buildMediaLocalRoots` in
 * `media/local-roots.ts`): its temporary folder, the `media` folders of its state and configuration,
 * the queue of undelivered attachments, and the canvas. Not the agents' workspaces or sandboxes,
 * which that list also holds: a file there is an agent's, judged by the path rules in full.
 */
function mediaRoots(): string[] {
  if (!hostMediaRoots) {
    const state = resolveStateDir();
    hostMediaRoots = [
      resolvePreferredOpenClawTmpDir(),
      path.join(resolveConfigDir(), "media"),
      path.join(state, "media"),
      resolveDeliveryQueueMediaDir(state),
      path.join(state, "canvas"),
    ].map(canonicalRoot);
  }
  return hostMediaRoots;
}

/** Whether a canonical path lies in one of the host's own media folders. */
export function inHostMediaStore(canonical: string): boolean {
  const fold = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);
  return mediaRoots().some((root) => {
    const inside = path.relative(fold(root), fold(canonical));
    return inside === "" || (!inside.startsWith("..") && !path.isAbsolute(inside));
  });
}

/** For tests: forget the cached folders after the environment changes. */
export function resetHostMediaRootsForTest(): void {
  hostMediaRoots = undefined;
}
