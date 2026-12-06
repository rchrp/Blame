import type { WorkspaceClient } from "@/context/platform"
import { parseGitHubRepository } from "@/lib/github-api"
import type {
  GithubAutoLink,
  GithubRepositoryCandidate,
} from "@/lib/github-cloud-api"

/** The folder's repositories on GitHub, from its remotes, `origin` first. */
export async function githubRepositoryCandidates(
  workspace: WorkspaceClient | undefined,
  root: string
): Promise<GithubRepositoryCandidate[]> {
  if (!workspace) return []
  const identity = await workspace
    .gitRepositoryIdentity?.({ root })
    .catch(() => undefined)
  if (identity?.github) return identity.github
  // A desktop from before 2026-12: its status names one remote.
  const status = await workspace.gitStatus({ root }).catch(() => undefined)
  const parsed = status?.remote
    ? parseGitHubRepository(status.remote)
    : undefined
  return parsed ? [parsed] : []
}

/** Why the remote did not link the repository, for the person to act on. */
export function autoLinkReason(result: GithubAutoLink | undefined) {
  switch (result?.status) {
    case "no-installation":
      return `${result.owner}/${result.name} is this project's remote, but the Blame GitHub App is not connected on ${result.owner}. Connect GitHub on that account to link it.`
    case "not-covered":
      return `${result.owner}/${result.name} is this project's remote, but the Blame GitHub App installation on ${result.accountLogin} does not include it. Add the repository to the installation on GitHub.`
    default:
      return undefined
  }
}

const projectGithubUpdatedEvent = "project-github:updated"

export function notifyProjectGithubUpdated(projectId: string) {
  window.dispatchEvent(
    new CustomEvent(projectGithubUpdatedEvent, { detail: projectId })
  )
}

export function subscribeProjectGithubUpdated(
  projectId: string,
  callback: () => void
) {
  const handleUpdate = (event: Event) => {
    if ((event as CustomEvent<string>).detail === projectId) callback()
  }
  window.addEventListener(projectGithubUpdatedEvent, handleUpdate)
  return () =>
    window.removeEventListener(projectGithubUpdatedEvent, handleUpdate)
}
