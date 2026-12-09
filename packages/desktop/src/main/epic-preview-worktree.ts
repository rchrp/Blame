// An epic's preview: a worktree in the runtime VM where the epic's branch,
// with every story approved so far, runs as a story's does
// (docs/orchestrator.md, "The epic's preview"). It is detached, so the
// branch stays free for the merges, and locked like a story's worktree; each
// merge moves it to the branch's new commit, and the epic's review removes it.

import {
  dirnameWorkspacePath,
  mkdir as mkdirRuntime,
  resolveWorkspacePath as resolveRuntimePath,
  worktreePath,
} from "./workspace-runtime";
import {
  ensureRuntimeGitSafeDirectory,
  runRuntimeGit,
  worktreeRegistered,
} from "./workspace-runtime-git.ts";
import { workspaceExecution } from "./workspace-mode.ts";
import { excludeComponentPreviewFiles } from "./component-preview-exclude.ts";
import { prepareStoryEnvFiles } from "./preview-environment/env-file-sources.ts";
import {
  refreshProjectPreviewDependencies,
  removeWorktree,
} from "./workspace-service.ts";
import { runtimeStatus } from "./runtime-power-setup.ts";
import { serverLog as log } from "./server-log.ts";

const mode = "local-container";
const lockReason = "Blame epic preview";

type EpicPreviewInput = {
  /** The project folder, as the host names it. */
  repositoryRoot: string;
  /** The epic's branch, `epic/<slug>`. */
  branch: string;
};

/** The runtime VM answers (on Linux, previews run on the host itself). */
async function runtimeRunning() {
  if (process.platform === "linux") return true;
  const report = await runtimeStatus().catch(() => undefined);
  return report?.status === "ready";
}

/** Where the epic's preview is: a folder next to its stories' worktrees. */
export function epicPreviewPath(input: EpicPreviewInput) {
  const slug = input.branch.replace(/^epic\//, "").replace(/[^\w.-]+/g, "-");
  return worktreePath({
    // Named as a story's branch is, so it goes where theirs go.
    branch: `blame/epic-${slug}`,
    repositoryRoot: input.repositoryRoot,
    mode,
  });
}

/**
 * The epic's preview at its branch's commit: made when `create` asks, else
 * only moved when it is there. Its dependencies follow a move while it runs.
 */
export async function syncEpicPreview(
  input: EpicPreviewInput & { create: boolean },
): Promise<{ worktree: string; commit: string } | null> {
  // Asked by the person: a runtime that is not there says so in their words.
  if (input.create && !(await runtimeRunning()))
    throw new Error(
      "Blame Runtime is not running on this computer: start it, then open the epic's preview again.",
    );
  const root = resolveRuntimePath(input.repositoryRoot);
  const worktree = epicPreviewPath(input);
  const execution = workspaceExecution(mode);
  const git = (cwd: string, args: string[]) =>
    runRuntimeGit(cwd, args, execution).then(({ stdout }) => stdout.trim());
  await ensureRuntimeGitSafeDirectory(root);
  const commit = await git(root, [
    "rev-parse",
    "--verify",
    `${input.branch}^{commit}`,
  ]);
  const head = (await worktreeRegistered(root, worktree, mode))
    ? await git(worktree, ["rev-parse", "HEAD"]).catch(() => undefined)
    : undefined;
  if (head !== undefined) {
    if (head === commit) return { worktree, commit };
    // What the preview wrote and Git tracks goes; ignored files (installs,
    // builds) stay, and the refresh brings the dependencies in line.
    await git(worktree, ["checkout", "--detach", "--force", commit]);
    await git(worktree, ["clean", "-fd"]);
    await refreshProjectPreviewDependencies(worktree).catch((error) =>
      log.warn("[epic-preview] dependency refresh failed", error),
    );
    return { worktree, commit };
  }
  if (!input.create) return null;
  await mkdirRuntime(dirnameWorkspacePath(worktree));
  // Twice forced: a registration whose folder went (locked) is taken over.
  // Never a prune, which would also drop the worktrees this side of the VM
  // does not see.
  await git(root, [
    ...["worktree", "add", "--force", "--force", "--detach"],
    ...["--lock", "--reason", lockReason],
    worktree,
    commit,
  ]);
  // The project's own ignored environment files, as a story's worktree has.
  await prepareStoryEnvFiles(root, worktree).catch((error) =>
    log.warn("[epic-preview] environment files failed", error),
  );
  await excludeComponentPreviewFiles(worktree).catch((error) =>
    log.warn("[epic-preview] git exclude failed", error),
  );
  return { worktree, commit };
}

/** The epic's preview stopped and its worktree removed; true when none is left. */
export async function removeEpicPreview(input: EpicPreviewInput) {
  const root = resolveRuntimePath(input.repositoryRoot);
  const worktree = epicPreviewPath(input);
  if (!(await worktreeRegistered(root, worktree, mode))) return true;
  return removeWorktree({
    repositoryRoot: input.repositoryRoot,
    worktree,
    workspaceMode: mode,
  });
}
