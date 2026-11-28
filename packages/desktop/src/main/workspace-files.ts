// What the windows read in a workspace (its file tree, a file), in the
// runtime VM included. A path never leaves its workspace.

import { readdir, readFile, stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import {
  joinWorkspacePath,
  readDirectory as readRuntimeDirectory,
  readFile as readRuntimeFile,
  resolveWorkspacePath as resolveRuntimePath,
  runtimeManagedPath,
  toWorkspacePath,
} from "./workspace-runtime";

export type WorkspacePathInput = {
  root: string;
  path?: string;
};
export async function listDirectory(input: WorkspacePathInput) {
  const directory = resolveWorkspacePath(input);
  const entries = runtimeManagedPath(directory)
    ? await readRuntimeDirectory(directory)
    : await readdir(directory, { withFileTypes: true });
  return entries
    .filter((entry) => !entry.name.startsWith(".git"))
    .map((entry) => ({
      name: entry.name,
      path: toWorkspacePath(
        input.root,
        joinWorkspacePath(directory, entry.name),
      ),
      type: entry.isDirectory() ? "directory" : "file",
    }))
    .sort((left, right) =>
      `${left.type}:${left.name}`.localeCompare(`${right.type}:${right.name}`),
    );
}

export async function pathExists(path: string) {
  try {
    await stat(resolve(path));
    return true;
  } catch {
    return false;
  }
}

export async function readWorkspaceFile(input: WorkspacePathInput) {
  const filePath = resolveWorkspacePath(input);
  if (runtimeManagedPath(filePath)) return readRuntimeFile(filePath);
  const fileStat = await stat(filePath);
  if (!fileStat.isFile()) throw new Error("Path is not a file");
  return readFile(filePath, "utf8");
}

/** A file of a workspace, null when it is not there. */
export function readStoryWorkspaceFile(input: WorkspacePathInput) {
  return readWorkspaceFile(input).catch(() => null);
}

function resolveWorkspacePath(input: WorkspacePathInput) {
  const root = resolveRuntimePath(input.root);
  const target = joinWorkspacePath(root, input.path ?? ".");
  const separator = root.includes("/") ? "/" : sep;
  if (target !== root && !target.startsWith(`${root}${separator}`))
    throw new Error("Path escapes workspace");
  return target;
}
