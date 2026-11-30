import { posix } from "node:path";
import type {
  CachePlan,
  PreviewExecutionPlan,
} from "../domain/execution-plan.js";

// Where a plan runs. Targets differ only in how the workspace reaches the
// containers, how endpoints are published and how caches are named; the
// services, their environment, dependencies and healthchecks are the same.

/** A Vercel sandbox: the runner owns `/workspace` and a gateway fronts it. */
export type SandboxComposeTarget = {
  kind: "sandbox";
  /** Labels of each service's container, such as its environment's hash. */
  serviceLabels?: Record<string, Record<string, string>>;
  projectUser: string;
  proxyCertificatePath: string;
  /** Public URL of each browser-bound endpoint, keyed `service:endpoint`. */
  browserBindingUrls: Record<string, string>;
  /**
   * The resolved environment of a service, kept in a file outside the
   * Compose file and the workspace, keyed by Compose service name. It
   * replaces the plan's environment of that service.
   */
  environmentFiles?: Record<string, string>;
  /** Env files mounted over workspace paths, as locally. */
  fileMounts?: Array<{ source: string; target: string }>;
};

/** The Blame Runtime VM: the story worktree is bind-mounted. */
export type LocalComposeTarget = {
  kind: "local";
  /** Labels of each service's container, such as its environment's hash. */
  serviceLabels?: Record<string, Record<string, string>>;
  projectName: string;
  /** The worktree path on the Docker host. */
  workspacePath: string;
  /** The container user that is the worktree's owner on the Docker host. */
  projectUser: string;
  /**
   * Set when container users are not the Docker host's own (rootless Docker,
   * userns-remap): of them, only `projectUser` is the worktree's owner, so
   * project code runs as that user even where the manifest names another
   * one, which could only read the workspace. Dependencies run as this user
   * instead, the one they always had: some refuse root, such as
   * Elasticsearch, and their data belongs to it.
   */
  dependencyUser?: string;
  /** Host port on 127.0.0.1 of every endpoint, keyed `service:endpoint`. */
  hostPorts: Record<string, number>;
  /** Hash of the dependency manifests: worktrees that share it share installs. */
  dependencyKey: string;
  /** Host files mounted over workspace paths, such as materialized env files. */
  fileMounts?: Array<{ source: string; target: string }>;
  /** Names every container resolves, such as the developer's computer. */
  extraHosts?: Record<string, string>;
  /** Native Linux keeps downloaded tools in the desktop user's data folder. */
  toolsPath?: string;
  /**
   * Dependencies that get development settings (see dependency-tuning.ts).
   * A container created before them keeps its settings: recreating a
   * database reruns the setup tasks that seeded it.
   */
  tunedDependencies?: string[];
};

export type ComposeTarget = SandboxComposeTarget | LocalComposeTarget;

export const sandboxProjectName = "blame-preview";

// Volumes the engine creates before Compose runs, so it can give them to the
// project user. Shared volumes outlive the preview. Setup tasks run again
// when a node_modules volume they fill is recreated (`tracksSetup`).
export type EngineVolume = {
  name: string;
  owner: "project" | "root";
  shared: boolean;
  tracksSetup: boolean;
  /** Who a new volume is given to, when it is not the project user. */
  user?: string;
  /**
   * Given back to the project user, with all it holds, when it was created
   * for another one. Never a volume of the story's own, which may be the
   * data directory of a database that took it over.
   */
  reclaimed?: boolean;
};

export type MountedVolume = EngineVolume & { alias: string; target: string };

const sharedPackageCaches = new Set([
  "blame_bun_cache",
  "blame_cargo_cache",
  "blame_corepack_cache",
  "blame_npm_cache",
  "blame_pip_cache",
  "blame_pnpm_store",
  "blame_yarn_cache",
]);

export function projectName(target: ComposeTarget) {
  return target.kind === "sandbox" ? sandboxProjectName : target.projectName;
}

export function cacheVolumes(
  plan: PreviewExecutionPlan,
  target: ComposeTarget,
): MountedVolume[] {
  return plan.caches.map((cache) => cacheVolume(cache, target));
}

function cacheVolume(cache: CachePlan, target: ComposeTarget): MountedVolume {
  const alias = `cache-${safeId(cache.name)}`;
  if (target.kind === "sandbox") {
    return {
      alias,
      name: `${sandboxProjectName}_${alias}`,
      target: cache.target,
      owner: "project",
      shared: false,
      tracksSetup: cache.target === "/workspace/node_modules",
    };
  }
  if (cache.target === "/workspace/node_modules") {
    return {
      alias,
      name: nodeModulesVolumeName(target, cache.target),
      target: cache.target,
      owner: "project",
      shared: true,
      tracksSetup: true,
    };
  }
  const shared = sharedPackageCaches.has(cache.name);
  return {
    alias,
    name: shared ? cache.name : `${target.projectName}_${alias}`,
    target: cache.target,
    owner: "project",
    shared,
    tracksSetup: false,
  };
}

// Locally, the node_modules of each package a service works in lives in a
// volume keyed by the dependency hash, so a new story worktree reuses the
// install of any worktree with the same lockfile. Every task mounts every
// package's volume: a service also loads its workspace siblings, such as an
// Electron app whose config imports the web app's Vite config.
export function packageNodeModulesVolumes(
  plan: PreviewExecutionPlan,
  target: ComposeTarget,
): MountedVolume[] {
  if (target.kind !== "local" || !rootNodeModulesCached(plan)) return [];
  return packageDirectories(plan)
    .map((directory) => `${directory}/node_modules`)
    .map((path) => ({
      alias: `deps-${safeId(path.slice("/workspace/".length, -"/node_modules".length))}`,
      name: nodeModulesVolumeName(target, path),
      target: path,
      owner: "project" as const,
      shared: true,
      tracksSetup: true,
    }));
}

function rootNodeModulesCached(plan: PreviewExecutionPlan) {
  return plan.caches.some(({ target }) => target === "/workspace/node_modules");
}

function packageDirectories(plan: PreviewExecutionPlan) {
  const directories = [...plan.setup, ...plan.services]
    .map(({ workingDir }) => posix.normalize(workingDir).replace(/\/$/, ""))
    .filter((directory) => directory.startsWith("/workspace/"));
  return [...new Set(directories)].sort();
}

function nodeModulesVolumeName(target: LocalComposeTarget, path: string) {
  const suffix = path
    .slice("/workspace".length)
    .replace(/\/node_modules$/, "")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  const key = target.dependencyKey.replace(/[^a-zA-Z0-9]/g, "");
  return suffix
    ? `blame_node_modules_${key}_${suffix}`
    : `blame_node_modules_${key}`;
}

/** Whether a volume belongs to Blame's dependency caches (for cleanup). */
export function dependencyVolumeKey(name: string) {
  return /^blame_node_modules_([a-zA-Z0-9]+)(?:_|$)/.exec(name)?.[1];
}

export function safeId(value: string) {
  return value.replace(/[^a-zA-Z0-9_.-]/g, "-");
}
