// The environment a worktree's project setup and preview commands run with:
// the container runtime's, the worktree's own .env files, and Blame's
// variables (its Compose project, its folders, the host user). It is kept
// two seconds, so a burst of calls reads the files once.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { containerRuntimeEnvironment } from "./container-runtime";
import { setupPath } from "./host-tool-path";
import { previewComposeProjectName } from "./preview-readiness";
import { joinWorkspacePath } from "./workspace-runtime";

const setupEnvironmentCacheTtlMs = 2_000;

type SetupEnvironment = NodeJS.ProcessEnv & {
  COMPOSE_PROJECT_NAME: string;
};
const setupEnvironmentCache = new Map<
  string,
  { env?: SetupEnvironment; promise?: Promise<SetupEnvironment>; ts: number }
>();

export async function setupEnvironment(worktree: string) {
  const cached = setupEnvironmentCache.get(worktree);
  const now = Date.now();
  if (cached?.promise) return cached.promise;
  if (cached?.env && now - cached.ts < setupEnvironmentCacheTtlMs)
    return cached.env;
  const promise = buildSetupEnvironment(worktree);
  setupEnvironmentCache.set(worktree, {
    promise,
    ts: now,
    env: cached?.env,
  });
  try {
    const env = await promise;
    setupEnvironmentCache.set(worktree, { env, ts: Date.now() });
    return env;
  } catch (error) {
    setupEnvironmentCache.delete(worktree);
    throw error;
  }
}

async function buildSetupEnvironment(
  worktree: string,
): Promise<SetupEnvironment> {
  const environment = {
    ...containerRuntimeEnvironment(process.env),
    ...(await worktreeRuntimeEnvironment(worktree)),
    ...process.env,
    BLAME_HOST_GID: hostGroupId(),
    BLAME_HOST_UID: hostUserId(),
    CI: "true",
    BLAME_INITIALIZATION_DIR: joinWorkspacePath(
      worktree,
      ".blame",
      "initialization",
    ),
    BLAME_PROJECT_ROOT: worktree,
    BLAME_WORKTREE_ROOT: worktree,
    COMPOSE_PROJECT_NAME: previewComposeProjectName(worktree),
    npm_config_yes: "true",
    PATH: setupPath(),
  };
  return environment as SetupEnvironment;
}

export function invalidateSetupEnvironment(worktree: string) {
  setupEnvironmentCache.delete(worktree);
}

async function worktreeRuntimeEnvironment(worktree: string) {
  if (!worktree) return {};
  const environment: Record<string, string> = {};
  const envFiles = await worktreeRuntimeEnvFiles(worktree);
  const envValues = await Promise.all(envFiles.map(runtimeEnvValues));
  for (const values of envValues) {
    Object.assign(environment, values);
  }
  return environment;
}

async function worktreeRuntimeEnvFiles(root: string) {
  const files: string[] = [];
  await collectRuntimeEnvFiles(root, files);
  return files.sort();
}

async function collectRuntimeEnvFiles(directory: string, files: string[]) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!ignoredRuntimeEnvDirectory(entry.name)) {
          await collectRuntimeEnvFiles(path, files);
        }
        return;
      }
      if (entry.isFile() && runtimeEnvFile(entry.name)) {
        files.push(path);
      }
    }),
  );
}

async function runtimeEnvValues(path: string) {
  const values: Record<string, string> = {};
  for (const line of (await readFile(path, "utf8")).split("\n")) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (match && match[2].trim()) values[match[1]] = match[2];
  }
  return values;
}

function ignoredRuntimeEnvDirectory(name: string) {
  return [
    ".git",
    ".blame",
    "build",
    "coverage",
    "dist",
    "node_modules",
    "out",
  ].includes(name);
}

function runtimeEnvFile(name: string) {
  if (name !== ".env" && !name.startsWith(".env.")) return false;
  return ![".example", ".sample", ".template"].some((suffix) =>
    name.endsWith(suffix),
  );
}

function hostUserId() {
  return typeof process.getuid === "function"
    ? String(process.getuid())
    : "1000";
}

function hostGroupId() {
  return typeof process.getgid === "function"
    ? String(process.getgid())
    : "1000";
}
