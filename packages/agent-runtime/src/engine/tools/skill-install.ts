// Fetching, checking and installing a skill from GitHub for
// `blame_configure action=install_skill` (and checking one without writing
// anything, for `blame_inspect area=skills source=…`).
//
// A skill is instructions that join the agent's prompt, so the rules are:
// - nothing is written before the whole skill was fetched and `SKILL.md` was
//   checked; the skill goes into a staging folder, then is renamed into place;
// - files are copied as inert data (never made executable, never run), and
//   scripts among them are reported;
// - only github.com's API (for the commit) and the repository's archive on
//   codeload.github.com are fetched, plus one SKILL.md on GitHub's raw or
//   gist hosts;
// - an existing skill is never overwritten.

import {
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parse as parseYaml } from "yaml";

import { type ArchiveTree, fetchArchive } from "./skill-archive.js";
import {
  ignoredSkillEntry,
  type SkillSourceRecord,
  skillFilesDigest,
  skillSourceFile,
} from "./skill-source.js";

const maxFiles = 5000;
const maxFileBytes = 5 * 1024 * 1024;
const maxTotalBytes = 50 * 1024 * 1024;
const maxDepth = 8;
// What an answer to the model lists of a large skill's files.
const listedFiles = 50;
const nameRule = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const scriptExtensions =
  /\.(?:sh|bash|zsh|py|rb|js|mjs|cjs|ts|pl|ps1|bat|cmd)$/i;

export type SkillFile = { path: string; data: Buffer };

export type SkillCandidate = {
  /** Where it came from, as the person approved it. */
  source: string;
  commit?: string;
  files: SkillFile[];
};

export type CheckedSkill = {
  name: string;
  description: string;
  /** The first files, in a large skill; `fileCount` counts them all. */
  files: string[];
  fileCount: number;
  scripts: string[];
  /** The first lines of the instructions, to read before installing. */
  preview: string;
  bytes: number;
};

type Fetch = typeof fetch;

type GithubSource = { owner: string; repo: string; ref?: string; path: string };

/** `owner/repo[/path]`, or a github.com tree, blob or raw URL. */
export function parseGithubSource(source: string): GithubSource | undefined {
  const text = source.trim();
  const short = /^([\w.-]+)\/([\w.-]+)(?:\/(.+))?$/.exec(text);
  if (short && !text.includes(":"))
    return {
      owner: short[1]!,
      repo: short[2]!.replace(/\.git$/, ""),
      path: trimSlashes(short[3] ?? ""),
    };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  const parts = url.pathname.split("/").filter(Boolean);
  if (url.protocol !== "https:") return undefined;
  if (url.hostname === "raw.githubusercontent.com" && parts.length >= 4)
    return {
      owner: parts[0]!,
      repo: parts[1]!,
      ref: parts[2],
      path: dirname(parts.slice(3).join("/")).replace(/^\.$/, ""),
    };
  if (url.hostname !== "github.com" || parts.length < 2) return undefined;
  const [owner, repo, kind, ref, ...rest] = parts;
  const base = { owner: owner!, repo: repo!.replace(/\.git$/, "") };
  if (!kind) return { ...base, path: "" };
  if ((kind !== "tree" && kind !== "blob") || !ref) return undefined;
  const path = rest.join("/");
  return {
    ...base,
    ref,
    path:
      kind === "blob" && /(?:^|\/)SKILL\.md$/.test(path)
        ? dirname(path).replace(/^\.$/, "")
        : path,
  };
}

function trimSlashes(value: string) {
  return value.replace(/^\/+|\/+$/g, "");
}

/** Fetches the skill the source names; throws a message the model can act on. */
export async function fetchSkill(
  source: string,
  fetchImplementation: Fetch = fetch,
): Promise<SkillCandidate> {
  const github = parseGithubSource(source);
  if (!github) return fetchSingleFile(source, fetchImplementation);
  // Everything is read at one commit, so the skill cannot change midway.
  const commit = await githubCommit(github, fetchImplementation).catch(
    () => undefined,
  );
  const tree = await fetchArchive(
    github.owner,
    github.repo,
    commit ?? github.ref ?? "HEAD",
    github.path,
    fetchImplementation,
  );
  const root = locateSkill(tree, github.path);
  return candidateFrom(
    tree,
    root,
    `github:${github.owner}/${github.repo}${root ? `/${root}` : ""}`,
    commit,
  );
}

