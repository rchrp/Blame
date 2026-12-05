// Settings → Skills: reading a skill before it is installed (from the
// catalogue, a GitHub address, or a .zip/.skill file or folder the person
// picked), installing it, and bringing a GitHub skill up to date. The rules
// are `skill-install.ts`'s: nothing is written before the whole skill was
// read and checked, files are inert data, and an install never runs them.

import { basename, dirname } from "node:path";

import { type ArchiveTree, fetchArchive } from "./skill-archive.js";
import {
  candidateFrom,
  type CheckedSkill,
  checkSkill,
  githubCommit,
  locateSkills,
  parseGithubSource,
  writeSkill,
} from "./skill-install.js";
import {
  githubSkillSource,
  githubSkillUrl,
  readSkillSource,
  skillFilesDigest,
  skillFolderDigest,
} from "./skill-source.js";
import { readSkillDirectory, readSkillZip } from "./skill-zip.js";

export type SkillOrigin =
  /** `owner/repo[/path]` or a github.com URL; `commit` pins it (the catalogue's). */
  | { kind: "github"; source: string; commit?: string }
  /** A .zip, a .skill or a folder on this computer. */
  | { kind: "local"; path: string };

export type SkillPreviewItem = {
  /** The skill's folder in its source: what an install names. */
  folder: string;
  url?: string;
} & (
  | { ok: true; skill: CheckedSkill }
  | { ok: false; name: string; problem: string }
);

export type SkillSourcePreview = {
  /** `owner/repo`, or the file's name. */
  label: string;
  commit?: string;
  url?: string;
  skills: SkillPreviewItem[];
};

type Fetch = typeof fetch;
type Read = {
  tree: ArchiveTree;
  /** Where the skills are looked for in the tree. */
  path: string;
  label: string;
  commit?: string;
  github?: { owner: string; repo: string };
};

// The last source read, so installing what was just previewed reads it
// once (a repository of many skills is one large archive).
let lastRead: { key: string; read: Read; at: number } | undefined;
const keptFor = 10 * 60 * 1000;
const maxListed = 200;

async function readOrigin(origin: SkillOrigin, fetchImplementation: Fetch) {
  const key = JSON.stringify(origin);
  if (lastRead?.key === key && Date.now() - lastRead.at < keptFor)
    return lastRead.read;
  const read =
    origin.kind === "local"
      ? await readLocal(origin.path)
      : await readGithub(origin.source, origin.commit, fetchImplementation);
  lastRead = { key, read, at: Date.now() };
  return read;
}

async function readLocal(path: string): Promise<Read> {
  const tree = /\.(?:zip|skill)$/i.test(path)
    ? await readSkillZip(path)
    : await readSkillDirectory(path);
  return { tree, path: "", label: basename(path) };
}

async function readGithub(
  source: string,
  pinned: string | undefined,
  fetchImplementation: Fetch,
): Promise<Read> {
  const github = parseGithubSource(source);
  if (!github)
    throw new Error(
      "Give a GitHub address: owner/repo, owner/repo/path, or a github.com link.",
    );
  const commit =
    pinned ??
    (await githubCommit(github, fetchImplementation).catch(() => undefined));
  const tree = await fetchArchive(
    github.owner,
    github.repo,
    commit ?? github.ref ?? "HEAD",
    github.path,
    fetchImplementation,
  );
  return {
    tree,
    path: github.path,
    label: `${github.owner}/${github.repo}`,
    ...(commit ? { commit } : {}),
    github: { owner: github.owner, repo: github.repo },
  };
}

/**
 * The skill folders at the source's path: `locateSkills`', else any folder
 * with a SKILL.md below it that is not inside another skill.
 */
function skillFolders(read: Read) {
  const direct = locateSkills(read.tree, read.path);
  if (direct.length) return direct;
  const prefix = read.path ? `${read.path}/` : "";
  const folders = [...read.tree.files.keys()]
    .filter(
      (file) => file.startsWith(prefix) && /(?:^|\/)SKILL\.md$/.test(file),
    )
    .map((file) => dirname(file).replace(/^\.$/, ""))
    .sort((a, b) => a.length - b.length || a.localeCompare(b));
  const found: string[] = [];
  for (const folder of folders)
    if (!found.some((outer) => folder.startsWith(`${outer}/`)))
      found.push(folder);
  return found.sort();
}

function sourceOf(read: Read, folder: string) {
  return read.github
    ? `github:${read.github.owner}/${read.github.repo}${folder ? `/${folder}` : ""}`
    : `local:${read.label}`;
}

export async function previewSkills(
  origin: SkillOrigin,
  fetchImplementation: Fetch = fetch,
): Promise<SkillSourcePreview> {
  const read = await readOrigin(origin, fetchImplementation);
  const folders = skillFolders(read);
  if (!folders.length)
    throw new Error(
      "There is no SKILL.md here. A skill is a folder with a SKILL.md file.",
    );
  const urlOf = (folder: string) =>
    read.github
      ? githubSkillUrl({ ...read.github, path: folder }, read.commit)
      : undefined;
  return {
    label: read.label,
    ...(read.commit ? { commit: read.commit } : {}),
    ...(read.github ? { url: urlOf(read.path) } : {}),
    skills: folders.slice(0, maxListed).map((folder): SkillPreviewItem => {
      const url = urlOf(folder);
      const base = { folder, ...(url ? { url } : {}) };
      try {
        const candidate = candidateFrom(
          read.tree,
          folder,
          sourceOf(read, folder),
        );
        return { ...base, ok: true, skill: checkSkill(candidate) };
      } catch (error) {
        return {
          ...base,
          ok: false,
          name: basename(folder) || read.label,
          problem: error instanceof Error ? error.message : String(error),
        };
      }
    }),
  };
}

