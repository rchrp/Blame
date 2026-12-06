import * as React from "react"

import { useCloudAuth } from "@/context/cloud-auth"
import { usePlatform } from "@/context/platform"
import {
  ProjectContext,
  type GeneratedProjectInitialization,
} from "@/context/projects"
import { createCloudApi } from "@/lib/cloud-api"
import {
  githubRepositoryCandidates,
  notifyProjectGithubUpdated,
} from "@/lib/github-auto-link"
import { notifyProjectInitializationUpdated } from "@/components/project-initialization/project-initialization-events"
import { createProject, type Project } from "@/lib/projects"
import {
  OpenProjectChoiceDialog,
  type OpenProjectChoice,
} from "@/components/projects/open-project-choice-dialog"
import {
  readOpenProjectTarget,
  rememberOpenProjectTarget,
} from "@/lib/open-project-target"
import {
  projectsInWorkspace,
  reresolvedProject,
} from "@/context/workspace-projects"

const storageKey = "blame.app.projects.v1"
const recentLimit = 10
// Set on a window opened for one project: it starts on that project.
const requestedProject =
  new URLSearchParams(window.location.search).get("project") ?? undefined

type ProjectState = {
  active?: string
  recent: Project[]
}

export function ProjectProvider({ children }: { children: React.ReactNode }) {
  const auth = useCloudAuth()
  const platform = usePlatform()
  const { choice, value } = useProjectState(auth, platform)

  return (
    <ProjectContext.Provider value={value}>
      {children}
      <OpenProjectChoiceDialog
        projectName={choice?.name}
        onChoose={(answer, remember) => choice?.resolve(answer, remember)}
      />
    </ProjectContext.Provider>
  )
}

