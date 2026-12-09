import type { RuntimeProfileId } from "@blame/preview-runtime"
import type {
  PreviewManifest,
  ProjectPreviewRuntimeState,
  ProjectRunConfiguration,
} from "@blame/agent-runtime"
import * as React from "react"
import { toast } from "sonner"

import type { ProjectRunnerPendingOperation } from "@/components/backlog/board/project-runner-types"
import { managedPublicPreviewUrl } from "@/components/backlog/drawer/managed-preview-url"
import {
  managedPreviewActive,
  managedPreviewOff,
  managedPreviewReady,
} from "@/components/backlog/drawer/managed-preview-runtime-state"
import {
  clearPreviewStopped,
  isPreviewAutoStartDisabled,
  markPreviewStopped,
} from "@/components/backlog/drawer/preview-story-flags"
import { useCloudPreviewRuntime } from "@/components/backlog/drawer/use-cloud-preview-runtime"
import { useStoryPreviewRuntime } from "@/components/backlog/drawer/use-story-preview-runtime"
import { previewFailureReport } from "@/components/backlog/lifecycle/preview-failure"
import {
  previewErrorPlace,
  previewLink,
  previewRuns,
  previewUnknown,
} from "@/components/backlog/lifecycle/preview-state"
import {
  previewSetup,
  type AccountSetup,
  type StorySetupRead,
} from "@/components/backlog/lifecycle/preview-setup"
import type {
  StoryPlace,
  StoryServer,
} from "@/components/backlog/lifecycle/story-place"
import { useProjectInitializationReading } from "@/components/project-initialization/use-project-initialization"
import {
  useCloudAuth,
  type CloudProjectInitialization,
} from "@/context/cloud-auth"
import { usePlatform } from "@/context/platform"
import { readableError } from "@/lib/readable-error"
import {
  recordRuntimeSessionState,
  useRuntimePreference,
} from "@/lib/runtime-preference"

export type PreviewRunnerAction = "start" | "stop" | "restart"
type PreviewRunnerOptions = {
  autoStart?: boolean
  autoStartConfigurationId?: string | null
  /** The story's run configuration, until its own files say which runs. */
  runConfigurationId?: string | null
  /** Where the story runs, with its server; this computer by default. */
  place?: StoryPlace
  server?: StoryServer
  /** It runs in its own cloud sandbox. */
  sandboxed?: boolean
  // The story's own mode once it runs: its preview follows it, whatever
  // the default for new stories is.
  workspaceMode?: "local-container" | "cloud-mirror" | "direct" | "host" | null
}
type Workspace = NonNullable<ReturnType<typeof usePlatform>["workspace"]>

// The story's own setup is a file read away: the account's waits this long.
const ownSetupPatienceMs = 600

