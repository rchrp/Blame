import * as React from "react"
import { toast } from "sonner"

import { useCloudAuth } from "@/context/cloud-auth"
import { usePlatform } from "@/context/platform"
import { useProjects } from "@/context/projects"
import { createCloudApi } from "@/lib/cloud-api"
import {
  autoLinkReason,
  githubRepositoryCandidates,
  subscribeProjectGithubUpdated,
} from "@/lib/github-auto-link"
import {
  parseGithubRepositoryInput,
  type GithubAutoLink,
  type GithubInstallation,
  type GithubRepositoryCandidate,
  type ProjectGithub,
} from "@/lib/github-cloud-api"

const installationPollMs = 2_000
const connectWaitMs = 5 * 60_000

/**
 * The open account project's GitHub repository, through the Blame GitHub
 * App: connect installations, link the folder's remote on its own, or
 * `owner/name` by hand, unlink it.
 */
export function useProjectGithub() {
  const auth = useCloudAuth()
  const platform = usePlatform()
  const project = useProjects().activeProject
  const projectId = project?.id
  const projectPath = project?.path
  const api = React.useMemo(
    () => createCloudApi(auth.apiConnection),
    [auth.apiConnection]
  )
  const [github, setGithub] = React.useState<ProjectGithub>()
  const [installations, setInstallations] = React.useState<
    GithubInstallation[]
  >([])
  const [installationId, setInstallationId] = React.useState<string>()
  const [repository, setRepository] = React.useState("")
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState<string>()
  const [linkError, setLinkError] = React.useState<string>()
  // Keyed by folder: another project's remotes are never sent for this one.
  const [remotes, setRemotes] = React.useState<{
    path: string
    candidates: GithubRepositoryCandidate[]
  }>()
  const [autoLink, setAutoLink] = React.useState<GithubAutoLink>()
  const declined = React.useRef(false)
  const [connecting, setConnecting] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const connectDeadline = React.useRef(0)
  const knownInstallations = React.useRef(new Set<string>())

  const applyInstallations = React.useCallback((next: GithubInstallation[]) => {
    setInstallations(next)
    setInstallationId((current) =>
      next.some(({ id }) => id === current) ? current : next[0]?.id
    )
  }, [])

  const refresh = React.useCallback(async () => {
    if (!projectId) {
      setLoading(false)
      return
    }
    setLoadError(undefined)
    try {
      const [githubResult, installationResult] = await Promise.all([
        api.projectGithub(projectId),
        api.githubInstallations(),
      ])
      setGithub(githubResult.github)
      applyInstallations(installationResult.installations)
    } catch (cause) {
      setLoadError(message(cause, "GitHub settings could not be loaded."))
    } finally {
      setLoading(false)
    }
  }, [api, applyInstallations, projectId])

  React.useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0)
    return () => window.clearTimeout(timer)
  }, [refresh])

  React.useEffect(
    () =>
      projectId ? subscribeProjectGithubUpdated(projectId, refresh) : undefined,
    [projectId, refresh]
  )

  // The folder's GitHub remotes: linked on their own, else suggested.
  React.useEffect(() => {
    if (!projectPath) return
    let active = true
    void githubRepositoryCandidates(platform.workspace, projectPath).then(
      (next) => {
        if (!active) return
        setRemotes({ path: projectPath, candidates: next })
        const first = next[0]
        if (first)
          setRepository((current) => current || `${first.owner}/${first.name}`)
      }
    )
    return () => {
      active = false
    }
  }, [platform.workspace, projectPath])

  const candidates =
    remotes && remotes.path === projectPath ? remotes.candidates : undefined
  const tryAutoLink = React.useCallback(async () => {
    if (!projectId || !candidates?.length) return
    try {
      const result = await api.autoLinkGithubRepository(projectId, candidates)
      setGithub(result.github)
      setAutoLink(result.autoLink)
      declined.current = result.autoLink.status === "declined"
      if (result.autoLink.status === "linked") {
        setLinkError(undefined)
        toast.success(
          `${result.autoLink.owner}/${result.autoLink.name} linked from the project's remote.`
        )
      }
    } catch {
      // The form stays for linking by hand.
    }
  }, [api, candidates, projectId])

  // Again when an installation is added, and on coming back from GitHub,
  // where the person may have added the repository to an installation.
  const linked = Boolean(github?.repository)
  const githubAvailable = github?.available ?? false
  const installationIds = installations.map(({ id }) => id).join(",")
  React.useEffect(() => {
    if (!githubAvailable || linked) return
    const timer = window.setTimeout(() => void tryAutoLink(), 0)
    const onFocus = () => {
      if (declined.current) return
      void tryAutoLink()
    }
    window.addEventListener("focus", onFocus)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener("focus", onFocus)
    }
  }, [githubAvailable, installationIds, linked, tryAutoLink])

  // Reloads the installations while the person installs the app on GitHub.
  React.useEffect(() => {
    if (!connecting) return
    const poll = window.setInterval(() => {
      if (Date.now() >= connectDeadline.current) {
        setConnecting(false)
        return
      }
      void api
        .githubInstallations()
        .then(({ installations: next }) => {
          applyInstallations(next)
          const added = next.find(
            ({ id }) => !knownInstallations.current.has(id)
          )
          if (!added) return
          setInstallationId(added.id)
          setConnecting(false)
          toast.success(`GitHub connected on ${added.accountLogin}.`)
        })
        .catch(() => undefined)
    }, installationPollMs)
    return () => window.clearInterval(poll)
  }, [api, applyInstallations, connecting])

  // Without installations, the app's authorization finds those made on
  // GitHub before; with some, GitHub's installation page adds an account.
  const connect = React.useCallback(async () => {
    knownInstallations.current = new Set(installations.map(({ id }) => id))
    setConnecting(true)
    try {
      const intent = await api.githubConnectIntent({
        install: installations.length > 0,
      })
      connectDeadline.current = Math.min(
        Date.parse(intent.expiresAt),
        Date.now() + connectWaitMs
      )
      platform.openExternalLink?.(intent.url)
    } catch (cause) {
      setConnecting(false)
      toast.error(message(cause, "GitHub connection could not be started."))
    }
  }, [api, installations, platform])

  const link = React.useCallback(async () => {
    if (!projectId || !installationId) return
    const parsed = parseGithubRepositoryInput(repository)
    if (!parsed) {
      setLinkError("Enter the repository as owner/name.")
      return
    }
    setLinkError(undefined)
    setSaving(true)
    try {
      const result = await api.linkGithubRepository(projectId, {
        installationId,
        ...parsed,
      })
      setGithub(result.github)
      setAutoLink(undefined)
      declined.current = false
      toast.success(`${parsed.owner}/${parsed.name} linked.`)
    } catch (cause) {
      setLinkError(message(cause, "The repository could not be linked."))
    } finally {
      setSaving(false)
    }
  }, [api, installationId, projectId, repository])

  const unlink = React.useCallback(async () => {
    if (!projectId) return
    setSaving(true)
    try {
      const result = await api.unlinkGithubRepository(projectId)
      setGithub(result.github)
      setAutoLink({ status: "declined" })
      declined.current = true
      setLinkError(undefined)
    } catch (cause) {
      toast.error(message(cause, "The repository could not be unlinked."))
    } finally {
      setSaving(false)
    }
  }, [api, projectId])

  return {
    autoLinkReason: autoLinkReason(autoLink),
    connect,
    connecting,
    github,
    installationId,
    installations,
    link,
    linkError,
    loadError,
    loading,
    project,
    repository,
    saving,
    setInstallationId,
    setRepository: (value: string) => {
      setRepository(value)
      setLinkError(undefined)
    },
    unlink,
  }
}

function message(cause: unknown, fallback: string) {
  return cause instanceof Error && cause.message ? cause.message : fallback
}