function useProjectState(
  auth: ReturnType<typeof useCloudAuth>,
  platform: ReturnType<typeof usePlatform>
) {
  const [state, setState] = React.useState(initialProjectState)
  const [opening, setOpening] = React.useState(false)
  const [choice, setChoice] = React.useState<{
    name: string
    resolve(answer: OpenProjectChoice, remember: boolean): void
  }>()
  const activeProject = state.recent.find(
    (project) => project.id === state.active
  )
  const authStatus = auth.status
  const apiConnection = auth.apiConnection
  const workspace = platform.workspace

  React.useEffect(() => {
    writeProjectState(state)
  }, [state])

  // What this computer last knew a folder as, for the account to find the
  // same project when Git says too little (a folder with no history yet).
  const knownProjects = React.useRef(state.recent)
  React.useEffect(() => {
    knownProjects.current = state.recent
  }, [state.recent])
  const knownProjectId = React.useCallback(
    (path: string) =>
      knownProjects.current.find((project) => samePath(project.path, path))?.id,
    []
  )

  // The desktop app keeps one window per project: tell it which one this is.
  const projectWindows = platform.projectWindows
  React.useEffect(() => {
    projectWindows?.reportProject(activeProject?.path ?? null)
  }, [activeProject?.path, projectWindows])

  // An account project links its GitHub repository from the folder's
  // remotes on its own, once per opening, when the Blame GitHub App covers
  // it; the settings say why when it does not.
  const autoLinked = React.useRef(new Set<string>())
  const activeId = activeProject?.id
  const activePath = activeProject?.path
  React.useEffect(() => {
    if (authStatus !== "authenticated" || !activeId || !activePath) return
    if (autoLinked.current.has(activeId)) return
    autoLinked.current.add(activeId)
    void autoLinkGithubRepository(
      createCloudApi(apiConnection),
      workspace,
      activeId,
      activePath
    ).catch(() => undefined)
  }, [activeId, activePath, apiConnection, authStatus, workspace])

  // Signing out closes the open project, whose id belongs to the account.
  // The recent projects stay: they are folders of this computer, and the next
  // account to sign in finds them again.
  React.useEffect(() => {
    if (authStatus !== "unauthenticated") return
    let cancelled = false
    queueMicrotask(() => {
      if (cancelled) return
      setState((current) =>
        current.active === undefined
          ? current
          : { ...current, active: undefined }
      )
    })
    return () => {
      cancelled = true
    }
  }, [authStatus])

  React.useEffect(() => {
    let cancelled = false
    void removeUnavailableProjects(
      state,
      authStatus,
      apiConnection,
      workspace
    ).then((next) => {
      if (cancelled || sameProjectState(state, next)) return
      setState((current) => (sameProjectState(current, state) ? next : current))
    })
    return () => {
      cancelled = true
    }
  }, [apiConnection, authStatus, state, workspace])

  const openProject = React.useCallback(
    async (path: string) => {
      setOpening(true)
      try {
        const project = await resolveProject(
          path,
          auth,
          platform,
          knownProjectId(path)
        )
        setState((current) => persistedProjectState(current, project))
        return project
      } finally {
        setOpening(false)
      }
    },
    [auth, knownProjectId, platform]
  )

  const openGeneratedProject = React.useCallback(
    async (path: string, initialization: GeneratedProjectInitialization) => {
      setOpening(true)
      try {
        const project = await resolveProject(
          path,
          auth,
          platform,
          knownProjectId(path)
        )
        await completeGeneratedProjectInitialization(
          auth,
          project.id,
          initialization,
          await headCommit(platform, path)
        )
        setState((current) => persistedProjectState(current, project))
      } finally {
        setOpening(false)
      }
    },
    [auth, knownProjectId, platform]
  )

  const requestedOpened = React.useRef(false)
  React.useEffect(() => {
    if (!requestedProject || requestedOpened.current) return
    if (authStatus !== "authenticated") return
    requestedOpened.current = true
    const path = requestedProject
    queueMicrotask(() => void openProject(path).catch(() => undefined))
  }, [authStatus, openProject])

  const askWhereToOpen = React.useCallback(
    (path: string) =>
      new Promise<OpenProjectChoice>((resolve) => {
        setChoice({
          name: createProject(path).name,
          resolve(answer, remember) {
            setChoice(undefined)
            if (remember && answer !== "cancel")
              rememberOpenProjectTarget(answer)
            resolve(answer)
          },
        })
      }),
    []
  )

  // Choosing the open project again asks the workspace for its id: a window
  // left on an id the workspace no longer has (a sign-in moved the project
  // into the account's) loads it again. A healthy project stays as it is.
  const reresolveProject = React.useCallback(
    async (project: Project) => {
      const resolved = await resolveProject(
        project.path,
        auth,
        platform,
        project.id
      )
      const next = reresolvedProject(project, resolved)
      if (next) setState((current) => persistedProjectState(current, next))
    },
    [auth, platform]
  )

  // Opening a project while one is open: bring forward the window that has
  // it, or ask whether to open it in a new window or in this one.
  const switchProject = React.useCallback(
    async (path: string) => {
      if (activeProject && samePath(activeProject.path, path)) {
        await reresolveProject(activeProject)
        return
      }
      if (projectWindows && (await projectWindows.focusProject(path))) return
      if (!activeProject || !projectWindows) {
        await openProject(path)
        return
      }
      const target = readOpenProjectTarget()
      const answer = target === "ask" ? await askWhereToOpen(path) : target
      if (answer === "new-window") await projectWindows.openProject(path)
      else if (answer === "this-window") await openProject(path)
    },
    [
      activeProject,
      askWhereToOpen,
      openProject,
      projectWindows,
      reresolveProject,
    ]
  )

  const chooseProject = React.useCallback(async () => {
    const result = await platform.openDirectoryPickerDialog?.({
      title: "Open Project",
    })
    const path = Array.isArray(result) ? result[0] : result
    if (path) await switchProject(path)
  }, [platform, switchProject])

  const removeRecentProject = React.useCallback((path: string) => {
    setState((current) => removeRecentProjectState(current, path))
  }, [])

  const closeProject = React.useCallback(() => {
    setState((current) =>
      current.active === undefined ? current : { ...current, active: undefined }
    )
  }, [])

  const value = React.useMemo(
    () => ({
      activeProject,
      recentProjects: state.recent.filter(
        (project) => project.id !== activeProject?.id
      ),
      opening,
      openProject,
      openGeneratedProject,
      chooseProject,
      removeRecentProject,
      closeProject,
      switchProject,
    }),
    [
      activeProject,
      chooseProject,
      closeProject,
      openGeneratedProject,
      openProject,
      opening,
      removeRecentProject,
      state.recent,
      switchProject,
    ]
  )
  return { choice, value }
}

