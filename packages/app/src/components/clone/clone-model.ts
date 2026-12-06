import { parseRepositoryUrl } from "@blame/agent-runtime/repository-url"
import { projectNameError } from "@blame/agent-runtime/project-name"

import type { GithubRepository } from "@/lib/github-cloud-api"

/** What the person picked to clone: a GitHub repository or an address. */
export type CloneSource =
  | { kind: "github"; installationId: string; repository: GithubRepository }
  | { kind: "address"; url: string }

export type CloneTarget = {
  url: string
  folderName: string
  // Private repositories are read with a token, asked just before cloning.
  github?: { installationId: string; name: string }
  label: string
}

/** The address, and the default folder name, of the chosen source. */
export function cloneTarget(source: CloneSource): CloneTarget | undefined {
  if (source.kind === "github") {
    const { owner, name, isPrivate } = source.repository
    return {
      url: `https://github.com/${owner}/${name}.git`,
      folderName: suggestedFolderName(name),
      label: `${owner}/${name}`,
      github: isPrivate
        ? { installationId: source.installationId, name }
        : undefined,
    }
  }
  const parsed = parseRepositoryUrl(source.url)
  if (!parsed.ok) return undefined
  return {
    url: parsed.value.url,
    folderName: parsed.value.folderName,
    label: parsed.value.folderName,
  }
}

/** Why the typed address cannot be cloned, once it looks finished. */
export function addressError(value: string) {
  if (!value.trim()) return undefined
  const parsed = parseRepositoryUrl(value)
  return parsed.ok ? undefined : parsed.error
}

function suggestedFolderName(name: string) {
  return projectNameError(name) ? name.replace(/[^A-Za-z0-9._-]+/g, "-") : name
}

/** Repositories matching what was typed, in the order GitHub gave them. */
export function filterRepositories(
  repositories: GithubRepository[],
  query: string
) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return repositories
  return repositories.filter((repository) => {
    const haystack =
      `${repository.owner}/${repository.name} ${repository.description ?? ""}`.toLowerCase()
    return words.every((word) => haystack.includes(word))
  })
}

/** "today", "3 days ago", "Mar 2025": when a repository last changed. */
export function updatedLabel(pushedAt: string | null, now = new Date()) {
  if (!pushedAt) return undefined
  const time = Date.parse(pushedAt)
  if (Number.isNaN(time)) return undefined
  const days = Math.floor((now.getTime() - time) / 86_400_000)
  if (days < 1) return "Updated today"
  if (days === 1) return "Updated yesterday"
  if (days < 30) return `Updated ${days} days ago`
  const months = Math.floor(days / 30)
  if (months < 12)
    return `Updated ${months} ${months === 1 ? "month" : "months"} ago`
  const years = Math.floor(days / 365)
  return `Updated ${years} ${years === 1 ? "year" : "years"} ago`
}
