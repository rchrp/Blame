import type { CloudSkill, SkillDraft } from "@blame/app";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { Document, isMap, parseDocument } from "yaml";

/**
 * A skill folder as the account keeps it: text files only, small enough to
 * travel in one request with the person's other skills. What does not fit
 * stays on the computer that has it.
 */
export const skillSyncLimits = {
  files: 64,
  bytes: 1024 * 1024,
};

const skipped = new Set([".git", "node_modules", ".DS_Store"]);

export type SkillFolderRead =
  | { ok: true; files: CloudSkill["files"]; digest: string }
  | { ok: false; reason: string };

/** The folder's files for the account, or why they cannot go there. */
export async function readSkillFolder(
  directory: string,
): Promise<SkillFolderRead> {
  const files: CloudSkill["files"] = [];
  let bytes = 0;
  const walk = async (
    folder: string,
    prefix: string,
  ): Promise<string | undefined> => {
    const entries = await readdir(folder, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (skipped.has(entry.name)) continue;
      const full = path.join(folder, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const problem = await walk(full, relative);
        if (problem) return problem;
        continue;
      }
      // A link could lead anywhere on the disk: it is not sent.
      if (!entry.isFile()) return "It holds a link to another place on disk.";
      if (files.length >= skillSyncLimits.files)
        return `It holds more than ${skillSyncLimits.files} files.`;
      const buffer = await readFile(full);
      // An empty file says nothing: it stays here (the API reads "" as null).
      if (!buffer.byteLength) continue;
      bytes += buffer.byteLength;
      if (bytes > skillSyncLimits.bytes)
        return "Its files are larger than 1 MB together.";
      if (buffer.includes(0)) return `${relative} is not a text file.`;
      files.push({ path: relative, content: buffer.toString("utf8") });
    }
    return undefined;
  };
  try {
    const problem = await walk(directory, "");
    if (problem) return { ok: false, reason: problem };
  } catch {
    return { ok: false, reason: "Its folder could not be read." };
  }
  if (!files.some((file) => file.path === "SKILL.md"))
    return { ok: false, reason: "Its folder has no SKILL.md." };
  return { ok: true, files, digest: skillDigest(files) };
}

/** Equal for equal files, whatever their order. */
export function skillDigest(files: CloudSkill["files"]) {
  const hash = createHash("sha256");
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    hash.update(file.path);
    hash.update("\0");
    hash.update(file.content);
    hash.update("\0");
  }
  return hash.digest("hex");
}

/** `a/b.md`, never absolute, never leaving the folder. */
export function safeSkillPath(value: string) {
  const normalized = value.replace(/\\/g, "/");
  const parts = normalized.split("/");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    /^[A-Za-z]:/.test(normalized) ||
    parts.some((part) => !part || part === "." || part === "..")
  )
    throw new Error("Invalid skill file path");
  return parts.join(path.sep);
}

/**
 * Writes `files` as the folder's whole content. The folder is built next to
 * its place and swapped in, so a failure leaves the old one as it was.
 */
export async function writeSkillFolder(
  directory: string,
  files: CloudSkill["files"],
) {
  const staging = `${directory}.blame-${process.pid}-${Date.now()}`;
  try {
    for (const file of files) {
      const target = path.join(staging, safeSkillPath(file.path));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, file.content);
    }
    const old = `${staging}.old`;
    const existed = await exists(directory);
    if (existed) await rename(directory, old);
    try {
      await rename(staging, directory);
    } catch (error) {
      if (existed) await rename(old, directory);
      throw error;
    }
    if (existed) await rm(old, { recursive: true, force: true });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function exists(target: string) {
  return lstat(target).then(
    () => true,
    () => false,
  );
}

/** A folder name from a skill's name: `Code review` → `code-review`. */
export function skillFolderName(name: string) {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 64);
  return slug || "skill";
}

/** A free folder for `name` under `root`: `name`, then `name-2`… */
export async function freeSkillFolder(root: string, name: string) {
  const base = skillFolderName(name);
  for (let index = 1; index < 1000; index++) {
    const candidate = path.join(root, index === 1 ? base : `${base}-${index}`);
    if (!(await exists(candidate))) return candidate;
  }
  throw new Error("No free folder for this skill");
}

const nameLimit = 80;

export function checkSkillDraft(value: unknown): SkillDraft {
  if (!value || typeof value !== "object") throw new Error("Invalid skill");
  const draft = value as Record<string, unknown>;
  const name = typeof draft.name === "string" ? draft.name.trim() : "";
  const description =
    typeof draft.description === "string" ? draft.description.trim() : "";
  const instructions =
    typeof draft.instructions === "string" ? draft.instructions.trim() : "";
  if (!name || name.length > nameLimit || /[\p{C}<>]/u.test(name))
    throw new Error("Give the skill a name of 80 characters at most.");
  if (description.length > 1024)
    throw new Error("Keep the description under 1,024 characters.");
  if (!instructions) throw new Error("Write the skill's instructions.");
  if (instructions.length > 200_000)
    throw new Error("The instructions are too long.");
  return { name, description, instructions };
}

/** The name, description and instructions a `SKILL.md` holds. */
export function parseSkillFile(text: string, folderName: string): SkillDraft {
  const { body, document } = splitFrontMatter(text);
  const data = document?.toJS() as Record<string, unknown> | undefined;
  return {
    name:
      typeof data?.name === "string" && data.name.trim()
        ? data.name.trim()
        : folderName,
    description:
      typeof data?.description === "string" ? data.description.trim() : "",
    instructions: body.trim(),
  };
}

/**
 * A `SKILL.md` saying `draft`. Any other key of `previous`'s front matter
 * (`argument-hint`, `disable-model-invocation`…) is kept as it was.
 */
export function composeSkillFile(draft: SkillDraft, previous?: string) {
  const kept = previous ? splitFrontMatter(previous).document : undefined;
  const document =
    kept && isMap(kept.contents) ? kept : new Document({} as object);
  document.set("name", draft.name);
  if (draft.description) document.set("description", draft.description);
  else document.delete("description");
  const yaml = document
    .toString({ lineWidth: 0, flowCollectionPadding: false })
    .trimEnd();
  return `---\n${yaml}\n---\n\n${draft.instructions.trim()}\n`;
}

function splitFrontMatter(text: string) {
  const clean = text.replace(/^﻿/u, "");
  const match =
    /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(
      clean,
    );
  if (!match) return { body: clean, document: undefined };
  const document = parseDocument(match[1] ?? "");
  return {
    body: match[2]!,
    document: document.errors.length ? undefined : document,
  };
}