async function autoLinkGithubRepository(
  api: ReturnType<typeof createCloudApi>,
  workspace: ReturnType<typeof usePlatform>["workspace"],
  projectId: string,
  root: string
) {
  const candidates = await githubRepositoryCandidates(workspace, root)
  if (candidates.length === 0) return
  const { autoLink } = await api.autoLinkGithubRepository(projectId, candidates)
  if (autoLink.status === "linked") notifyProjectGithubUpdated(projectId)
}

async function completeGeneratedProjectInitialization(
  auth: ReturnType<typeof useCloudAuth>,
  projectId: string,
  initialization: GeneratedProjectInitialization,
  checkedCommit: string | undefined
) {
  if (auth.status !== "authenticated") return
  await createCloudApi(auth.apiConnection).completeProjectInitialization(
    projectId,
    {
      previewManifest: initialization.previewManifest,
      runConfigurations: initialization.runConfigurations,
      checkedCommit: checkedCommit ?? null,
    }
  )
  notifyProjectInitializationUpdated(projectId)
}

// The commit the generated setup describes.
async function headCommit(
  platform: ReturnType<typeof usePlatform>,
  root: string
) {
  const history = await platform.workspace
    ?.gitLog({ root, limit: 1, currentBranchOnly: true })
    .catch(() => [])
  return history?.[0]?.hash
}

async function resolveProject(
  path: string,
  auth: ReturnType<typeof useCloudAuth>,
  platform: ReturnType<typeof usePlatform>,
  knownProjectId?: string
) {
  const localProject = createProject(path)
  await platform.workspace?.ensureGitRepository({ root: path })
  const identity = await repositoryIdentity(platform, path)
  const cloudProject = await createCloudApi(auth.apiConnection).ensureProject({
    name: localProject.name,
    repositoryFingerprint: identity.fingerprint,
    repositoryKeys: identity.keys,
    knownProjectId: knownProjectId ?? null,
  })

  return createProject(path, undefined, cloudProject)
}

// What Git says about the folder's code; the fingerprint alone from a
// workspace older than 2026-12.
async function repositoryIdentity(
  platform: ReturnType<typeof usePlatform>,
  root: string
) {
  const workspace = platform.workspace
  if (workspace?.gitRepositoryIdentity)
    return workspace.gitRepositoryIdentity({ root })
  const fingerprint =
    (await workspace?.gitRepositoryFingerprint({ root })) ?? null
  return { fingerprint, keys: [] }
}

function openProjectState(
  current: ProjectState,
  project: Project
): ProjectState {
  return {
    active: project.id,
    recent: [
      project,
      ...current.recent.filter((item) => item.path !== project.path),
    ].slice(0, recentLimit),
  }
}

function persistedProjectState(current: ProjectState, project: Project) {
  const next = openProjectState(current, project)
  writeProjectState(next)
  return next
}

function removeRecentProjectState(
  current: ProjectState,
  path: string
): ProjectState {
  const removedActiveProject = current.recent.some(
    (project) => project.id === current.active && project.path === path
  )

  return {
    active: removedActiveProject ? undefined : current.active,
    recent: current.recent.filter((project) => project.path !== path),
  }
}

