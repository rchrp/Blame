// The worktrees of a server's stories, readable by others as in the app's
// runtime VM: a preview's containers run some steps as root without any
// capability, which reads only what others may read.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { platformWorktreeRoot } from "../main/workspace-mode.ts";

const execFileAsync = promisify(execFile);

/** Opens to reading the worktrees an older server made for its user alone. */
export async function openWorktrees(
  log: { warn(message: string, error?: unknown): void },
  root = platformWorktreeRoot(process.platform, process.env, "local-container"),
) {
  if (!existsSync(root)) return;
  await execFileAsync("chmod", ["-R", "go+rX", root]).catch((error: unknown) =>
    // Files a container left as another user stay as they are.
    log.warn("could not open every worktree to reading", error),
  );
}