/** The files of the skill at `root` in a tree, within the size limits. */
export function candidateFrom(
  tree: ArchiveTree,
  root: string,
  source: string,
  commit?: string,
): SkillCandidate {
  const prefix = root ? `${root}/` : "";
  const files: SkillFile[] = [];
  let total = 0;
  for (const [path, data] of tree.data) {
    if (!path.startsWith(prefix)) continue;
    const here = path.slice(prefix.length);
    if (here.split("/").some(ignoredSkillEntry)) continue;
    if (here.split("/").length - 1 > maxDepth)
      throw new Error("The skill nests folders too deeply.");
    if (files.length >= maxFiles)
      throw new Error(`The skill has more than ${maxFiles} files.`);
    if (data.length > maxFileBytes)
      throw new Error(`${here} is larger than ${megabytes(maxFileBytes)}.`);
    total += data.length;
    if (total > maxTotalBytes)
      throw new Error(`The skill is larger than ${megabytes(maxTotalBytes)}.`);
    files.push({ path: here, data });
  }
  return { source, ...(commit ? { commit } : {}), files };
}

function megabytes(bytes: number) {
  return `${bytes / 1024 / 1024} MB`;
}

export async function githubCommit(
  source: Pick<GithubSource, "owner" | "repo" | "ref">,
  fetchImplementation: Fetch,
) {
  const response = await fetchImplementation(
    `https://api.github.com/repos/${source.owner}/${source.repo}/commits/${encodeURIComponent(source.ref ?? "HEAD")}`,
    {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "Blame",
      },
    },
  );
  if (!response.ok) return undefined;
  const value = (await response.json()) as { sha?: unknown };
  return typeof value.sha === "string" ? value.sha : undefined;
}

// The folder with the SKILL.md: the one named, or the only skill under it.
function locateSkill(tree: ArchiveTree, path: string) {
  const found = locateSkills(tree, path);
  if (found.length === 1) return found[0]!;
  throw new Error(
    found.length
      ? `Several skills here: ${found.slice(0, 30).join(", ")}. Name one: owner/repo/<path>.`
      : "There is no SKILL.md here. A skill is a folder with a SKILL.md file.",
  );
}

/**
 * The skill folders at `path`: the folder itself when it holds a SKILL.md,
 * else the skills directly in it or in its `skills` folder (where most
 * repositories keep them), sorted.
 */
export function locateSkills(tree: ArchiveTree, path: string): string[] {
  if (tree.files.has(path))
    throw new Error("Name the skill's folder, not a single file.");
  if (!tree.folders.has(path))
    throw new Error(
      "GitHub has no such repository or path (or it is private).",
    );
  const inside = (folder: string, name: string) =>
    folder ? `${folder}/${name}` : name;
  if (tree.files.has(inside(path, "SKILL.md"))) return [path];
  const found: string[] = [];
  for (const folder of [path, inside(path, "skills")]) {
    const depth = folder ? folder.split("/").length + 1 : 1;
    for (const candidate of tree.folders) {
      if (
        candidate.split("/").length === depth &&
        candidate.startsWith(folder ? `${folder}/` : "") &&
        tree.files.has(inside(candidate, "SKILL.md"))
      )
        found.push(candidate);
    }
  }
  return [...new Set(found)].sort();
}

// One SKILL.md that lives on GitHub's own file hosts (a raw file or a gist),
// not any address a page or a README suggests.
const singleFileHosts = new Set([
  "raw.githubusercontent.com",
  "gist.githubusercontent.com",
]);

async function fetchSingleFile(
  source: string,
  fetchImplementation: Fetch,
): Promise<SkillCandidate> {
  const refusal =
    "Give a GitHub source (owner/repo or owner/repo/path, or a github.com URL).";
  let url: URL;
  try {
    url = new URL(source.trim());
  } catch {
    throw new Error(refusal);
  }
  if (
    url.protocol !== "https:" ||
    !singleFileHosts.has(url.hostname) ||
    !/\/SKILL\.md$/.test(url.pathname) ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    throw new Error(refusal);
  const response = await fetchImplementation(url, {
    headers: { "user-agent": "Blame" },
  });
  if (!response.ok) throw new Error(`${url.host} answered ${response.status}.`);
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length > maxFileBytes)
    throw new Error(`The file is larger than ${megabytes(maxFileBytes)}.`);
  return {
    source: url.origin + url.pathname,
    files: [{ path: "SKILL.md", data }],
  };
}