function initialProjectState(): ProjectState {
  const state = readProjectState()
  if (!requestedProject) return state
  const project = state.recent.find((item) =>
    samePath(item.path, requestedProject)
  )
  // Never the project another window has open, even for a moment.
  return { ...state, active: project?.id }
}

function samePath(left: string, right: string) {
  const normalize = (value: string) => value.replace(/[\\/]+$/, "")
  return normalize(left) === normalize(right)
}

function readProjectState(): ProjectState {
  const fallback = { recent: [] }

  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey) ?? "")
    if (!isProjectState(parsed)) return fallback
    return normalizeProjectState(parsed)
  } catch {
    return fallback
  }
}

function emptyProjectState(): ProjectState {
  return { recent: [] }
}

function normalizeProjectState(state: ProjectState): ProjectState {
  const activeProject = state.recent.find(
    (project) => project.id === state.active
  )
  const recent = activeProject
    ? uniqueProjectsByPath([
        activeProject,
        ...state.recent.filter((project) => project.id !== activeProject.id),
      ])
    : uniqueProjectsByPath(state.recent)

  return {
    active: recent.some((project) => project.id === state.active)
      ? state.active
      : undefined,
    recent,
  }
}

async function removeUnavailableProjects(
  state: ProjectState,
  authStatus: ReturnType<typeof useCloudAuth>["status"],
  apiConnection: ReturnType<typeof useCloudAuth>["apiConnection"],
  workspace: ReturnType<typeof usePlatform>["workspace"]
) {
  const cloudProjects = await availableCloudProjects(authStatus, apiConnection)
  const recent = await availableLocalProjects(state.recent, workspace)
  const available = cloudProjects
    ? projectsInWorkspace({ active: state.active, recent }, cloudProjects)
    : { active: state.active, recent }

  return normalizeProjectState(available)
}

async function availableCloudProjects(
  authStatus: ReturnType<typeof useCloudAuth>["status"],
  apiConnection: ReturnType<typeof useCloudAuth>["apiConnection"]
) {
  if (authStatus !== "authenticated") return
  try {
    return await createCloudApi(apiConnection).projects()
  } catch {
    return
  }
}

async function availableLocalProjects(
  projects: Project[],
  workspace: ReturnType<typeof usePlatform>["workspace"]
) {
  const availability = await Promise.all(
    projects.map(async (project) => ({
      project,
      available: await projectPathExists(project, workspace),
    }))
  )
  return availability
    .filter((item) => item.available)
    .map((item) => item.project)
}

async function projectPathExists(
  project: Project,
  workspace: ReturnType<typeof usePlatform>["workspace"]
) {
  return (await workspace?.pathExists({ path: project.path })) ?? true
}

function sameProjectState(left: ProjectState, right: ProjectState) {
  if (left.active !== right.active) return false
  if (left.recent.length !== right.recent.length) return false
  return left.recent.every((project, index) => project === right.recent[index])
}

function uniqueProjectsByPath(projects: Project[]) {
  return projects.filter(
    (project, index) =>
      projects.findIndex((item) => item.path === project.path) === index
  )
}

function writeProjectState(state: ProjectState) {
  if (sameProjectState(state, emptyProjectState())) {
    localStorage.removeItem(storageKey)
    return
  }
  localStorage.setItem(storageKey, JSON.stringify(state))
}

function isProjectState(value: unknown): value is ProjectState {
  if (!value || typeof value !== "object") return false
  if (!("recent" in value) || !Array.isArray(value.recent)) return false
  return value.recent.every(isProject)
}

function isProject(value: unknown): value is Project {
  if (!value || typeof value !== "object") return false
  if (!("id" in value) || typeof value.id !== "string") return false
  if (!("path" in value) || typeof value.path !== "string") return false
  if (!("name" in value) || typeof value.name !== "string") return false
  if (!("initials" in value) || typeof value.initials !== "string") return false
  return "color" in value && typeof value.color === "string"
}
