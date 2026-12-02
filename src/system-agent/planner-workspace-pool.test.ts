// T47 6k.34: Ask OpenClaw's runs reuse a fixed, emptied folder so the prepared model runtime
// (cached per folder) is not rebuilt for every greeting and answer.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createPlannerWorkspacePool } from "./planner-workspace-pool.js";

const parents: string[] = [];
const makeParent = async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-planner-pool-test-"));
  parents.push(dir);
  return dir;
};

afterEach(async () => {
  await Promise.all(parents.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("createPlannerWorkspacePool", () => {
  it("gives runs one after another the same folder", async () => {
    const pool = createPlannerWorkspacePool(makeParent);
    const first = await pool.acquire();
    await pool.release(first);
    const second = await pool.acquire();
    expect(second).toBe(first);
    expect(parents).toHaveLength(1);
  });

  it("gives runs at the same time different folders", async () => {
    const pool = createPlannerWorkspacePool(makeParent);
    const first = await pool.acquire();
    const second = await pool.acquire();
    expect(second).not.toBe(first);
    await pool.release(first);
    expect(await pool.acquire()).toBe(first);
  });

  it("hands out an empty folder every time, as a new temporary folder was", async () => {
    const pool = createPlannerWorkspacePool(makeParent);
    const first = await pool.acquire();
    await fs.writeFile(path.join(first, "AGENTS.md"), "left over");
    await pool.release(first);
    expect(await fs.readdir(first)).toEqual([]);
    await fs.writeFile(path.join(first, "stray.txt"), "written after release");
    const second = await pool.acquire();
    expect(await fs.readdir(second)).toEqual([]);
  });

  it("tries again to make its private folder after a failure", async () => {
    let calls = 0;
    const pool = createPlannerWorkspacePool(async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error("disk full");
      }
      return await makeParent();
    });
    await expect(pool.acquire()).rejects.toThrow("disk full");
    const dir = await pool.acquire();
    expect(path.dirname(dir)).toBe(parents[0]);
  });
});