/** Checks a fetched skill; throws why it is refused. Writes nothing. */
export function checkSkill(candidate: SkillCandidate): CheckedSkill {
  for (const file of candidate.files) {
    const parts = file.path.split("/");
    if (
      !file.path ||
      file.path.startsWith("/") ||
      file.path.includes("\\") ||
      parts.some((part) => part === ".." || part === "." || part === "") ||
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u001f]/.test(file.path)
    )
      throw new Error(
        `The skill has an unsafe file path: ${JSON.stringify(file.path)}.`,
      );
  }
  const skillFile = candidate.files.find((file) => file.path === "SKILL.md");
  if (!skillFile) throw new Error("The skill has no SKILL.md at its root.");
  const text = skillFile.data.toString("utf8").replace(/^﻿/u, "");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match)
    throw new Error(
      "SKILL.md needs a front matter (--- name and description ---).",
    );
  let data: unknown;
  try {
    data = parseYaml(match[1]!);
  } catch (error) {
    throw new Error(
      `SKILL.md's front matter is not valid YAML: ${(error instanceof Error ? error.message : String(error)).split("\n")[0]}`,
    );
  }
  const fields = (data && typeof data === "object" ? data : {}) as Record<
    string,
    unknown
  >;
  const name = typeof fields.name === "string" ? fields.name.trim() : "";
  const description =
    typeof fields.description === "string" ? fields.description.trim() : "";
  if (!nameRule.test(name))
    throw new Error(
      "SKILL.md's name must be 1-64 letters, digits, dots, dashes or underscores.",
    );
  if (!description) throw new Error("SKILL.md needs a description.");
  const body = match[2]!.trim();
  if (!body)
    throw new Error("SKILL.md has no instructions after its front matter.");
  return {
    name,
    description:
      description.length > 300 ? `${description.slice(0, 299)}…` : description,
    files: candidate.files.slice(0, listedFiles).map((file) => file.path),
    fileCount: candidate.files.length,
    scripts: candidate.files
      .map((file) => file.path)
      .filter((path) => scriptExtensions.test(path))
      .slice(0, listedFiles),
    preview: body.split("\n").slice(0, 12).join("\n").slice(0, 800),
    bytes: candidate.files.reduce((sum, file) => sum + file.data.length, 0),
  };
}

/** Where a skill of this scope goes: the user's folder, or the project's. */
export function skillsFolder(
  scope: "user" | "project",
  workspaceRoot: string,
  home = homedir(),
) {
  return scope === "project"
    ? join(workspaceRoot, ".claude", "skills")
    : join(home, ".agents", "skills");
}

/**
 * Writes a checked skill into `folder/<name>`; never over an existing one,
 * unless `replace` names it: then the old folder moves to `replace.backup`
 * once the new one is complete.
 */
export async function writeSkill(
  folder: string,
  checked: CheckedSkill,
  candidate: SkillCandidate,
  replace?: { directory: string; backup: string },
) {
  const target = replace?.directory ?? join(folder, checked.name);
  const existing = await readdir(target).then(
    () => true,
    () => false,
  );
  if (existing && !replace)
    throw new Error(
      `A skill folder named ${checked.name} already exists at ${target}. It is not replaced: the person removes it first if they want the new one.`,
    );
  const parent = dirname(target);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(join(parent, `.${checked.name}-installing-`));
  try {
    for (const file of candidate.files) {
      const path = join(staging, file.path);
      await mkdir(dirname(path), { recursive: true });
      // Plain data: no executable bit, whatever the file was upstream.
      await writeFile(path, file.data, { mode: 0o644 });
    }
    const record: SkillSourceRecord = {
      source: candidate.source,
      ...(candidate.commit ? { commit: candidate.commit } : {}),
      digest: skillFilesDigest(candidate.files),
      installedAt: new Date().toISOString(),
    };
    await writeFile(
      join(staging, skillSourceFile),
      `${JSON.stringify(record, null, 2)}\n`,
      { mode: 0o644 },
    );
    if (existing && replace) {
      await mkdir(dirname(replace.backup), { recursive: true });
      await rename(target, replace.backup);
      try {
        await rename(staging, target);
      } catch (error) {
        await rename(replace.backup, target);
        throw error;
      }
    } else await rename(staging, target);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  return target;
}
