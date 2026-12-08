import {
  ensureRuntimeGitUserIdentity,
  run as runRuntime,
  runtimeAccessiblePath,
  runtimeManagedPath,
  writeRuntimeGlobalGitConfig,
} from "./workspace-runtime.ts";
import {
  workspaceExecution,
  type WorkspaceExecution,
  type WorkspaceMode,
} from "./workspace-mode.ts";
import { inRuntimeBackground } from "./runtime-power.ts";
import { samePath } from "./worktree-safety.ts";

/** Whether the repository has the branch; it throws when Git cannot tell. */
export async function branchExists(
  cwd: string,
  branch: string,
  mode?: WorkspaceMode,
) {
  const ref = `refs/heads/${branch}`;
  const { stdout } = await runRuntimeGit(
    cwd,
    ["for-each-ref", "--format=%(refname)", ref],
    mode ? workspaceExecution(mode) : undefined,
  );
  return stdout.split(/\r?\n/).includes(ref);
}

/** A worktree Git has, whether or not its folder is still there. */
export type RegisteredWorktree = {
  path: string;
  /** None when it is on a commit of no branch. */
  branch?: string;
  /** Why Git keeps it locked, when it does. */
  lock?: string;
};

/** The repository's worktrees, its own folder first. */
export async function registeredWorktrees(
  cwd: string,
  mode?: WorkspaceMode,
): Promise<RegisteredWorktree[]> {
  const { stdout } = await runRuntimeGit(
    cwd,
    ["worktree", "list", "--porcelain"],
    mode ? workspaceExecution(mode) : undefined,
  );
  const worktrees: RegisteredWorktree[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const [name = ""] = line.split(" ", 1);
    const value = line.slice(name.length + 1);
    const worktree = worktrees.at(-1);
    if (name === "worktree") worktrees.push({ path: value });
    else if (worktree && name === "branch")
      worktree.branch = value.replace(/^refs\/heads\//, "");
    else if (worktree && name === "locked") worktree.lock = value;
  }
  return worktrees;
}

export async function worktreeRegistered(
  cwd: string,
  worktree: string,
  mode?: WorkspaceMode,
) {
  const worktrees = await registeredWorktrees(cwd, mode);
  return worktrees.some(({ path }) => samePath(path, worktree));
}

// Worktrees Git already trusts in the runtime. Should its configuration
// lose one, the dubious ownership retry in runRuntimeGit adds it again.
const safeDirectories = new Set<string>();

export async function ensureRuntimeGitSafeDirectory(cwd: string) {
  if (process.platform !== "win32") return;
  const safeDirectory = runtimeGitSafeDirectory(cwd);
  if (safeDirectories.has(safeDirectory)) return;
  const stdout = await configuredSafeDirectories();
  if (!safeDirectoryConfigured(stdout, safeDirectory))
    await addRuntimeGitSafeDirectory(cwd);
  safeDirectories.add(safeDirectory);
}

export async function runRuntimeGit(
  cwd: string,
  args: string[],
  execution: WorkspaceExecution = runtimeManagedPath(cwd)
    ? "virtualized"
    : "native",
  maxBuffer?: number,
) {
  if (execution === "virtualized") {
    await ensureRuntimeGitSafeDirectory(cwd);
    // A background read needs no identity, and must not retry configuring
    // it every few seconds while the runtime is stopped.
    if (!inRuntimeBackground()) await ensureRuntimeGitUserIdentity();
  }
  try {
    return await runRuntime("git", args, { cwd, execution, maxBuffer });
  } catch (error) {
    if (execution !== "virtualized" || !dubiousOwnershipError(error))
      throw error;
    await addRuntimeGitSafeDirectory(cwd);
    return runRuntime("git", args, { cwd, execution, maxBuffer });
  }
}

// Commands that fail together on the same folder share one write, so the
// folder is listed once.
const safeDirectoryAdds = new Map<string, Promise<unknown>>();

async function addRuntimeGitSafeDirectory(cwd: string) {
  const safeDirectory = runtimeGitSafeDirectory(cwd);
  let add = safeDirectoryAdds.get(safeDirectory);
  if (!add) {
    add = writeRuntimeGlobalGitConfig([
      "--add",
      "safe.directory",
      safeDirectory,
    ]).finally(() => safeDirectoryAdds.delete(safeDirectory));
    safeDirectoryAdds.set(safeDirectory, add);
  }
  await add;
}

function runtimeGitSafeDirectory(cwd: string) {
  return process.platform === "win32"
    ? runtimeAccessiblePath(cwd, "win32")
    : cwd;
}

function dubiousOwnershipError(error: unknown) {
  return errorText(error).includes("detected dubious ownership");
}

async function configuredSafeDirectories() {
  try {
    const { stdout } = await runRuntime("git", [
      "config",
      "--global",
      "--get-all",
      "safe.directory",
    ]);
    return stdout;
  } catch {
    return "";
  }
}

function safeDirectoryConfigured(stdout: string, safeDirectory: string) {
  return stdout
    .split("\n")
    .map((line) => normalizedPath(line.trim()))
    .includes(normalizedPath(safeDirectory));
}

function errorText(error: unknown) {
  if (!error || typeof error !== "object")
    return error instanceof Error ? error.message : "";
  const record = error as Record<string, unknown>;
  return [
    error instanceof Error ? error.message : "",
    record.stdout,
    record.stderr,
  ]
    .filter((value): value is string => typeof value === "string")
    .join("\n");
}

function normalizedPath(path: string) {
  return path.replace(/\\/g, "/").replace(/\/+$/g, "").toLowerCase();
}
