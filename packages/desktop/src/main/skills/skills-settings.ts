import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * `skills-settings.json`, next to `mcp-settings.json`: what Settings → Skills
 * decides that no skill file says. The engine host reads `disabled` (through
 * `BLAME_SKILLS_SETTINGS_PATH`); the rest is the account sync's own record.
 */
export type SkillsSettings = {
  /** `SKILL.md` and command files turned off on this computer. */
  disabled: string[];
  /** By skill id (the name in lower case). */
  sync: Record<string, SkillSyncRecord>;
  /** Ids the account should drop, kept until it has. */
  pendingDrops: string[];
};

export type SkillSyncRecord = {
  /** Absent: the default, which is `account` for Blame's own folder. */
  mode?: "account" | "device";
  /** The files' digest both sides last agreed on, and with which account. */
  base?: string;
  userId?: string;
};

export function emptySkillsSettings(): SkillsSettings {
  return { disabled: [], sync: {}, pendingDrops: [] };
}

export async function readSkillsSettings(
  file: string,
): Promise<SkillsSettings> {
  let data: Partial<SkillsSettings>;
  try {
    data = JSON.parse(await readFile(file, "utf8")) as Partial<SkillsSettings>;
  } catch {
    return emptySkillsSettings();
  }
  return {
    disabled: Array.isArray(data.disabled)
      ? data.disabled.filter((item) => typeof item === "string")
      : [],
    sync:
      data.sync && typeof data.sync === "object" && !Array.isArray(data.sync)
        ? Object.fromEntries(
            Object.entries(data.sync).filter(
              ([, record]) => record && typeof record === "object",
            ),
          )
        : {},
    pendingDrops: Array.isArray(data.pendingDrops)
      ? data.pendingDrops.filter((item) => typeof item === "string")
      : [],
  };
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Reads, changes and writes the file, one change at a time; the write lands
 * whole (temporary file, then rename), since the engine may read meanwhile.
 */
export function changeSkillsSettings<T>(
  file: string,
  change: (settings: SkillsSettings) => T | Promise<T>,
): Promise<T> {
  const run = async () => {
    const settings = await readSkillsSettings(file);
    const result = await change(settings);
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(settings, null, 2)}\n`);
    await rename(temporary, file);
    return result;
  };
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
}