export function useUserStoryPreviewRunner(
  worktree: string | null | undefined,
  enabled: boolean,
  userStoryId?: string,
  options: PreviewRunnerOptions = {}
) {
  const platform = usePlatform()
  const auth = useCloudAuth()
  const workspace = platform.workspace
  const premium = auth.license?.licensed === true
  const accountPreference = useRuntimePreference(premium)
  const storyProfile: RuntimeProfileId | undefined = options.workspaceMode
    ? options.workspaceMode === "cloud-mirror"
      ? "vercel-compose"
      : "local-container"
    : undefined
  const preference = React.useMemo(
    () =>
      storyProfile
        ? { ...accountPreference, profile: storyProfile }
        : accountPreference,
    [accountPreference, storyProfile]
  )
  const managed = preference.profile !== "local-container"
  const autoStart = Boolean(options.autoStart) && (premium || !managed)
  const [selection, setSelection] = React.useState<{
    configurationId: string
    worktree?: string | null
  }>()
  const select = React.useCallback(
    (configurationId: string) => setSelection({ configurationId, worktree }),
    [worktree]
  )
  const own = useStoryPreviewRuntime({
    enabled,
    link: options.server?.state,
    stopAfterConfigured: autoStart,
    workspace,
    workspaceMode: managed ? "cloud-mirror" : "local-container",
    worktree,
  })
  const { initialization, account } = useAccountSetup()
  const patient = useOwnSetupPatience(enabled, worktree)
  const ownConfigurations = own.runtime?.configurations
  const setup = React.useMemo(
    () =>
      previewSetup({
        account,
        configurations: ownConfigurations,
        patient,
        read: own.read,
      }),
    [account, own.read, ownConfigurations, patient]
  )
  // What its machine says of it, else that nothing of its setup runs.
  const runtime = React.useMemo(
    () =>
      own.runtime ??
      (worktree
        ? idlePreviewRuntime(setup.configurations, options.runConfigurationId)
        : undefined),
    [options.runConfigurationId, own.runtime, setup.configurations, worktree]
  )
  const cloud = useCloudPreviewRuntime({
    accountManifest: initialization?.previewManifest,
    enabled,
    localRuntime: runtime,
    platform,
    preference,
    sandboxed: Boolean(options.sandboxed),
    setup,
    userStoryId,
    worktree,
    autoStart,
    premium,
  })
  useManagedAutoStart({
    // An automatic start never wakes a sandbox: only the person does.
    awake:
      cloud.reach === "known" &&
      (cloud.session
        ? cloud.session.state.host === "running"
        : own.fresh && own.read.status === "read"),
    cloud,
    configurationId: options.autoStartConfigurationId,
    consented: Boolean(preference.confirmedCloudUploadAt),
    enabled: autoStart && enabled && managed && Boolean(workspace),
    userStoryId,
    worktree,
  })
  const local = useLocalPreviewControl({
    initialization,
    place: options.place ?? "local",
    read: own.read,
    runs: previewRuns(own.runtime),
    select,
    server: options.server,
    setRuntime: own.setRuntime,
    userStoryId,
    workspace: managed ? undefined : workspace,
    worktree,
  })
  useResumeSuspendedLocalPreview(
    enabled && !managed && own.fresh,
    worktree,
    own.runtime,
    local.control
  )
  const { control, error, pendingOperation } = managed ? cloud : local
  const link = previewLink({
    place: options.place ?? (managed ? "cloud" : "local"),
    read: own.read,
    server: options.server,
    session: {
      host: cloud.session?.state.host,
      unreachable: managed && cloud.reach === "lost",
    },
  })
  const effectiveRuntime = managed ? cloud.runtime : runtime
  React.useEffect(() => {
    if (!userStoryId) return
    const effectiveProfile = cloud.session?.profile ?? preference.profile
    const stopped =
      effectiveProfile === "local-container"
        ? effectiveRuntime?.desiredStatus !== "running"
        : !managedPreviewActive(cloud.session)
    recordRuntimeSessionState(userStoryId, effectiveProfile, stopped)
  }, [
    cloud.session,
    effectiveRuntime?.desiredStatus,
    preference.profile,
    userStoryId,
  ])
  const selectedOverride =
    selection && selection.worktree === worktree
      ? selection.configurationId
      : undefined
  const selectedId =
    pendingOperation?.configurationId ??
    selectedConfigurationId(effectiveRuntime, selectedOverride)
  return {
    control,
    error,
    /** Its machine said what runs: until then, what the story last had may. */
    answered: managed
      ? cloud.reach !== "unknown" || Boolean(cloud.session)
      : Boolean(own.runtime) || own.read.status === "missing",
    link,
    /** Nothing of it runs: only its sandbox may move, for its agent. */
    off: managed && managedPreviewOff(cloud.session),
    /** Whether it runs is still to be told, by its machine or the API. */
    unknown: previewUnknown({
      link,
      told: managed ? Boolean(cloud.session) : Boolean(own.runtime),
      // A platform that cannot ask has nothing to wait for.
      waiting: managed
        ? Boolean(platform.previewRuntime) && cloud.reach === "unknown"
        : Boolean(workspace?.projectPreviewRuntimeState) &&
          own.read.status === "loading",
    }),
    manifest: initialization?.previewManifest,
    pendingOperation,
    runtime: effectiveRuntime,
    setup,
    lifecycle: effectiveRuntime?.lifecycle,
    previewSessionId: cloud.session?.id,
    integratedPreviewRequired:
      cloud.session?.endpointMap?.integratedPreviewRequired ?? false,
    previewProxyReasons:
      cloud.session?.endpointMap?.incompatibilityReasons ?? [],
    publicPreviewUrl: managedPublicPreviewUrl(cloud.session?.endpointMap),
    profile: cloud.session?.profile ?? preference.profile,
    selectedId,
    select,
    /** Its code, for a managed preview that failed. */
    failureCode: cloud.session?.failure?.code,
  }
}

