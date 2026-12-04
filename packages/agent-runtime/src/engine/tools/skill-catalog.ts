// What Settings → Skills lists: every skill a new conversation in the open
// project would load (the user's alone with no project open), read the way
// `skills.ts` reads them, with where each one lives and whether it is on.

import { homedir } from "node:os";
import { join, sep } from "node:path";
import {
  blameNativeSkillsDirectory,
  loadSkills,
  skillDirectories,
  skillsTurnedOff,
} from "./skills.js";

/**
 * Where a skill lives, which says what Settings may do with it:
 * - `blame`: `~/.agents/skills`, the folder Blame writes (new, imported and
 *   synced skills);
 * - `claude`: `~/.claude/skills` or `~/.claude/commands`, Claude Code's;
 * - `project`: the open project's folders, shared through its repository;
 * - `built-in`: Blame's own.
 */
export type SkillOrigin = "blame" | "claude" | "project" | "built-in";

export type SkillCatalogEntry = {
  name: string;
  description?: string;
  origin: SkillOrigin;
  /** The `SKILL.md`, or the command's Markdown file. */
  file: string;
  /** A `.claude/commands` file rather than a skill folder. */
  command: boolean;
  /** The folder holds more than its `SKILL.md`. */
  resources: boolean;
  /** Off: `settings` from Settings' list, `file` from its own front matter. */
  disabled?: "settings" | "file";
  /** `/name` in the composers' picker. */
  userInvocable: boolean;
  /** Offered to the model without being asked for. */
  modelInvocable: boolean;
  argumentHint?: string;
};

export async function skillCatalog(input: {
  workspaceRoot?: string;
  home?: string;
}): Promise<SkillCatalogEntry[]> {
  const home = input.home ?? homedir();
  const skills = await loadSkills(
    skillDirectories({ ...input, home, builtIn: true }),
  );
  const turnedOff = await skillsTurnedOff();
  return skills
    .map((skill) => ({
      name: skill.name,
      ...(skill.description
        ? { description: skill.description.slice(0, 300) }
        : {}),
      origin: originOf(skill.file, home),
      file: skill.file,
      command: Boolean(skill.command),
      resources: Boolean(skill.resources),
      ...(skill.disabled
        ? {
            disabled: turnedOff.has(skill.file)
              ? ("settings" as const)
              : ("file" as const),
          }
        : {}),
      userInvocable: skill.userInvocable !== false,
      modelInvocable: !skill.disableModelInvocation,
      ...(skill.argumentHint ? { argumentHint: skill.argumentHint } : {}),
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

function originOf(file: string, home: string): SkillOrigin {
  const inside = (folder: string) => file.startsWith(folder + sep);
  if (inside(blameNativeSkillsDirectory())) return "built-in";
  if (inside(join(home, ".agents", "skills"))) return "blame";
  if (
    inside(join(home, ".claude", "skills")) ||
    inside(join(home, ".claude", "commands"))
  )
    return "claude";
  return "project";
}