/**
 * Installs the skill at `folder` of the source into `into/<name>`, or in
 * place of `replace.directory` (the old folder moves to `replace.backup`).
 */
export async function installSkill(
  input: {
    origin: SkillOrigin;
    folder: string;
    into: string;
    /** Lowercase names the person's skills already use. */
    taken: readonly string[];
    replace?: { directory: string; backup: string };
  },
  fetchImplementation: Fetch = fetch,
) {
  const read = await readOrigin(input.origin, fetchImplementation);
  if (!skillFolders(read).includes(input.folder))
    throw new Error("This skill is no longer in its source.");
  const candidate = candidateFrom(
    read.tree,
    input.folder,
    sourceOf(read, input.folder),
    read.commit,
  );
  const checked = checkSkill(candidate);
  if (input.taken.includes(checked.name.toLowerCase()))
    throw new Error(`You already have a skill named "${checked.name}".`);
  const directory = await writeSkill(
    input.into,
    checked,
    candidate,
    input.replace,
  );
  return { name: checked.name, directory };
}

/** A GitHub skill's folder as installed, or why it cannot be updated. */
async function installedGithubSkill(directory: string) {
  const record = await readSkillSource(directory);
  const github = record && githubSkillSource(record.source);
  if (!record || !github)
    throw new Error("Only a skill installed from GitHub can be updated.");
  return { record, github };
}

/**
 * Whether the skill's folder changed on GitHub since it was installed, read
 * from the folder's Git tree at both commits (two requests, nothing
 * downloaded), and whether it was edited here since.
 */
export async function checkSkillUpdate(
  directory: string,
  fetchImplementation: Fetch = fetch,
) {
  const { record, github } = await installedGithubSkill(directory);
  const latest = await githubCommit(github, fetchImplementation);
  if (!latest) throw new Error("GitHub could not be reached; try again later.");
  const edited = Boolean(
    record.digest && (await skillFolderDigest(directory)) !== record.digest,
  );
  if (record.commit === latest)
    return { available: false, commit: latest, edited };
  const [before, after] = await Promise.all([
    record.commit
      ? folderTree(github, record.commit, fetchImplementation)
      : undefined,
    folderTree(github, latest, fetchImplementation),
  ]);
  if (!after)
    throw new Error("The skill is no longer in its GitHub repository.");
  return { available: before !== after, commit: latest, edited };
}

/** The Git tree id of the skill's folder at a commit. */
async function folderTree(
  source: { owner: string; repo: string; path: string },
  commit: string,
  fetchImplementation: Fetch,
): Promise<string | undefined> {
  const headers = {
    accept: "application/vnd.github+json",
    "user-agent": "Blame",
  };
  const api = `https://api.github.com/repos/${source.owner}/${source.repo}`;
  if (!source.path) {
    const response = await fetchImplementation(`${api}/commits/${commit}`, {
      headers,
    });
    if (!response.ok) throw githubRefusal(response.status);
    const value = (await response.json()) as {
      commit?: { tree?: { sha?: string } };
    };
    return value.commit?.tree?.sha;
  }
  const parent = dirname(source.path).replace(/^\.$/, "");
  const response = await fetchImplementation(
    `${api}/contents/${parent.split("/").map(encodeURIComponent).join("/")}?ref=${commit}`,
    { headers },
  );
  if (response.status === 404) return undefined;
  if (!response.ok) throw githubRefusal(response.status);
  const entries = (await response.json()) as {
    name?: string;
    sha?: string;
    type?: string;
  }[];
  const name = basename(source.path);
  return Array.isArray(entries)
    ? entries.find((entry) => entry.name === name && entry.type === "dir")?.sha
    : undefined;
}

function githubRefusal(status: number) {
  return new Error(
    status === 403 || status === 429
      ? "GitHub refused the request (rate limit); try again in a few minutes."
      : `GitHub answered ${status}.`,
  );
}

/**
 * Replaces a GitHub skill's folder with its latest version; the old folder
 * goes to `backup`. Nothing changes when its files are the same.
 */
export async function updateSkill(
  input: { directory: string; backup: string },
  fetchImplementation: Fetch = fetch,
) {
  const { record, github } = await installedGithubSkill(input.directory);
  const source = `${github.owner}/${github.repo}${github.path ? `/${github.path}` : ""}`;
  const read = await readGithub(source, undefined, fetchImplementation);
  if (!read.tree.folders.has(github.path))
    throw new Error("The skill is no longer in its GitHub repository.");
  const candidate = candidateFrom(
    read.tree,
    github.path,
    record.source,
    read.commit,
  );
  const checked = checkSkill(candidate);
  const changed =
    skillFilesDigest(candidate.files) !==
    (await skillFolderDigest(input.directory));
  if (changed)
    await writeSkill(dirname(input.directory), checked, candidate, {
      directory: input.directory,
      backup: input.backup,
    });
  return {
    name: checked.name,
    changed,
    ...(read.commit ? { commit: read.commit } : {}),
  };
}