/** The project's setup, as the account has it, for a story without its own. */
function useAccountSetup() {
  const { availability, reading } = useProjectInitializationReading()
  const initialization =
    reading.status === "read" ? (reading.value ?? undefined) : undefined
  const account = React.useMemo((): AccountSetup => {
    if (reading.status === "loading") return reading
    if (reading.status === "failed")
      return { status: "failed", error: readableError(reading.error) }
    // One that did not finish gives no setup to run.
    const usable = reading.value?.previewManifest
    return {
      status: "read",
      availability,
      configurations: usable ? (reading.value?.runConfigurations ?? []) : [],
      manifest: reading.value?.previewManifest,
    }
  }, [availability, reading])
  return { account, initialization }
}

/** Until the story's own setup had a moment to answer, once, while it shows. */
function useOwnSetupPatience(
  enabled: boolean,
  worktree: string | null | undefined
) {
  const [over, setOver] = React.useState<string | null>()
  React.useEffect(() => {
    if (!enabled || !worktree) return
    const timer = window.setTimeout(() => setOver(worktree), ownSetupPatienceMs)
    return () => window.clearTimeout(timer)
  }, [enabled, worktree])
  return !worktree || over !== worktree
}

function idlePreviewRuntime(
  configurations: ProjectRunConfiguration[],
  preferredId: string | null | undefined
): ProjectPreviewRuntimeState | undefined {
  if (!configurations.length) return undefined
  const selected =
    configurations.find(({ id }) => id === preferredId) ??
    configurations.find((configuration) => configuration.default) ??
    configurations[0]
  return {
    configurations,
    desiredStatus: "stopped",
    ...(selected ? { selectedConfigurationId: selected.id } : {}),
    statuses: Object.fromEntries(
      configurations.map(({ id }) => [id, "stopped"])
    ),
  }
}

// A story's managed preview started by itself, once, while its sandbox is
// awake.
function useManagedAutoStart({
  awake,
  cloud,
  configurationId,
  consented,
  enabled,
  userStoryId,
  worktree,
}: {
  awake: boolean
  cloud: ReturnType<typeof useCloudPreviewRuntime>
  configurationId: string | null | undefined
  consented: boolean
  enabled: boolean
  userStoryId: string | undefined
  worktree: string | null | undefined
}) {
  const attemptRef = React.useRef<string | undefined>(undefined)
  const { control, pendingOperation } = cloud
  const configurations = cloud.runtime?.configurations
  const ready = managedPreviewReady(cloud.session)
  React.useEffect(() => {
    if (
      !enabled ||
      !awake ||
      !consented ||
      !userStoryId ||
      !worktree ||
      configurationId === null ||
      pendingOperation ||
      ready ||
      isPreviewAutoStartDisabled(userStoryId)
    )
      return
    const configuration = configurationId
      ? configurations?.find(({ id }) => id === configurationId)
      : (configurations?.find(({ default: isDefault }) => isDefault) ??
        configurations?.[0])
    if (!configuration?.services.length || !configuration.previewService) return
    const attemptKey = `${userStoryId}:${worktree}:${configuration.id}`
    if (attemptRef.current === attemptKey) return
    attemptRef.current = attemptKey
    void control("start", configuration.id)
  }, [
    awake,
    configurationId,
    configurations,
    consented,
    control,
    enabled,
    pendingOperation,
    ready,
    userStoryId,
    worktree,
  ])
}

// Blame stops a local preview nobody used for a while and marks it
// suspended: opening it starts it again.
function useResumeSuspendedLocalPreview(
  viewing: boolean,
  worktree: string | null | undefined,
  runtime: ProjectPreviewRuntimeState | undefined,
  control: (
    action: PreviewRunnerAction,
    configurationId?: string
  ) => Promise<unknown>
) {
  const resumedRef = React.useRef<string | undefined>(undefined)
  const lifecycle = runtime?.lifecycle
  const configurationId = runtime?.selectedConfigurationId
  React.useEffect(() => {
    if (!viewing || !worktree || !configurationId) return
    if (lifecycle?.phase !== "suspended") return
    const key = `${worktree}:${lifecycle.since}`
    if (resumedRef.current === key) return
    resumedRef.current = key
    void control("start", configurationId)
  }, [configurationId, control, lifecycle, viewing, worktree])
}

