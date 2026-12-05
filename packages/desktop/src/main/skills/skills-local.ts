import type { SkillEntry } from "@blame/app";
import {
  githubSkillSource,
  githubSkillUrl,
  readSkillSource,
  skillFolderDigest,
} from "@blame/agent-runtime/skill-source";
import { app } from "electron";
import path from "node:path";
import { scanEnvironment } from "../agent-import/environment.ts";
import { findSkills } from "../agent-import/skills.ts";
import type { LocalSkill } from "./skills-cloud-sync.ts";
import { syncFilesOf } from "./skill-sync-files.ts";

/** The person's own skill folders: Blame's, and Claude Code's. */
export function skillRoots() {
  const home = app.getPath("home");
  return {
    blame: path.join(home, ".agents", "skills"),
    claude: path.join(home, ".claude", "skills"),
  };
}

export function skillFile(value: unknown) {
  if (
    typeof value !== "string" ||
    !path.isAbsolute(value) ||
    value.length > 4096
  )
    throw new Error("Invalid skill file");
  const file = path.normalize(value);
  if (path.extname(file).toLowerCase() !== ".md")
    throw new Error("Invalid skill file");
  return file;
}

/** The `SKILL.md` of a folder directly in one of the person's own skill folders. */
export function personalSkill(value: unknown) {
  const file = skillFile(value);
  const directory = path.dirname(file);
  const root = path.dirname(directory);
  const { blame, claude } = skillRoots();
  if (path.basename(file) !== "SKILL.md" || (root !== blame && root !== claude))
    throw new Error("Only your own skills can be changed here");
  return { directory, file, owned: root === blame };
}

/** The person's own skill folders, Claude Code's first, as the engine reads them. */
export async function personalSkills(): Promise<LocalSkill[]> {
  const scan = scanEnvironment(app.getPath("home"));
  const { blame, claude } = skillRoots();
  const seen = new Set<string>();
  const result: LocalSkill[] = [];
  for (const [root, owned] of [
    [claude, false],
    [blame, true],
  ] as const) {
    for (const found of await findSkills(root, { ...scan, home: scan.home })) {
      const id = found.name.toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      const folder = await syncFilesOf(found.directory);
      result.push({
        id,
        name: found.name,
        ...(found.description ? { description: found.description } : {}),
        directory: found.directory,
        owned,
        ...(folder.ok ? { files: folder.files, digest: folder.digest } : {}),
      });
    }
  }
  return result;
}

export async function assertFreeName(name: string) {
  const id = name.toLowerCase();
  if ((await personalSkills()).some((skill) => skill.id === id))
    throw new Error(`You already have a skill named "${name}".`);
}

/** Where a folder about to be replaced is kept, in case the new one is wrong. */
export function skillBackupPath(directory: string) {
  return path.join(
    app.getPath("userData"),
    "skills-backups",
    `${path.basename(directory)}-${new Date().toISOString().replace(/[:.]/g, "-")}`,
  );
}

/** Where an installed skill came from, and whether it was edited since. */
export async function installedSource(
  directory: string,
): Promise<Pick<SkillEntry, "source" | "edited">> {
  const record = await readSkillSource(directory);
  if (!record) return {};
  const edited = record.digest
    ? (await skillFolderDigest(directory)) !== record.digest
    : undefined;
  const github = githubSkillSource(record.source);
  const source: SkillEntry["source"] = github
    ? {
        kind: "github",
        repository: `${github.owner}/${github.repo}`,
        path: github.path,
        ...(record.commit ? { commit: record.commit } : {}),
        url: githubSkillUrl(github, record.commit),
      }
    : { kind: "local", label: record.source.replace(/^local:/, "") };
  return { source, ...(edited === undefined ? {} : { edited }) };
}
