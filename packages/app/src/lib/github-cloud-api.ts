import type { CloudRequester } from "./deploy-cloud-api.ts"

export type GithubInstallation = { id: string; accountLogin: string }

/** A repository a connected GitHub account lets Blame read, to clone it. */
export type GithubRepository = {
  name: string
  owner: string
  isPrivate: boolean
  description: string | null
  defaultBranch: string | null
  pushedAt: string | null
  archived: boolean
}

export type GithubRepositories = {
  accountLogin: string
  repositories: GithubRepository[]
  // More than the list holds: the rest is cloned by its address.
  truncated: boolean
}

export type ProjectGithub = {
  // False when the Blame server has no GitHub App configured.
  available: boolean
  agentAccess: boolean
  repository: { installationId: string; owner: string; name: string } | null
}

export type GithubRepositoryInput = {
  installationId: string
  owner: string
  name: string
}

export type GithubRepositoryCandidate = { owner: string; name: string }

/** What linking from the project's remotes did; see the API's project_github_service. */
export type GithubAutoLink =
  | { status: "linked" | "already"; owner: string; name: string }
  | { status: "declined" | "unavailable" | "no-candidate" }
  | { status: "no-installation"; owner: string; name: string }
  | {
      status: "not-covered"
      owner: string
      name: string
      accountLogin: string
    }

/** The Blame GitHub App: installations and a project's linked repository. */
export function createGithubCloudApi(request: CloudRequester) {
  return {
    // The app's authorization, which finds existing installations; with
    // `install`, GitHub's installation page, to add another account.
    githubConnectIntent(options: { install?: boolean } = {}) {
      return request<{ url: string; expiresAt: string }>(
        "/integrations/github/connect-intents",
        options.install
          ? { body: JSON.stringify({ install: true }), method: "POST" }
          : { method: "POST" }
      )
    },
    githubInstallations() {
      return request<{ installations: GithubInstallation[] }>(
        "/integrations/github/installations"
      )
    },
    githubRepositories(installationId: string) {
      return request<GithubRepositories>(
        `/integrations/github/installations/${encodeURIComponent(installationId)}/repositories`
      )
    },
    // A one-hour token that reads one repository's code: the clone alone.
    githubCloneToken(installationId: string, name: string) {
      return request<{ token: string; expiresAt: string; repository: string }>(
        `/integrations/github/installations/${encodeURIComponent(installationId)}/clone-token`,
        { body: JSON.stringify({ name }), method: "POST" }
      )
    },
    projectGithub(projectId: string) {
      return request<{ github: ProjectGithub }>(projectGithubPath(projectId))
    },
    linkGithubRepository(projectId: string, input: GithubRepositoryInput) {
      return request<{ github: ProjectGithub }>(
        `${projectGithubPath(projectId)}/repository`,
        { body: JSON.stringify(input), method: "PUT" }
      )
    },
    // Links the first of the folder's GitHub repositories an installation
    // covers; says why when none is.
    autoLinkGithubRepository(
      projectId: string,
      candidates: GithubRepositoryCandidate[]
    ) {
      return request<{ github: ProjectGithub; autoLink: GithubAutoLink }>(
        `${projectGithubPath(projectId)}/repository/auto`,
        { body: JSON.stringify({ candidates }), method: "POST" }
      )
    },
    unlinkGithubRepository(projectId: string) {
      return request<{ github: ProjectGithub }>(
        `${projectGithubPath(projectId)}/repository`,
        { method: "DELETE" }
      )
    },
    setGithubAgentAccess(projectId: string, enabled: boolean) {
      return request<{ github: ProjectGithub }>(
        `${projectGithubPath(projectId)}/agent-access`,
        { body: JSON.stringify({ enabled }), method: "PUT" }
      )
    },
  }
}

function projectGithubPath(projectId: string) {
  return `/projects/${encodeURIComponent(projectId)}/github`
}

/**
 * Reads `owner/name`, also accepting a pasted github.com URL. The API checks
 * GitHub's naming rules; this only splits the two parts.
 */
export function parseGithubRepositoryInput(value: string) {
  const match = value
    .trim()
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "")
    .match(/^([^/\s]+)\/([^/\s]+)$/)
  if (!match) return undefined
  return { owner: match[1], name: match[2] }
}
