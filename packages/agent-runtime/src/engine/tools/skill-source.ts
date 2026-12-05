// Where an installed skill came from: the `.blame-source.json` an install
// writes in the skill's folder, and the digest that says whether the folder
// still holds what was installed. Both the engine host (installs) and the
// desktop's main process (Settings, account sync) read it, so this module
// imports Node's built-ins only.

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export const skillSourceFile = ".blame-source.json";

export type SkillSourceRecord = {
  /** `github:owner/repo[/path]`, or where a local file was read from. */
  source: string;
  commit?: string;
  /** `skillFilesDigest` of the files installed, this record left out. */
  digest?: string;
  installedAt?: string;
};

/** Folders and files an install skips, and that never count in a digest. */
const ignored = new Set([
  skillSourceFile,
  ".git",
  "node_modules",
  ".DS_Store",
  "__MACOSX",
]);

export function ignoredSkillEntry(name: string) {
  return ignored.has(name) || name.startsWith("._");
}

/** Equal for equal files, whatever their order; binary files included. */
export function skillFilesDigest(
  files: readonly { path: string; data: Uint8Array }[],
) {
  const hash = createHash("sha256");
  const kept = files.filter(
    (file) => !file.path.split("/").some(ignoredSkillEntry),
  );
  for (const file of kept.sort((a, b) => (a.path < b.path ? -1 : 1))) {
    hash.update(file.path);
    hash.update("\0");
    hash.update(String(file.data.byteLength));
    hash.update("\0");
    hash.update(file.data);
  }
  return hash.digest("hex");
}

/**
 * The digest of a skill folder as it is now, or undefined when it cannot be
 * read or holds a link (an install never writes one).
 */
export async function skillFolderDigest(
  directory: string,
  limits = { files: 5000, bytes: 64 * 1024 * 1024 },
) {
  const files: { path: string; data: Buffer }[] = [];
  let bytes = 0;
  const walk = async (folder: string, prefix: string): Promise<boolean> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (ignoredSkillEntry(entry.name)) continue;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!(await walk(full, path))) return false;
        continue;
      }
      if (!entry.isFile() || files.length >= limits.files) return false;
      const data = await readFile(full);
      bytes += data.byteLength;
      if (bytes > limits.bytes) return false;
      files.push({ path, data });
    }
    return true;
  };
  try {
    return (await walk(directory, "")) ? skillFilesDigest(files) : undefined;
  } catch {
    return undefined;
  }
}

export async function readSkillSource(
  directory: string,
): Promise<SkillSourceRecord | undefined> {
  try {
    const value = JSON.parse(
      await readFile(join(directory, skillSourceFile), "utf8"),
    ) as Partial<SkillSourceRecord>;
    if (typeof value?.source !== "string" || !value.source) return undefined;
    return {
      source: value.source,
      ...(typeof value.commit === "string" &&
      /^[a-f0-9]{40}$/.test(value.commit)
        ? { commit: value.commit }
        : {}),
      ...(typeof value.digest === "string" &&
      /^[a-f0-9]{64}$/.test(value.digest)
        ? { digest: value.digest }
        : {}),
      ...(typeof value.installedAt === "string"
        ? { installedAt: value.installedAt }
        : {}),
    };
  } catch {
    return undefined;
  }
}

/**
 * The record as the account keeps it for a skill synced by reference: the
 * same text on every computer, whenever each installed it, and marked so an
 * edited skill that travels as its files (its own record among them) is
 * never taken for one.
 */
export function canonicalSkillSource(record: SkillSourceRecord) {
  return `${JSON.stringify({
    sync: "reference",
    source: record.source,
    commit: record.commit,
    digest: record.digest,
  })}\n`;
}

export type GithubSkillSource = {
  owner: string;
  repo: string;
  /** The skill's folder in the repository; empty at its root. */
  path: string;
};

/** `github:owner/repo[/path]` as an install records it. */
export function githubSkillSource(
  source: string,
): GithubSkillSource | undefined {
  const match = /^github:([\w.-]+)\/([\w.-]+)(?:\/(.+))?$/.exec(source);
  if (!match) return undefined;
  const path = match[3] ?? "";
  if (path.split("/").some((part) => part === ".." || part === "."))
    return undefined;
  return { owner: match[1]!, repo: match[2]!, path };
}

/** The page of the skill's folder at a commit (or the default branch). */
export function githubSkillUrl(source: GithubSkillSource, commit?: string) {
  const base = `https://github.com/${source.owner}/${source.repo}`;
  if (!source.path && !commit) return base;
  return `${base}/tree/${commit ?? "HEAD"}${source.path ? `/${source.path}` : ""}`;
}