// A preview in the story's own containers, on this computer or its server.
function useLocalPreviewControl({
  initialization,
  place,
  read,
  runs,
  select,
  server,
  setRuntime,
  userStoryId,
  workspace,
  worktree,
}: {
  initialization: CloudProjectInitialization | undefined
  place: StoryPlace
  read: StorySetupRead
  /** It runs, as its machine last said. */
  runs: boolean
  select: (configurationId: string) => void
  server: StoryServer | undefined
  setRuntime: (runtime: ProjectPreviewRuntimeState) => void
  userStoryId: string | undefined
  workspace: Workspace | undefined
  worktree: string | null | undefined
}) {
  const [pendingOperation, setPendingOperation] =
    React.useState<ProjectRunnerPendingOperation>()
  const [failure, setFailure] = React.useState<{
    connection: boolean
    message: string
    worktree: string
  }>()
  // It runs, or its machine answers again: what failed is over.
  if (failure && (runs || (failure.connection && read.status === "read")))
    setFailure(undefined)
  const control = React.useCallback(
    async (action: PreviewRunnerAction, configurationId?: string) => {
      if (!worktree || !workspace?.controlProjectPreview || pendingOperation)
        return undefined
      if (!configurationId) return undefined
      select(configurationId)
      setPendingOperation({ action, configurationId })
      setFailure(undefined)
      // A preview the user stopped stays stopped until they start it again.
      if (userStoryId && action === "stop") markPreviewStopped(userStoryId)
      else if (userStoryId) clearPreviewStopped(userStoryId)
      try {
        if (action !== "stop")
          await ensureStorySetup(workspace, {
            configurationId,
            initialization,
            worktree,
          })
        const next = await workspace.controlProjectPreview({
          action,
          configurationId,
          worktree,
        })
        setRuntime(next)
        return next
      } catch (error) {
        const report = previewFailureReport(
          { message: readableError(error) },
          { place, server }
        )
        if (previewErrorPlace({ action, background: false, runs }) === "tab")
          setFailure({
            connection: report.kind === "connection",
            message: report.detail,
            worktree,
          })
        else
          toast.error(
            action === "stop"
              ? "The preview couldn't be stopped"
              : report.title,
            {
              description: report.explanation ?? report.detail,
              duration: 15_000,
              position: "bottom-right",
            }
          )
        return undefined
      } finally {
        setPendingOperation(undefined)
      }
    },
    [
      initialization,
      pendingOperation,
      place,
      runs,
      select,
      server,
      setRuntime,
      userStoryId,
      workspace,
      worktree,
    ]
  )
  return {
    control,
    error: failure?.worktree === worktree ? failure : undefined,
    pendingOperation,
  }
}

/**
 * A story with no preview setup of its own gets the project's before it
 * starts. Its own files are asked for once more first, and kept whenever
 * they can be read, or when nothing says that they are not there: its agent
 * may have repaired them.
 */
async function ensureStorySetup(
  workspace: Workspace,
  input: {
    configurationId: string
    initialization:
      | (Pick<
          CloudProjectInitialization,
          "databaseMode" | "runConfigurations"
        > & { previewManifest: PreviewManifest | null })
      | undefined
    worktree: string
  }
) {
  const { configurationId, initialization, worktree } = input
  if (!initialization?.previewManifest || !workspace.projectPreviewRuntimeState)
    return
  const own = await workspace
    .projectPreviewRuntimeState({ workspaceMode: "local-container", worktree })
    .catch(() => undefined)
  if (!own || own.configurations.length) return
  await workspace.prepareProjectPreview({
    worktree,
    previewManifest: initialization.previewManifest,
    runConfigurations: initialization.runConfigurations,
    runConfigurationId: configurationId,
    hostDependenciesChecked: true,
    runtimeProfile: "local-container",
    databaseMode: initialization.databaseMode,
    startsNext: true,
  })
}

export type UserStoryPreviewRunner = ReturnType<
  typeof useUserStoryPreviewRunner
>

function selectedConfigurationId(
  runtime: ProjectPreviewRuntimeState | undefined,
  selectedOverride: string | undefined
) {
  const overrideExists = runtime?.configurations.some(
    ({ id }) => id === selectedOverride
  )
  return overrideExists ? selectedOverride : runtime?.selectedConfigurationId
}
