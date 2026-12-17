// The shipped listing rule keeps to the project, links included (audit L2, 2026-12-17).
//
// The baseline rule "Directory listing inside the project" (T86 D2-A) judges the command
// text: one relative path, no `..`, no leading `/`. Text cannot see a link, so `ls notes`
// with `notes` a symbolic link to `/etc` matched it and listed `/etc`: the rule did not do
// what its own description says.
//
// **The rule now matches only a folder that, links followed, is inside the project.** The
// folder is resolved with the gate's own path normalizer, the one the baseline path rule is
// judged with, so "inside" means what it means for a `read`. A listing that leaves the project
// then matches no rule through this one and is treated as any unlisted command is
// (escalated, or refused under the strict setting).
//
// Only the shipped rule, as shipped. An Administrator's own listing rule, such as the
// `^ls -la /var/log$` an "Always allow" files, means what it says and is left alone; so is
// the baseline rule once an Administrator has changed its pattern.
import { isAbsolute, resolve } from "node:path";
import { NARROWED_LISTING_RULE } from "./baseline-policy.js";
import { normalizeGovernedPath } from "./path-normalize.js";

/** The shape the shipped rule allows, flags and folder captured (no folder: the run folder). */
const LISTING = /^ls(?: -([a-zA-Z]{1,8}))?(?: ([A-Za-z0-9._/-]{1,200}))?$/;

/** A canonical path outside the workspace is absolute (`baseline-policy.ts` OUTSIDE_WORKSPACE). */
const OUTSIDE_WORKSPACE = /^([A-Za-z]:\/|\/)/;

/** Whether a rule is the shipped "Directory listing inside the project" rule, unchanged. */
export function isShippedProjectListingRule(rule: {
  tier?: string;
  resourceKind: string;
  effect?: string;
  pattern: string;
}): boolean {
  return (
    rule.tier === "baseline" &&
    rule.resourceKind === "command" &&
    rule.effect !== "deny" &&
    rule.pattern === NARROWED_LISTING_RULE.pattern
  );
}

/**
 * Whether the folder a listing command names leaves the project once links are followed.
 *
 * `workspace` is the agent's project (the gate's `cwd`); `runFolder` the folder the command
 * runs in when the agent named one, which a relative folder is resolved against. A command
 * that names no folder lists the folder it runs in, which the gate judges on its own as a
 * path (`commandWorkingFolder`), so it is not judged again here.
 */
export async function listingLeavesProject(
  command: string,
  workspace: string | undefined,
  runFolder: string | undefined,
): Promise<boolean> {
  const [, flags = "", folder] = LISTING.exec(command) ?? [];
  // `-R` with `-L` recurses through every link below the folder, which resolving the folder
  // itself cannot see (QA 2026-12-17, finding 463): the rule does not vouch for it.
  if (workspace && flags.includes("R") && flags.includes("L")) {
    return true;
  }
  if (!folder || !workspace) {
    return false;
  }
  const target = runFolder && !isAbsolute(folder) ? resolve(runFolder, folder) : folder;
  try {
    return OUTSIDE_WORKSPACE.test(await normalizeGovernedPath(target, workspace));
  } catch {
    // A folder the gate cannot resolve is not shown to be inside: the rule does not vouch for it.
    return true;
  }
}
