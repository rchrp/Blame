import type { CloudSkill } from "@blame/app";
import {
  canonicalSkillSource,
  githubSkillSource,
  readSkillSource,
  skillFolderDigest,
  skillSourceFile,
} from "@blame/agent-runtime/skill-source";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  readSkillFolder,
  skillDigest,
  skillSyncLimits,
  type SkillFolderRead,
} from "./skill-folder.ts";

/**
 * The files a skill folder sends to the account. A skill installed from
 * GitHub and unchanged since travels as its address: its `SKILL.md` (to be
 * listed) and the record of where it came from, whatever the size or kind of
 * its other files. Each computer installs it from GitHub at that commit.
 * Edited, it travels as its files, like a skill the person wrote.
 */
export async function syncFilesOf(directory: string): Promise<SkillFolderRead> {
  const record = await readSkillSource(directory);
  if (
    record?.commit &&
    record.digest &&
    githubSkillSource(record.source) &&
    (await skillFolderDigest(directory)) === record.digest
  ) {
    const text = await readFile(path.join(directory, "SKILL.md"), "utf8").catch(
      () => undefined,
    );
    if (
      text &&
      !text.includes("\0") &&
      Buffer.byteLength(text) <= skillSyncLimits.bytes
    ) {
      const files = [
        { path: "SKILL.md", content: text },
        { path: skillSourceFile, content: canonicalSkillSource(record) },
      ];
      return { ok: true, files, digest: skillDigest(files) };
    }
  }
  return readSkillFolder(directory);
}

export type SkillReference = {
  /** `owner/repo[/path]`, as an install takes it. */
  source: string;
  /** The skill's folder in the repository. */
  folder: string;
  commit: string;
};

/** The GitHub address of a skill the account keeps as one, if it is. */
export function referenceOf(skill: CloudSkill): SkillReference | undefined {
  if (
    skill.files.length !== 2 ||
    !skill.files.some((file) => file.path === "SKILL.md")
  )
    return undefined;
  const recordFile = skill.files.find((file) => file.path === skillSourceFile);
  if (!recordFile) return undefined;
  let record: {
    sync?: unknown;
    source?: unknown;
    commit?: unknown;
    digest?: unknown;
  };
  try {
    record = JSON.parse(recordFile.content) as typeof record;
  } catch {
    return undefined;
  }
  const github =
    typeof record.source === "string"
      ? githubSkillSource(record.source)
      : undefined;
  if (
    record.sync !== "reference" ||
    !github ||
    typeof record.commit !== "string" ||
    !/^[a-f0-9]{40}$/.test(record.commit) ||
    typeof record.digest !== "string"
  )
    return undefined;
  return {
    source: `${github.owner}/${github.repo}${github.path ? `/${github.path}` : ""}`,
    folder: github.path,
    commit: record.commit,
  };
}
