import { readFile } from "node:fs/promises";
import { pathsFor, type ScanEnvironment } from "./environment.ts";
import { readJson, record, type CollectedSource } from "./files.ts";
import type { FoundSkill } from "./skills.ts";

// Claude's own skills: the ones claude.ai syncs into `~/.claude/skills/synced`
// for Claude Code, marked `source: "anthropic"` or `"anthropic-example"` in
// each folder's `manifest.json`. Those that drive tools only Claude's apps
// have are not offered; the others are offered unticked.

/** Claude's skills for its own apps and services, by name. */
const claudeAppSkills = new Set([
  "built-in-browser",
  "chrome-browser",
  "computer-use",
  "consolidate-memory",
  "docs",
  "explain-usage",
  "google-workspace",
  "import-memory",
  "morning",
  "setup-claude",
]);

/** Anthropic skills Settings → Skills' catalogue has from GitHub. */
const inCatalogue = new Set(["docx", "pdf", "pptx", "skill-creator", "xlsx"]);

/** Tools only Claude's apps have, as its skills name them. */
const claudeToolNames =
  /mcp__(?:Claude_Browser|claude-in-chrome|computer-use|remote-devices)__/;

/** Claude's synced skills, sorted into hidden and offered unticked. */
export async function claudeSyncedSkills(
  skills: FoundSkill[],
  scan: ScanEnvironment,
) {
  const p = pathsFor(scan.platform);
  const manifests = new Map<string, Promise<Map<string, string>>>();
  const sourceOf = (skill: FoundSkill) => {
    const bucket = p.dirname(skill.directory);
    if (!manifests.has(bucket))
      manifests.set(bucket, manifestSources(p.join(bucket, "manifest.json")));
    return manifests.get(bucket)!.then((sources) => sources.get(skill.folder));
  };
  const offered: FoundSkill[] = [];
  const hidden: string[] = [];
  for (const skill of skills) {
    const source = await sourceOf(skill);
    // Without a manifest, only the names of Claude's app skills count.
    const anthropic = source
      ? source.startsWith("anthropic")
      : claudeAppSkills.has(skill.folder);
    if (!anthropic) offered.push(skill);
    else if (claudeAppSkills.has(skill.folder) || (await drivesClaude(skill)))
      hidden.push(skill.name);
    else
      offered.push({
        ...skill,
        untickedBecause: inCatalogue.has(skill.folder)
          ? "Claude's copy of an Anthropic skill. Browse catalogue in Settings → Skills has it from GitHub, kept up to date."
          : "One of Claude's own skills, written for Claude's tools: it may ask for some Blame does not have.",
      });
  }
  return { offered, hidden };
}

/** The line that says which of Claude's skills were left out, and why. */
export function hiddenClaudeSkills(
  hidden: string[],
): CollectedSource["unsupported"] {
  if (!hidden.length) return [];
  return [
    {
      label: "Claude's own skills for its apps",
      count: hidden.length,
      reason: `${hidden.join(", ")}: they drive tools only Claude has (its browser, Claude in Chrome, computer use, claude.ai connectors and memory).`,
    },
  ];
}

/** A skill, wherever it was found, written for tools only Claude has. */
export async function drivesClaude(skill: FoundSkill) {
  const text = await readFile(skill.file, "utf8").catch(() => "");
  return claudeToolNames.test(text);
}

async function manifestSources(file: string) {
  const sources = new Map<string, string>();
  const skills = record(await readJson(file)).skills;
  for (const entry of Array.isArray(skills) ? skills : []) {
    const { name, skillId, source } = record(entry);
    if (typeof source !== "string") continue;
    for (const key of [name, skillId])
      if (typeof key === "string") sources.set(key, source);
  }
  return sources;
}
