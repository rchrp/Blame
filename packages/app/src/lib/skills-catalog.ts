// The skills Settings → Skills offers to install: open-source skills from
// public repositories, each pinned to the commit it was read at. The list is
// rebuilt by scripts/refresh-skills-catalog.mjs.

import type { SkillEntry } from "@/context/platform-skills"
import catalog from "./skills-catalog.json" with { type: "json" }

export type CatalogSkill = {
  /** `owner/repo/path`, lowercase. */
  id: string
  name: string
  description: string
  publisher: string
  /** `owner/repo` */
  repository: string
  /** The skill's folder in the repository. */
  path: string
  commit: string
  /** SPDX id of its open-source license. */
  license: string
  /** It holds scripts an agent could run. */
  scripts: boolean
}

export const catalogSkills: readonly CatalogSkill[] = catalog.skills

export const catalogPublishers = [
  ...new Set(catalogSkills.map((skill) => skill.publisher)),
]

/** The skills matching every word of `query`, in the publisher if one is named. */
export function searchCatalog(
  query: string,
  publisher?: string,
  skills: readonly CatalogSkill[] = catalogSkills
) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return skills.filter((skill) => {
    if (publisher && skill.publisher !== publisher) return false
    const text =
      `${skill.name} ${skill.description} ${skill.publisher} ${skill.repository}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
}

/** The catalogue skill an installed one came from, if it did. */
export function catalogSkillOf(
  source: SkillEntry["source"],
  skills: readonly CatalogSkill[] = catalogSkills
) {
  if (source?.kind !== "github") return undefined
  const id = `${source.repository}/${source.path}`.toLowerCase()
  return skills.find((skill) => skill.id === id)
}

/** The source an install of a catalogue skill reads, pinned to its commit. */
export function catalogOrigin(skill: CatalogSkill) {
  return {
    kind: "github" as const,
    source: `${skill.repository}/${skill.path}`,
    commit: skill.commit,
  }
}
