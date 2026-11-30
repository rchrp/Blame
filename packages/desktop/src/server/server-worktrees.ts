// The worktrees of a server's stories, readable by others as in the app's
// runtime VM. With regular Docker, a service whose manifest names its own
// user is neither the worktree's owner nor root: it reads only what others
// may read. Project code needs nothing of this: it runs as the container
// user that owns the worktree, the containers' root with rootless Docker
// (see local-preview-container-user.ts). Reading is all it opens: it never
// lets a container write.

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
