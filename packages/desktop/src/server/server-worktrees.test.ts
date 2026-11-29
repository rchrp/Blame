import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openWorktrees } from "./server-worktrees.ts";

test("worktrees made for the server's user alone are opened to reading, not to writing", async () => {
  const root = await mkdtemp(join(tmpdir(), "blame-worktrees-"));
  const worktree = join(root, "project", "story");
  try {
    await mkdir(join(worktree, "src"), { recursive: true, mode: 0o700 });
    await writeFile(join(worktree, ".corepack.env"), "x", { mode: 0o600 });
    await writeFile(join(worktree, "src", "index.ts"), "x", { mode: 0o600 });
    const warnings: string[] = [];
    await openWorktrees({ warn: (message) => warnings.push(message) }, root);
    assert.deepEqual(warnings, []);
    const mode = async (path: string) => (await stat(path)).mode & 0o777;
    assert.equal(await mode(worktree), 0o755);
    assert.equal(await mode(join(worktree, "src")), 0o755);
    assert.equal(await mode(join(worktree, ".corepack.env")), 0o644);
    assert.equal(await mode(join(worktree, "src", "index.ts")), 0o644);
    // No root: nothing to do.
    await openWorktrees(
      { warn: (message) => warnings.push(message) },
      join(root, "none"),
    );
    assert.deepEqual(warnings, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
