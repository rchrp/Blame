import type { RuntimeProfileId } from "@blame/preview-runtime";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";

// direct: the story runs in the project folder itself (no worktree, no
// container, no managed preview). host: a worktree of its own on this
// computer, outside the runtime VM (no managed preview either).
export type WorkspaceMode =
  "local-container" | "cloud-mirror" | "direct" | "host";

/** No managed (Local Container) preview runs for a story in this mode. */
export function unmanagedPreview(mode: string | null | undefined) {
  return mode === "cloud-mirror" || mode === "direct" || mode === "host";
}
export type WorkspaceExecution = "native" | "virtualized";

export function runtimeExecution(
  input: { cwd?: string; execution?: WorkspaceExecution },
  platform: NodeJS.Platform,
  runtimeManagedPath: (path: string, platform: NodeJS.Platform) => boolean,
): WorkspaceExecution {
  if (input.execution) return input.execution;
  if (platform !== "darwin" && platform !== "win32") return "native";
  if (input.cwd && !runtimeManagedPath(input.cwd, platform)) return "native";
  return "virtualized";
}

export function workspaceMode(profile: RuntimeProfileId): WorkspaceMode {
  return profile === "local-container" ? "local-container" : "cloud-mirror";
}

export function workspaceExecution(mode: WorkspaceMode): WorkspaceExecution {
  return mode === "local-container" ? "virtualized" : "native";
}

export function platformWorktreeRoot(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  mode: WorkspaceMode,
) {
  if (mode === "cloud-mirror")
    return nativeWorktreeRoot(platform, env, "cloud");
  if (mode === "host") return nativeWorktreeRoot(platform, env, "host");
  if (platform === "darwin" || platform === "win32")
    return "/home/blame/.local/share/blame/runtime/worktrees";
  const home = env.HOME || homedir() || "/home/blame";
  return posix.join(
    home.replace(/\\/g, "/"),
    ".local",
    "share",
    "blame",
    "runtime",
    "worktrees",
  );
}

function nativeWorktreeRoot(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  kind: "cloud" | "host",
) {
  // A drive or a test keeps them out of the person's folders (as LIMA_HOME
  // does for the runtime VM).
  const override = env.BLAME_CLOUD_WORKTREE_ROOT?.trim();
  if (override)
    return kind === "cloud" ? override : join(override, "..", "host");
  if (platform === "win32") {
    const localAppData =
      env.LOCALAPPDATA ||
      win32.join(env.USERPROFILE || homedir(), "AppData", "Local");
    return win32.join(localAppData, "Blame", kind, "worktrees");
  }
  const home = env.HOME || homedir() || "/home/blame";
  if (platform === "darwin")
    return join(
      home,
      "Library",
      "Application Support",
      "Blame",
      kind,
      "worktrees",
    );
  return posix.join(
    home.replace(/\\/g, "/"),
    ".local",
    "share",
    "blame",
    kind,
    "worktrees",
  );
}
