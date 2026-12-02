// T47 6k.34 (Mohammad, 2026-12-03): Ask OpenClaw's planner and greeting ran in a new temporary
// folder each time. The prepared model runtime is cached per workspace folder, so every run
// prepared the model from scratch (30-56 s on the VPS, the Gateway blocked meanwhile). Runs now
// borrow one of a few fixed folders, empty at the start of every run as before, so a later run
// reuses the runtime the earlier one prepared.
import { rmSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type PlannerWorkspacePool = {
  acquire: () => Promise<string>;
  release: (dir: string) => Promise<void>;
};

async function emptyFolder(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
}

/** One private parent folder per process; slot folders inside it are reused, never shared at once. */
export function createPlannerWorkspacePool(
  createParent: () => Promise<string> = () =>
    fs.mkdtemp(path.join(os.tmpdir(), "openclaw-planner-")),
): PlannerWorkspacePool {
  let parent: Promise<string> | undefined;
  const busy = new Set<string>();
  return {
    async acquire() {
      parent ??= createParent().then(
        (root) => {
          // Temporary folders used to be removed after each run; remove this one when we exit.
          process.once("exit", () => rmSync(root, { recursive: true, force: true }));
          return root;
        },
        (error: unknown) => {
          parent = undefined;
          throw error;
        },
      );
      const root = await parent;
      let slot = 0;
      while (busy.has(path.join(root, `slot-${slot}`))) {
        slot += 1;
      }
      const dir = path.join(root, `slot-${slot}`);
      busy.add(dir);
      try {
        await emptyFolder(dir);
      } catch (error) {
        busy.delete(dir);
        throw error;
      }
      return dir;
    },
    async release(dir) {
      try {
        await emptyFolder(dir);
      } finally {
        busy.delete(dir);
      }
    },
  };
}

const sharedPool = createPlannerWorkspacePool();

export const acquirePlannerWorkspace = (): Promise<string> => sharedPool.acquire();
export const releasePlannerWorkspace = (dir: string): Promise<void> => sharedPool.release(dir);
