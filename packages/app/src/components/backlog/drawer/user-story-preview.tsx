import { isHostWindowConfiguration } from "./surfaces/host-window-kind"
import { useProjectServices } from "./preview-service-logs"
import { ProjectRunLogPanel, ServiceLogPanel } from "./preview-run-logs"
import { previewAmbilightShadow } from "./preview-ambilight"
import {
  PreviewAutoStartOff,
  PreviewIdleFrame,
  PreviewLaunchClouds,
  PreviewStartArrow,
  StartedAppWaiting,
} from "./preview-idle-state"
import { PreviewSurface, previewSurfaceType } from "./preview-surface"
import { useStoryManifest } from "./story-preview-manifest"
import {
  CopyIcon,
  ExternalLinkIcon,
  FocusIcon,
  LockIcon,
  NetworkIcon,
  RefreshCwIcon,
} from "lucide-react"
import * as React from "react"
import { flushSync } from "react-dom"
import { toast } from "sonner"

import {
  RunnerControlsLoading,
  RunnerViewGroup,
  type RunnerView,
} from "@/components/backlog/board/project-runner-controls"
import {
  previewServiceStatuses,
  sortRunLogItems,
  type RunLogItem,
} from "@/components/backlog/board/run-log-items"
import {
  PreviewActionsSpace,
  type RunLogEmpty,
} from "@/components/backlog/board/run-log-panel"
import type { UserStory } from "@/components/backlog/data/backlog-data"
import { useStoryPreviewWaiting } from "@/components/backlog/data/preview-environment-waits"
import { managedPresentedPreviewUrl } from "@/components/backlog/drawer/managed-preview-url"
import { ManagedRuntimeSummary } from "@/components/backlog/drawer/managed-runtime-summary"
import { PreviewInitializationState } from "@/components/backlog/drawer/preview-initialization-state"
import { previewFailureReport } from "@/components/backlog/lifecycle/preview-failure"
import { previewServices } from "@/components/backlog/lifecycle/preview-setup"
import {
  previewPageUrl,
  previewState as storyPreviewState,
  type PreviewStage,
  type PreviewState as StoryPreviewState,
} from "@/components/backlog/lifecycle/preview-state"
import {
  PreviewAwayNotice,
  PreviewStateMessage,
} from "@/components/backlog/lifecycle/preview-state-view"
import { useStoryPlace } from "@/components/backlog/lifecycle/use-story-progress"
import { notifyProjectInitializationUpdated } from "@/components/project-initialization/project-initialization-events"
import {
  activePreviewProxy,
  type PreviewProxyInfo,
} from "@/components/backlog/drawer/preview-proxy"
import type { LiveSyncStatus } from "@blame/preview-runtime"
import {
  CloudSyncBadge,
  PreviewUpdateChip,
  useLiveSyncStatus,
} from "@/components/backlog/drawer/cloud-sync-status"
import { usePreviewUpdateNotice } from "@/components/backlog/drawer/preview-update-notice"
import { useReloadAfterChanges } from "@/components/backlog/drawer/preview-auto-reload"
import { previewHotReloads } from "@/components/backlog/drawer/preview-hot-reload"
import { PreviewFailurePanel } from "@/components/backlog/drawer/preview-failure-panel"
import { LocalPreviewAutoStart } from "@/components/backlog/drawer/local-preview-auto-start"
import { localPreviewAutoStartStories } from "@/components/backlog/drawer/local-preview-auto-start-stories"
import { usePreviewSetupRepair } from "@/components/backlog/drawer/preview-setup-repair"
import {
  usePreviewWarmupReady,
  useStartedAppAnswered,
} from "@/components/backlog/drawer/preview-readiness"
import {
  clearPreviewStopped,
  usePreviewStopped,
} from "@/components/backlog/drawer/preview-story-flags"
import {
  blameCloudPreviewOrigin,
  normalizePreviewPath,
  previewAddressOrigin,
  previewAddressPath,
  previewPathUrl,
} from "@/components/backlog/drawer/preview-url"
import {
  useUserStoryPreviewRunner,
  type UserStoryPreviewRunner,
} from "@/components/backlog/drawer/use-user-story-preview-runner"
import { UserStoryPreviewRunnerControls } from "@/components/backlog/drawer/user-story-preview-runner"
import { PreviewVariablesPanel } from "@/components/backlog/drawer/preview-variables-panel"
import { storyPreviewDevtoolsScope } from "@/components/backlog/shared/preview-devtools-scope"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent } from "@/components/ui/tabs"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { usePlatform } from "@/context/platform"
import { pruneRuntimeSessionStates } from "@/lib/runtime-preference"
import { useStoryPreviewAutoStart } from "@/lib/story-preview-auto-start"
import {
  autoStartTipVisible,
  storyPreviewStartsAutomatically,
} from "@/lib/story-preview-auto-start-decision"
import { reportError } from "@/lib/report-error"
import { useLatestCallback } from "@/lib/use-latest-callback"
import { cn } from "@/lib/utils"
import { openSettings } from "@/pages/settings/settings-section"
import {
  destroyReleasedNativePreviewSessions,
  nativePreviewRetainedSessionLimit,
  nativePreviewStatus,
  NativePreviewWarmup,
  PreviewErrorState,
  PreviewLoadingState,
  type NativePreviewState,
  type NativePreviewStateInput,
  type PreviewCaptureHandler,
  type PreviewState,
} from "./native-preview"

// No page to show: what the preview is at instead, and what to do next.
const messageStages = new Set<PreviewStage>([
  "asleep",
  "away",
  "loading",
  "not-set-up",
  "not-started",
  "preparing",
  "stopped",
  "stopping",
  "unreadable",
])

type PreviewLoad = {
  key: string
  location?: string
  locationBlocked?: boolean
  state: PreviewState
}
type PreviewPanelProps = {
  frameRef: React.RefObject<HTMLIFrameElement | null>
  onError: () => void
  onLoad: () => void
  onReload: () => void
  previewKey: string
  previewState: PreviewState
  source: string
  title: string
}
type PreviewUrlWarmupProps = {
  devtoolsScope?: string
  enabled?: boolean
  previewKey: string
  previewUrl?: string
  trigger?: number | string
}
// A preview whose app runs from the project's own runner (a story working
// directly in the project folder): its controls and logs come from there.
export type ProjectRunPreview = {
  surface?: {
    configuration: import("@blame/agent-runtime").ProjectRunConfiguration
    manifest?: import("@blame/agent-runtime").PreviewManifest
  }
  // Hides the native preview while a menu of the controls is open; the
  // views switch between the preview and its logs. Left out where the
  // controls show elsewhere (the header, over its drawer).
  controls?: (props: {
    onMenuOpenChange: (open: boolean) => void
    views: RunnerView[]
  }) => React.ReactNode
  logs: {
    log?: import("@/components/backlog/board/run-log").RunLog
    // What the selected tab shows while it has no output.
    empty: RunLogEmpty
    items: RunLogItem[]
    selected?: string
    onSelect: (id: string) => void
  }
  // Shown with the logs: the app's port held by another app, or one to
  // confirm.
  notice?: React.ReactNode
  // Changes with each run of the app, which then waits to answer again.
  runKey?: string
  // Grows each time the app is started from this preview: its logs show.
  startRequest?: number
}

// What the preview tab shows: the app, its run logs, or its variables.
export type PreviewView = "preview" | "setup-log" | "variables"

type PreviewIslandProps = {
  /** Terminal, screen and device previews have no address or page actions. */
  browserSurface: boolean
  captureDisabled?: boolean
  locationBlocked: boolean
  navigationDisabled?: boolean
  onCapture?: () => void
  onNavigatePath: (path: string) => void
  onOpen: () => void
  onReload: () => void
  previewLocation?: string
  previewProxy?: PreviewProxyInfo
  // The address and page actions show with the page only.
  showAddress: boolean
  source?: string
  syncStatus?: LiveSyncStatus
  updateNotice?: string
}
type PreviewRunnerActionsProps = {
  projectRun?: ProjectRunPreview
  onConfigurationChange?: (configurationId: string, previewUrl?: string) => void
  onMenuOpenChange: (open: boolean) => void
  runner?: UserStoryPreviewRunner
  state: StoryPreviewState
  views: RunnerView[]
}

export function PreviewUrlWarmup({
  devtoolsScope,
  enabled = true,
  previewKey,
  previewUrl,
  trigger,
}: PreviewUrlWarmupProps) {
  const platform = usePlatform()
  const previewBrowser = platform.previewBrowser
  const source = previewUrl ? previewSource(previewUrl) : undefined
  const sessionKey = nativePreviewKeyFor(previewKey, source)
  const storageKey = nativePreviewStorageKeyFor(previewKey, source)
  const ready = usePreviewWarmupReady(
    source,
    Boolean(enabled && previewBrowser),
    trigger
  )
  const completionKey = `${enabled}:${sessionKey}:${String(trigger)}`
  const [completion, setCompletion] = React.useState({
    completed: false,
    key: completionKey,
  })
  const completed = completion.key === completionKey && completion.completed
  const handleState = React.useCallback(
    (state: NativePreviewStateInput) => {
      if (!devtoolsScope && (state.error || (!state.loading && state.url)))
        setCompletion({ completed: true, key: completionKey })
    },
    [completionKey, devtoolsScope]
  )

  if (!previewBrowser || !source || !ready || completed) return null
  return (
    <NativePreviewWarmup
      client={previewBrowser}
      devtoolsScope={devtoolsScope}
      onState={handleState}
      sessionKey={sessionKey}
      source={source}
      storageKey={storageKey}
    />
  )
}

export const UserStoryPreviewWarmup = React.memo(
  function UserStoryPreviewWarmup({
    userStories,
  }: {
    userStories: UserStory[]
  }) {
    const platform = usePlatform()
    const previewBrowser = platform.previewBrowser
    // Off, no story preview starts by itself; a running one is left alone.
    const autoStartEnabled = useStoryPreviewAutoStart()
    const stories = React.useMemo(
      () => nativePreviewWarmupStories(userStories),
      [userStories]
    )
    const cloudStories = React.useMemo(
      () =>
        cloudPreviewWarmupStories(userStories).filter((story) =>
          storyPreviewStartsAutomatically(story, autoStartEnabled)
        ),
      [autoStartEnabled, userStories]
    )
    const localStories = React.useMemo(
      () =>
        localPreviewAutoStartStories(userStories).filter((story) =>
          storyPreviewStartsAutomatically(story, autoStartEnabled)
        ),
      [autoStartEnabled, userStories]
    )
    const previousStatusesRef = React.useRef(
      new Map<string, UserStory["status"]>()
    )

    React.useEffect(() => {
      const previous = previousStatusesRef.current
      const next = new Map(userStories.map((story) => [story.id, story.status]))
      pruneRuntimeSessionStates(
        new Set(
          userStories
            .filter((story) => isActivePreviewStatus(story.status))
            .map((story) => story.id)
        )
      )
      userStories.forEach((story) => {
        if (
          isActivePreviewStatus(story.status) &&
          previous.has(story.id) &&
          !isActivePreviewStatus(previous.get(story.id))
        ) {
          clearPreviewStopped(story.id)
        }
      })
      previousStatusesRef.current = next
    }, [userStories])

    React.useEffect(() => {
      if (stories.length) return
      const timeout = window.setTimeout(destroyReleasedNativePreviewSessions)
      return () => window.clearTimeout(timeout)
    }, [stories.length])

    return [
      ...cloudStories.map((story) => (
        <CloudPreviewAutoStart key={`cloud:${story.id}`} story={story} />
      )),
      ...localStories.map((story) => (
        <LocalPreviewAutoStart key={`local:${story.id}`} story={story} />
      )),
      ...(previewBrowser
        ? stories.map((story) => {
            const source = previewSource(story.previewUrl ?? "")
            const previewScope = storyPreviewDevtoolsScope(story.id)
            const sessionSource = `${source}:local:${story.worktree}`
            return (
              <NativePreviewWarmup
                key={nativePreviewKeyFor(previewScope, sessionSource)}
                client={previewBrowser}
                devtoolsScope={previewScope}
                previewWorktree={story.worktree ?? undefined}
                sessionKey={nativePreviewKeyFor(previewScope, sessionSource)}
                source={source}
                storageKey={nativePreviewStorageKeyFor(previewScope, source)}
              />
            )
          })
        : []),
    ]
  },
  equalUserStoryPreviewWarmupProps
)

function CloudPreviewAutoStart({ story }: { story: UserStory }) {
  useUserStoryPreviewRunner(story.worktree, true, story.id, {
    autoStart: true,
    autoStartConfigurationId: story.runConfigurationId,
    place: "cloud",
    runConfigurationId: story.runConfigurationId,
    sandboxed: story.runMode === "vercel-compose",
    workspaceMode: story.workspaceMode,
  })
  return null
}

function openGeneralSettings() {
  openSettings("general")
}

// A host story runs on this computer itself, outside Blame Runtime: no
// managed preview runs for it, its agent runs what it needs itself.
export const UserStoryPreview = React.memo(function UserStoryPreview(
  props: React.ComponentProps<typeof ManagedUserStoryPreview>
) {
  if (props.userStory?.workspaceMode === "host")
    return (
      <div className="flex h-full items-center justify-center p-8 text-center text-sm text-muted-foreground">
        This story runs on this computer itself, outside Blame Runtime: it has
        no preview here. Its agent runs what it needs in its own worktree.
      </div>
    )
  return <ManagedUserStoryPreview {...props} />
})

const ManagedUserStoryPreview = React.memo(function ManagedUserStoryPreview({
  covered = false,
  onCapture,
  onRunConfigurationChange,
  previewSessionKey,
  previewTitle,
  previewUrl: previewUrlInput,
  projectRun,
  userStory,
  view,
  visible = true,
  workspaceMode,
  worktree,
  onReadyChange,
  onViewChange,
}: {
  // Something drawn over the preview from outside, such as a menu of the
  // header's controls: the native page, drawn above the app, steps aside.
  covered?: boolean
  onCapture?: (file: File) => void
  onRunConfigurationChange?: (
    configurationId: string,
    previewUrl?: string
  ) => void
  previewSessionKey?: string
  previewTitle?: string
  previewUrl?: string
  projectRun?: ProjectRunPreview
  userStory?: UserStory
  // Set by a parent that shows the view elsewhere too (the header).
  view?: PreviewView
  visible?: boolean
  // Where a worktree with no story runs (an epic's preview, in the VM).
  workspaceMode?: "local-container"
  worktree?: string
  // Whether the page is there to see, for a tab that shows it too.
  onReadyChange?: (ready: boolean) => void
  onViewChange?: (view: PreviewView) => void
}) {
  const platform = usePlatform()
  const previewBrowser = platform.previewBrowser
  const environmentChecking = useStoryPreviewWaiting(userStory?.id)
  const [recoveredPreviewUrl, setRecoveredPreviewUrl] = React.useState<
    string | undefined
  >()
  const [previewLoad, setPreviewLoad] = React.useState<PreviewLoad>({
    key: "",
    state: "loading",
  })
  const [reloadKey, setReloadKey] = React.useState(0)
  const frameRef = React.useRef<HTMLIFrameElement>(null)
  const locationIntervalRef = React.useRef<number | undefined>(undefined)
  const requestRef = React.useRef<AbortController | undefined>(undefined)
  const timeoutRef = React.useRef<number | undefined>(undefined)
  const previewLabel = userStory?.id ?? previewTitle ?? "preview"
  const previewScope = userStory
    ? storyPreviewDevtoolsScope(userStory.id)
    : previewSessionKey
  const previewIdentity = previewScope ?? previewLabel
  const projectRunMode = Boolean(projectRun)
  const autoStartEnabled = useStoryPreviewAutoStart()
  const setupLogWorktree = projectRunMode
    ? undefined
    : (userStory?.worktree ?? worktree)
  const configuredPreviewUrl = projectRunMode
    ? previewUrlInput
    : (userStory?.previewUrl ?? previewUrlInput)
  const { place: storyPlace, server } = useStoryPlace(userStory)
  const previewRunner = useUserStoryPreviewRunner(
    setupLogWorktree,
    visible && !projectRunMode,
    projectRunMode ? undefined : userStory?.id,
    {
      place: storyPlace,
      runConfigurationId: userStory?.runConfigurationId,
      sandboxed: userStory?.runMode === "vercel-compose",
      server,
      workspaceMode: userStory?.workspaceMode ?? workspaceMode,
    }
  )
  const previewWorktree =
    previewRunner.profile === "local-container" ? setupLogWorktree : undefined
  const runtimeLifecycle = previewRunner.lifecycle
  const syncStatus = useLiveSyncStatus(
    previewRunner.profile === "local-container"
      ? undefined
      : previewRunner.previewSessionId
  )
  const updateNotice = usePreviewUpdateNotice({
    syncSequence: syncStatus?.sequence,
    changedFiles: syncStatus?.changedFiles,
    agentRunning: userStory?.agentStatus === "Running",
  })
  const managedPreview =
    !projectRunMode && previewRunner.profile !== "local-container"
  const surfaceManifest = useStoryManifest({
    account: projectRunMode ? undefined : previewRunner.manifest,
    background: managedPreview,
    provided: projectRun?.surface?.manifest,
    refreshKey: `${runtimeLifecycle?.phase}:${previewRunner.setup.source}`,
    worktree: setupLogWorktree ?? undefined,
  })
  useReloadAfterChanges({
    enabled:
      previewHotReloads(surfaceManifest?.project?.detectedStack) === false,
    syncSequence: syncStatus?.sequence,
    agentRunning: userStory?.agentStatus === "Running",
    setReloadKey,
  })
  useReloadAfterRecovery(runtimeLifecycle?.status, setReloadKey)
  const previewUrl = previewPageUrl({
    answered: previewRunner.answered || managedPreview,
    current: previewRunner.runtime?.previewUrl,
    last: recoveredPreviewUrl ?? configuredPreviewUrl ?? undefined,
    link: previewRunner.link,
  })
  const baseSource = previewUrl ? previewSource(previewUrl) : undefined
  const nativePreviewSessionKey = nativePreviewKeyFor(
    previewIdentity,
    previewRunner.previewSessionId
      ? `${baseSource}:${previewRunner.previewSessionId}`
      : previewWorktree
        ? `${baseSource}:local:${previewWorktree}`
        : baseSource
  )
  const nativePreviewStorageKey = nativePreviewStorageKeyFor(
    previewIdentity,
    baseSource
  )
  const [editedPreview, setEditedPreview] = React.useState<{
    baseSource?: string
    url: string
  }>()
  const source =
    editedPreview && editedPreview.baseSource === baseSource
      ? editedPreview.url
      : baseSource
  const previewKey = source ? `${source}-${reloadKey}` : ""
  const nativePreviewKey = source ?? ""
  const startedAppAnswered = useStartedAppAnswered(
    source,
    projectRun?.runKey,
    projectRunMode
  )
  const projectRunWaiting = Boolean(
    projectRunMode && source && !startedAppAnswered
  )
  const pageState =
    previewLoad.key === previewKey ? previewLoad.state : "loading"
  const previewLocation =
    previewLoad.key === previewKey ? previewLoad.location : undefined
  const locationBlocked =
    previewLoad.key === previewKey && previewLoad.locationBlocked
  const hasSetupLog = projectRunMode || Boolean(setupLogWorktree)
  const [selectedLogServiceChoice, setSelectedLogService] = React.useState("")
  const [runnerMenuOpen, setRunnerMenuOpen] = React.useState(false)
  // The page first, even before its app runs.
  const [tabChoice, setTabChoice] = React.useState<PreviewView>("preview")
  const tab = view ?? tabChoice
  const setTab = useLatestCallback((next: PreviewView) => {
    setTabChoice(next)
    onViewChange?.(next)
  })
  const startingRef = React.useRef(false)
  // Opened on its logs, the page does not take over until it reloads.
  const autoSelectedPreviewSourceRef = React.useRef<string | undefined>(
    view === "setup-log" ? source : undefined
  )
  const repairPreviewSetup = usePreviewSetupRepair(
    setupLogWorktree,
    userStory?.id
  )
  const surfaceConfiguration =
    projectRun?.surface?.configuration ??
    previewRunner.runtime?.configurations.find(
      ({ id }) => id === previewRunner.selectedId
    )
  const browserSurface =
    previewSurfaceType(surfaceConfiguration, surfaceManifest) === "web"
  const stoppedByPerson = usePreviewStopped(userStory?.id)
  // Where the preview is, whatever runs it: the one thing its tab shows.
  const state = storyPreviewState(
    projectRunMode
      ? {
          link: "connected",
          page: source ? { answers: !projectRunWaiting } : undefined,
          place: "direct",
          setup: { status: "ready" },
          workspace: true,
        }
      : {
          checking: environmentChecking,
          error: previewRunner.error,
          lifecycle: runtimeLifecycle,
          lifecycleCode: previewRunner.failureCode,
          link: previewRunner.link,
          off: previewRunner.off,
          page: source ? { answers: true } : undefined,
          pending: previewRunner.pendingOperation?.action,
          place: storyPlace,
          server,
          setup: previewRunner.setup,
          stopped: stoppedByPerson,
          unknown: previewRunner.unknown,
          wanted: previewRunner.runtime?.desiredStatus === "running",
          workspace: Boolean(setupLogWorktree),
        }
  )
  const starting = state.stage === "starting"
  const failure =
    state.stage === "failed" && state.failure
      ? previewFailureReport(
          { code: state.failureCode, message: state.failure },
          { place: storyPlace, server }
        )
      : undefined
  const surfaced = Boolean(
    surfaceConfiguration?.previewService ||
    surfaceConfiguration?.previewTarget ||
    isHostWindowConfiguration(surfaceConfiguration)
  )
  // A configuration that only runs services has no page to say more about.
  const configured = projectRunMode
    ? surfaced || Boolean(surfaceConfiguration?.previewUrl)
    : !surfaceConfiguration ||
      surfaced ||
      Boolean(surfaceConfiguration.previewUrl)
  const message = configured && messageStages.has(state.stage)
  const hasPreviewSurface = Boolean(source || configured || starting || failure)
  const hasVariables = Boolean(setupLogWorktree)
  const activeTab = activePreviewTab(
    tab,
    hasPreviewSurface,
    hasSetupLog,
    hasVariables
  )
  const listedServices = useProjectServices(
    visible && activeTab === "setup-log" && !managedPreview
      ? setupLogWorktree
      : undefined,
    server?.state
  )
  const setup = previewRunner.setup
  const services = React.useMemo(
    () =>
      previewServices({
        listed: managedPreview
          ? surfaceConfiguration?.services
          : listedServices,
        manifest: surfaceManifest,
        setup,
      }),
    [
      listedServices,
      managedPreview,
      setup,
      surfaceConfiguration?.services,
      surfaceManifest,
    ]
  )
  const [nativePreviewState, setNativePreviewState] =
    React.useState<NativePreviewState>()
  const [previewCapture, setPreviewCapture] =
    React.useState<PreviewCaptureHandler>()
  const activeNativePreviewState =
    nativePreviewState?.key === nativePreviewKey
      ? nativePreviewState
      : undefined

  const serviceItems = React.useMemo(() => {
    if (!services) return undefined
    const statuses = previewServiceStatuses(
      previewRunner.runtime,
      services,
      surfaceManifest
    )
    return sortRunLogItems(
      services.map((id) => ({ id, label: id, status: statuses?.[id] }))
    )
  }, [previewRunner.runtime, services, surfaceManifest])
  const selectedLogService = services?.includes(selectedLogServiceChoice)
    ? selectedLogServiceChoice
    : defaultLogService(serviceItems, surfaceConfiguration?.previewService)
  const hasNativePreview = Boolean(
    previewBrowser && source && !projectRunWaiting
  )
  const displayedPreviewState = hasNativePreview
    ? nativePreviewStatus(activeNativePreviewState)
    : projectRunWaiting
      ? "loading"
      : pageState
  // A start seen from here: the clouds stay up until the page has loaded,
  // fill the frame and melt into a neutral, and the page appears out of it.
  const launching = starting || state.stage === "opening"
  const [launch, setLaunch] = React.useState<PreviewLaunch>()
  if (launching && launch !== "loading") setLaunch("loading")
  else if (!launching && launch === "loading") {
    if (!source || failure || message) setLaunch(undefined)
    else if (displayedPreviewState !== "loading") setLaunch("filling")
  }
  React.useEffect(() => {
    const next = nextPreviewLaunch(launch, launching)
    if (!next) return
    const timer = window.setTimeout(() => setLaunch(next.launch), next.after)
    return () => window.clearTimeout(timer)
  }, [launch, launching])
  const pageCovered = launch === "loading" || launch === "filling"
  const revealColor = launch === "revealing" ? previewRevealColor() : undefined
  const displayedPreviewLocation = hasNativePreview
    ? activeNativePreviewState?.url
    : previewLocation
  const logicalPreviewLocation = displayedPreviewLocation ?? source
  const presentedSource = managedPreview
    ? managedPresentedPreviewUrl(previewRunner.publicPreviewUrl, source)
    : source
  const presentedPreviewLocation = managedPreview
    ? managedPresentedPreviewUrl(
        previewRunner.publicPreviewUrl,
        logicalPreviewLocation
      )
    : displayedPreviewLocation
  const previewProxy = activePreviewProxy({
    cloudBridgeRequired: Boolean(
      previewRunner.integratedPreviewRequired && source
    ),
    localBridgeActive: Boolean(hasNativePreview && previewWorktree),
    logicalUrl: logicalPreviewLocation,
    presentedUrl: presentedPreviewLocation,
    publicUrl: previewRunner.publicPreviewUrl,
    reasons: previewRunner.previewProxyReasons,
  })
  const displayedLocationBlocked = hasNativePreview
    ? false
    : Boolean(locationBlocked)
  const clearPreviewRequest = React.useCallback(() => {
    requestRef.current?.abort()
    requestRef.current = undefined
    if (timeoutRef.current) window.clearTimeout(timeoutRef.current)
    timeoutRef.current = undefined
  }, [])

  const clearLocationInterval = React.useCallback(() => {
    if (!locationIntervalRef.current) return
    window.clearInterval(locationIntervalRef.current)
    locationIntervalRef.current = undefined
  }, [])

  const syncFrameLocation = React.useCallback(() => {
    const location = frameRef.current
      ? previewFrameLocation(frameRef.current, source)
      : undefined
    if (!location) {
      setPreviewLoad((current) =>
        current.key === previewKey && current.locationBlocked
          ? current
          : {
              key: previewKey,
              location:
                current.key === previewKey ? current.location : undefined,
              locationBlocked: true,
              state: "loaded",
            }
      )
      return
    }
    setPreviewLoad((current) =>
      current.key === previewKey &&
      current.location === location &&
      !current.locationBlocked
        ? current
        : { key: previewKey, location, state: "loaded" }
    )
  }, [previewKey, source])

  React.useEffect(() => {
    if (!source || previewBrowser) return
    clearPreviewRequest()
    clearLocationInterval()
    const controller = new AbortController()
    requestRef.current = controller
    timeoutRef.current = window.setTimeout(
      () =>
        setPreviewLoad({ key: previewKey, location: source, state: "error" }),
      12000
    )
    void fetch(source, { mode: "no-cors", signal: controller.signal }).catch(
      () => {
        if (requestRef.current !== controller || controller.signal.aborted)
          return
        setPreviewLoad({ key: previewKey, location: source, state: "error" })
      }
    )
    return () => {
      clearLocationInterval()
      clearPreviewRequest()
    }
  }, [
    clearLocationInterval,
    clearPreviewRequest,
    previewBrowser,
    previewKey,
    source,
  ])

  const reloadPreview = () => {
    setReloadKey((current) => current + 1)
    if (!managedPreview) recoverPreview()
  }

  const recoverPreview = () => {
    if (
      managedPreview ||
      !setupLogWorktree ||
      !platform.workspace?.ensureProjectPreviewUrl
    )
      return
    void platform.workspace
      .ensureProjectPreviewUrl({
        workspaceMode: userStory?.workspaceMode ?? "local-container",
        worktree: setupLogWorktree,
      })
      .then((previewUrl) => {
        if (previewUrl) setRecoveredPreviewUrl(previewUrl)
      })
      .catch(() => undefined)
  }

  const showPreview = () => {
    clearPreviewRequest()
    clearLocationInterval()
    setPreviewLoad({
      key: previewKey,
      location: source,
      state: "loaded",
    })
    syncFrameLocation()
    locationIntervalRef.current = window.setInterval(syncFrameLocation, 250)
  }

  const showPreviewError = () => {
    clearPreviewRequest()
    clearLocationInterval()
    setPreviewLoad({ key: previewKey, location: source, state: "error" })
  }

  const openPreview = () => {
    if (previewRunner.previewSessionId && platform.previewRuntime) {
      void platform.previewRuntime
        .openExternal({ sessionId: previewRunner.previewSessionId })
        .catch((error: unknown) =>
          reportError("The preview couldn't be opened", error)
        )
      return
    }
    const target = displayedPreviewLocation ?? source
    if (!target) return
    if (platform.openExternalLink) return platform.openExternalLink(target)
    window.open(target, "_blank", "noopener,noreferrer")
  }
  const navigatePreviewPath = React.useCallback(
    (path: string) => {
      if (!source) return
      setEditedPreview({
        baseSource,
        url: previewPathUrl(source, path),
      })
    },
    [baseSource, source]
  )
  const handleNativePreviewState = React.useCallback(
    (state: { error?: string; loading: boolean; url?: string }) =>
      setNativePreviewState({ ...state, key: nativePreviewKey }),
    [nativePreviewKey]
  )
  const capturePreview = React.useCallback(() => {
    if (!previewCapture) return
    void previewCapture()
      .then((file) => {
        if (file) onCapture?.(file)
      })
      .catch((error: unknown) =>
        reportError("The page couldn't be captured", error)
      )
  }, [onCapture, previewCapture])
  const setPreviewCaptureHandler = React.useCallback(
    (capture?: PreviewCaptureHandler) => setPreviewCapture(() => capture),
    []
  )

  React.useEffect(() => {
    if (!source || projectRunWaiting) return
    if (autoSelectedPreviewSourceRef.current === source) return
    autoSelectedPreviewSourceRef.current = source
    setTab("preview")
  }, [projectRunWaiting, setTab, source])

  // Started from this preview: the view showing stays, and the page takes
  // over once the app answers.
  const startRequest = projectRun?.startRequest ?? 0
  const startRequestRef = React.useRef(startRequest)
  React.useEffect(() => {
    if (startRequestRef.current === startRequest) return
    startRequestRef.current = startRequest
    autoSelectedPreviewSourceRef.current = undefined
  }, [startRequest])

  React.useEffect(() => {
    const justStarted = starting && !startingRef.current
    startingRef.current = starting
    if (justStarted) setTab("preview")
  }, [setTab, starting])

  // The page is there to see: its app answers.
  const previewReady = Boolean(source && state.stage === "ready")
  React.useEffect(() => {
    onReadyChange?.(previewReady)
    return () => onReadyChange?.(false)
  }, [onReadyChange, previewReady])
  const views: RunnerView[] = [
    {
      id: "preview",
      active: activeTab === "preview",
      ready: previewReady,
      unavailable: hasPreviewSurface
        ? undefined
        : "Start the app to see its preview",
      onSelect: () => setTab("preview"),
    },
    {
      id: "logs",
      active: activeTab === "setup-log",
      unavailable: hasSetupLog ? undefined : "No run logs yet",
      onSelect: () => setTab("setup-log"),
    },
    ...(hasVariables
      ? [
          {
            id: "variables" as const,
            active: activeTab === "variables",
            onSelect: () => setTab("variables"),
          },
        ]
      : []),
  ]
  const actions =
    projectRun && !projectRun.controls ? null : (
      <PreviewRunnerActions
        projectRun={projectRun}
        runner={projectRunMode ? undefined : previewRunner}
        state={state}
        views={views}
        onConfigurationChange={onRunConfigurationChange}
        onMenuOpenChange={setRunnerMenuOpen}
      />
    )
  // A parent showing the view (the header) follows the one shown, which
  // differs when the one asked for is not there.
  const shownView = view ? activeTab : undefined
  React.useEffect(() => {
    if (shownView && shownView !== view) onViewChange?.(shownView)
  }, [onViewChange, shownView, view])
  const [actionsRef, actionsSize] = useRunnerActionsSize()
  const restart = () =>
    void previewRunner.control("restart", previewRunner.selectedId)

  return (
    // Not clipped: the page's glow reaches up under the drawer's header.
    <div className="h-full min-h-0">
      <Tabs
        value={activeTab}
        className="preview-toolbar-container relative h-full min-h-0 gap-0"
        style={
          {
            "--preview-actions-space": actions
              ? `${actionsSize.width + 8}px`
              : "0px",
            ...(actionsSize.start
              ? {
                  "--preview-start-half": `${actionsSize.start.half}px`,
                  "--preview-start-right": `${actionsSize.start.right}px`,
                  "--preview-start-top": `${actionsSize.start.top}px`,
                }
              : {}),
          } as React.CSSProperties
        }
      >
        {/* One element whatever the view, so its switch slides between
              them: the toolbar of each view leaves it room. */}
        {actions ? (
          <div
            ref={actionsRef}
            className="pointer-events-auto absolute top-4 right-4 z-30 flex h-10 items-center gap-1.5"
          >
            {actions}
          </div>
        ) : null}
        {activeTab !== "setup-log" && (
          <PreviewIsland
            browserSurface={browserSurface}
            captureDisabled={projectRunWaiting || !previewCapture}
            locationBlocked={displayedLocationBlocked}
            navigationDisabled={starting || !source}
            onCapture={capturePreview}
            onNavigatePath={navigatePreviewPath}
            onOpen={openPreview}
            onReload={reloadPreview}
            previewLocation={presentedPreviewLocation}
            previewProxy={previewProxy}
            showAddress={activeTab === "preview"}
            source={presentedSource}
            syncStatus={syncStatus}
            updateNotice={updateNotice}
          />
        )}
        {hasPreviewSurface && (
          <TabsContent
            forceMount
            value="preview"
            className={cn(
              "relative h-full min-h-0",
              activeTab !== "preview" && "hidden"
            )}
          >
            {/* With no page, only a screen, a terminal or a device shows
                something of its own. */}
            {(source || (surfaced && !browserSurface && !message)) &&
              (projectRunWaiting ? null : previewBrowser ? (
                <PreviewSurface
                  configuration={surfaceConfiguration}
                  manifest={surfaceManifest}
                  onRestart={restart}
                  storyId={userStory?.id}
                  projectId={userStory?.projectId}
                  workspaceMode={userStory?.workspaceMode}
                  runRequested={
                    previewRunner.runtime?.desiredStatus === "running"
                  }
                  surfaceWorktree={setupLogWorktree ?? undefined}
                  client={previewBrowser}
                  devtoolsScope={previewScope}
                  onCaptureReady={setPreviewCaptureHandler}
                  onState={handleNativePreviewState}
                  previewKey={nativePreviewKey}
                  previewState={displayedPreviewState}
                  previewSessionId={previewRunner.previewSessionId}
                  previewWorktree={previewWorktree}
                  reloadKey={reloadKey}
                  revealColor={revealColor}
                  sessionKey={nativePreviewSessionKey}
                  source={source ?? ""}
                  storageKey={nativePreviewStorageKey}
                  visible={
                    visible &&
                    activeTab === "preview" &&
                    !runnerMenuOpen &&
                    !covered &&
                    !pageCovered &&
                    !starting &&
                    !message &&
                    !failure
                  }
                />
              ) : (
                <PreviewPanel
                  frameRef={frameRef}
                  onError={showPreviewError}
                  onLoad={showPreview}
                  onReload={reloadPreview}
                  previewKey={previewKey}
                  previewState={pageState}
                  source={source ?? ""}
                  title={`${previewLabel} preview`}
                />
              ))}
            {/* One frame from the first wait to the page: what it says
                  changes, it stays. */}
            {(message || launching || launch) && (
              <div
                className={cn(
                  "absolute inset-0 z-10 transition-opacity duration-[450ms] ease-out",
                  // Over a page in the app's own frame, the cover fades
                  // here; a native page fades its own (revealColor).
                  launch === "revealing" && !previewBrowser && "opacity-0"
                )}
              >
                <PreviewIdleFrame
                  backdrop={
                    launching || launch ? (
                      <PreviewLaunchClouds
                        filling={launch === "filling" || launch === "revealing"}
                      />
                    ) : null
                  }
                >
                  <div
                    className={cn(
                      "h-full transition-opacity duration-300",
                      (launch === "filling" || launch === "revealing") &&
                        "opacity-0"
                    )}
                  >
                    {message ? (
                      <PreviewStateMessage
                        state={state}
                        onRetry={
                          userStory
                            ? () =>
                                notifyProjectInitializationUpdated(
                                  userStory.projectId
                                )
                            : undefined
                        }
                      >
                        {state.stage === "not-started" &&
                        autoStartTipVisible({
                          autoStartEnabled,
                          projectRunMode,
                          workspaceMode: userStory?.workspaceMode,
                        }) ? (
                          <PreviewAutoStartOff onOpen={openGeneralSettings} />
                        ) : null}
                      </PreviewStateMessage>
                    ) : projectRunMode ? (
                      <StartedAppWaiting key="app" source={source ?? ""} />
                    ) : (
                      <div
                        key="starting"
                        className="h-full animate-in duration-500 fade-in-0 motion-reduce:animate-none"
                      >
                        <PreviewInitializationState
                          lifecycle={runtimeLifecycle}
                          managed={managedPreview}
                          opening={!launching}
                          waking={previewRunner.link === "asleep"}
                        />
                      </div>
                    )}
                  </div>
                </PreviewIdleFrame>
                {message && state.startable && actionsSize.start ? (
                  <PreviewStartArrow />
                ) : null}
              </div>
            )}
            {failure && (
              <div className="absolute inset-0 z-10">
                <PreviewFailurePanel
                  report={failure}
                  onOpenLogs={() => setTab("setup-log")}
                  onOpenVariables={
                    hasVariables ? () => setTab("variables") : undefined
                  }
                  onRestart={restart}
                  repair={
                    previewRunner.profile === "local-container"
                      ? repairPreviewSetup(failure.detail)
                      : undefined
                  }
                  restarting={Boolean(previewRunner.pendingOperation)}
                />
              </div>
            )}
          </TabsContent>
        )}
        {hasSetupLog && (
          <TabsContent
            value="setup-log"
            className="h-full min-h-0 overflow-hidden"
          >
            {projectRun ? (
              <ProjectRunLogPanel
                logs={projectRun.logs}
                notice={projectRun.notice}
              />
            ) : (
              <ServiceLogPanel
                items={serviceItems}
                managed={managedPreview}
                previewSessionId={previewRunner.previewSessionId}
                service={selectedLogService}
                state={state}
                worktree={visible ? setupLogWorktree : undefined}
                onServiceChange={setSelectedLogService}
              />
            )}
          </TabsContent>
        )}
        {hasVariables && (
          <TabsContent
            value="variables"
            className="h-full min-h-0 overflow-hidden"
          >
            <PreviewVariablesPanel
              worktree={setupLogWorktree}
              active={visible && activeTab === "variables"}
              blocked={
                state.stage === "away" ||
                (managedPreview && state.stage === "asleep")
                  ? state
                  : undefined
              }
              onApply={
                !managedPreview && previewRunner.selectedId
                  ? () =>
                      previewRunner.control("start", previewRunner.selectedId)
                  : undefined
              }
            />
          </TabsContent>
        )}
      </Tabs>
    </div>
  )
})

function PreviewPanel({
  frameRef,
  onError,
  onLoad,
  onReload,
  previewKey,
  previewState,
  source,
  title,
}: PreviewPanelProps) {
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden px-4 pt-16 pb-4">
      <div
        className="relative min-h-0 flex-1 overflow-hidden rounded-lg border bg-background transition-shadow duration-700"
        style={{ boxShadow: previewAmbilightShadow() }}
      >
        <iframe
          ref={frameRef}
          key={previewKey}
          className="h-full w-full border-0 bg-background"
          src={source}
          title={title}
          onError={onError}
          onLoad={onLoad}
        />
        {previewState === "loading" && <PreviewLoadingState />}
        {previewState === "error" && <PreviewErrorState onReload={onReload} />}
      </div>
    </div>
  )
}

function PreviewIsland({
  browserSurface,
  captureDisabled,
  locationBlocked,
  navigationDisabled,
  onCapture,
  onNavigatePath,
  onOpen,
  onReload,
  previewLocation,
  previewProxy,
  showAddress,
  source,
  syncStatus,
  updateNotice,
}: PreviewIslandProps) {
  return (
    <div className="preview-toolbar pointer-events-none absolute inset-x-4 top-4 z-20 flex h-10 min-w-0 items-center gap-1.5">
      {showAddress && browserSurface ? (
        <>
          <PreviewAddress
            disabled={navigationDisabled}
            locationBlocked={locationBlocked}
            onNavigatePath={onNavigatePath}
            onOpen={onOpen}
            previewLocation={previewLocation}
            previewProxy={previewProxy}
            source={source}
            syncStatus={syncStatus}
            updateNotice={updateNotice}
          />
          <PreviewActions
            captureDisabled={navigationDisabled || captureDisabled}
            onCapture={onCapture}
            onReload={onReload}
            refreshDisabled={navigationDisabled}
          />
        </>
      ) : (
        <span className="min-w-0 flex-1" />
      )}
      <PreviewActionsSpace />
    </div>
  )
}

// The runner's controls with the preview's views, at the right end of the
// toolbar whatever the view: where the header keeps them too.
function PreviewRunnerActions({
  projectRun,
  onConfigurationChange,
  onMenuOpenChange,
  runner,
  state,
  views,
}: PreviewRunnerActionsProps) {
  const managed = runner && runner.profile !== "local-container"
  return (
    <>
      {state.away ? <PreviewAwayNotice title={state.away} /> : null}
      {managed && runner.previewSessionId ? (
        <ManagedRuntimeSummary
          asleep={runner.link === "asleep"}
          sessionId={runner.previewSessionId}
        />
      ) : null}
      {projectRun ? (
        projectRun.controls?.({ onMenuOpenChange, views })
      ) : runner?.runtime ? (
        <UserStoryPreviewRunnerControls
          disabled={state.stage === "away" || state.stage === "preparing"}
          runner={runner}
          views={views}
          onConfigurationChange={onConfigurationChange}
          onMenuOpenChange={onMenuOpenChange}
        />
      ) : state.stage === "loading" ? (
        <RunnerControlsLoading views={views} />
      ) : (
        <RunnerViewGroup views={views} />
      )}
    </>
  )
}

function PreviewActions({
  captureDisabled,
  onCapture,
  onReload,
  refreshDisabled,
}: {
  captureDisabled?: boolean
  onCapture?: () => void
  onReload: () => void
  refreshDisabled?: boolean
}) {
  return (
    <>
      <Button
        aria-label="Refresh preview"
        className="pointer-events-auto size-9 shrink-0 rounded-full border bg-popover shadow-sm"
        disabled={refreshDisabled}
        size="icon"
        title="Refresh preview"
        type="button"
        variant="outline"
        onClick={onReload}
      >
        <RefreshCwIcon />
      </Button>
      <Button
        aria-label="Capture preview"
        className="pointer-events-auto size-9 shrink-0 rounded-full border bg-popover shadow-sm"
        disabled={captureDisabled}
        size="icon"
        title="Capture preview"
        type="button"
        variant="outline"
        onClick={onCapture}
      >
        <FocusIcon />
      </Button>
    </>
  )
}

function PreviewAddress({
  disabled,
  locationBlocked,
  onNavigatePath,
  onOpen,
  previewLocation,
  previewProxy,
  source,
  syncStatus,
  updateNotice,
}: {
  disabled?: boolean
  locationBlocked: boolean
  onNavigatePath: (path: string) => void
  onOpen: () => void
  previewLocation?: string
  previewProxy?: PreviewProxyInfo
  source?: string
  syncStatus?: LiveSyncStatus
  updateNotice?: string
}) {
  const address = previewLocation ?? source ?? ""
  const path = address ? previewAddressPath(address) : ""
  const [draft, setDraft] = React.useState({ path, value: path })
  const draftPath = draft.path === path ? draft.value : path

  const commitPath = () => {
    if (disabled) return
    const nextPath = normalizePreviewPath(draftPath)
    setDraft({ path, value: nextPath })
    if (nextPath !== path) onNavigatePath(nextPath)
  }

  const copyAddress = () => {
    if (disabled || !address) return
    const clipboard = navigator.clipboard
    if (!clipboard) {
      toast.error("Unable to copy preview URL", { position: "bottom-right" })
      return
    }
    void clipboard
      .writeText(address)
      .then(() =>
        toast.success("Preview URL copied", { position: "bottom-right" })
      )
      .catch(() =>
        toast.error("Unable to copy preview URL", {
          position: "bottom-right",
        })
      )
  }

  return (
    <TooltipProvider>
      <div className="preview-address pointer-events-auto flex h-10 min-w-0 flex-1 items-center overflow-hidden rounded-full border bg-popover py-1 pr-1.5 pl-4 shadow-sm">
        {source ? (
          <PreviewAddressOrigin source={source} />
        ) : (
          <span className="shrink-0 text-sm text-muted-foreground/50">
            Preview URL
          </span>
        )}
        <input
          aria-label="Preview path"
          className="w-8 min-w-0 flex-1 bg-transparent text-sm text-muted-foreground outline-none"
          disabled={disabled}
          spellCheck={false}
          value={draftPath}
          onBlur={commitPath}
          onChange={(event) =>
            setDraft({ path, value: event.currentTarget.value })
          }
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur()
            if (event.key === "Escape") {
              setDraft({ path, value: path })
              event.currentTarget.blur()
            }
          }}
        />
        <PreviewUpdateChip message={updateNotice} />
        <CloudSyncBadge status={syncStatus} />
        {previewProxy && <PreviewProxyBadge proxy={previewProxy} />}
        {locationBlocked && <BlockedLocationBadge />}
        <Button
          aria-label="Copy preview URL"
          className="ml-1 size-7 shrink-0 rounded-full"
          disabled={disabled}
          size="icon"
          title={
            previewProxy?.kind === "cloud"
              ? "Copy public preview URL"
              : "Copy preview URL"
          }
          type="button"
          variant="ghost"
          onClick={copyAddress}
        >
          <CopyIcon />
        </Button>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              aria-label="Open preview in browser"
              className="size-7 shrink-0 rounded-full"
              disabled={disabled}
              size="icon"
              type="button"
              variant="ghost"
              onClick={onOpen}
            >
              <ExternalLinkIcon />
            </Button>
          </TooltipTrigger>
          <TooltipContent className="max-w-72 text-pretty" sideOffset={6}>
            {previewProxy?.kind === "cloud"
              ? "Open the public URL. Browser bindings proxied by Blame may not work outside the app."
              : previewProxy?.kind === "local"
                ? "Open the direct local preview URL. The isolated proxy is only used inside Blame."
                : "Open preview in browser"}
          </TooltipContent>
        </Tooltip>
      </div>
    </TooltipProvider>
  )
}

function PreviewAddressOrigin({ source }: { source: string }) {
  const origin = previewAddressOrigin(source)
  const cloud = blameCloudPreviewOrigin(source)
  if (!cloud) {
    return (
      <span
        className="max-w-2/3 shrink truncate text-sm text-muted-foreground/70"
        title={origin}
      >
        {origin}
      </span>
    )
  }
  return (
    <span
      aria-label={origin}
      className="flex shrink-0 items-center text-sm whitespace-nowrap"
      title={origin}
    >
      <span className="preview-cloud-origin-gradient preview-cloud-origin-gradient-protocol">
        {cloud.protocol}
      </span>
      <span className="text-muted-foreground/70">
        {cloud.compactIdentifier}
      </span>
      <span className="preview-cloud-origin-gradient preview-cloud-origin-gradient-domain">
        {cloud.suffix}
      </span>
    </span>
  )
}

function PreviewProxyBadge({ proxy }: { proxy: PreviewProxyInfo }) {
  const logicalOrigin = previewAddressOrigin(proxy.logicalUrl)
  const local = proxy.kind === "local"
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          aria-label={
            local
              ? "Preview uses Blame Local Container proxy"
              : "Preview uses Blame proxy"
          }
          className="inline-flex shrink-0 cursor-help items-center gap-1 rounded-full border bg-muted/60 px-2 py-0.5 text-xs font-medium text-muted-foreground"
          tabIndex={0}
        >
          <NetworkIcon className="size-3" />
          <span className="preview-proxy-label">Proxy</span>
        </span>
      </TooltipTrigger>
      <TooltipContent
        className="max-w-80 flex-col items-start gap-1.5 text-pretty"
        sideOffset={6}
      >
        {local ? (
          <>
            <span>
              Blame loads {logicalOrigin} through its isolated Local Container
              proxy.
            </span>
            <span className="opacity-80">
              Only endpoints declared by the project Compose configuration are
              reachable from this preview.
            </span>
          </>
        ) : (
          <>
            <span>
              Blame loads {logicalOrigin} through its local browser-binding
              proxy. The address shown is the public cloud URL.
            </span>
            <span className="opacity-80">
              Outside Blame, some cross-service requests may not work.
            </span>
          </>
        )}
        {proxy.reasons.length > 0 && (
          <span className="opacity-70">{proxy.reasons.join(" ")}</span>
        )}
      </TooltipContent>
    </Tooltip>
  )
}

function BlockedLocationBadge() {
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded-full border bg-background px-2 py-0.5 text-xs text-muted-foreground"
      title="Le navigateur bloque l'URL interne de cette preview."
    >
      <LockIcon className="size-3" />
      URL interne masquée
    </span>
  )
}

// The run controls' width, and where their Start button is from the
// toolbar's right and top (where the "not started" arrow points), kept
// current as they change.
function useRunnerActionsSize() {
  const [size, setSize] = React.useState<RunnerActionsSize>({ width: 0 })
  const ref = React.useCallback((element: HTMLDivElement | null) => {
    if (!element) return
    const measure = () => {
      const box = element.getBoundingClientRect()
      // Hidden with its tab: it comes back as large.
      if (!box.width) return
      const frame = element.parentElement?.getBoundingClientRect()
      const button = element
        .querySelector("[data-runner-start]")
        ?.getBoundingClientRect()
      const next: RunnerActionsSize = {
        start:
          button && frame
            ? {
                half: Math.round(button.height / 2),
                right: Math.round(
                  frame.right - (button.left + button.width / 2)
                ),
                top: Math.round(button.top + button.height / 2 - frame.top),
              }
            : undefined,
        width: Math.ceil(box.width),
      }
      setSize((current) =>
        JSON.stringify(current) === JSON.stringify(next) ? current : next
      )
    }
    // Both before it is painted, so what makes room for it does not jump. An
    // observer alone may only tell its first size a frame later.
    measure()
    const observer = new ResizeObserver(() => flushSync(measure))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, size] as const
}

type RunnerActionsSize = {
  start?: { half: number; right: number; top: number }
  width: number
}

// How a start goes on from each step, and after how long: the page that
// takes too long to load is shown anyway.
type PreviewLaunch = "loading" | "filling" | "revealing"

function nextPreviewLaunch(
  launch: PreviewLaunch | undefined,
  launching: boolean
): { after: number; launch: PreviewLaunch | undefined } | undefined {
  if (launch === "filling") return { after: 700, launch: "revealing" }
  if (launch === "revealing") return { after: 450, launch: undefined }
  if (launch === "loading" && !launching)
    return { after: 15_000, launch: "filling" }
  return undefined
}

// The neutral the clouds end on, which the native page covers itself in.
function previewRevealColor() {
  return (
    getComputedStyle(document.documentElement)
      .getPropertyValue("--preview-reveal")
      .trim() || undefined
  )
}

// The service the logs open on: the page's own unless another one runs
// while it does not.
function defaultLogService(
  items: RunLogItem[] | undefined,
  previewService?: string
) {
  const preferred = items?.find(({ id }) => id === previewService)
  if (preferred && preferred.status === items?.[0]?.status) return preferred.id
  return items?.[0]?.id ?? ""
}

function activePreviewTab(
  tab: PreviewView,
  hasPreview: boolean,
  hasSetupLog: boolean,
  hasVariables: boolean
): PreviewView {
  if (tab === "preview" && hasPreview) return tab
  if (tab === "setup-log" && hasSetupLog) return tab
  if (tab === "variables" && hasVariables) return tab
  if (hasPreview) return "preview"
  return "setup-log"
}

function previewSource(previewUrl: string) {
  if (/^https?:\/\//.test(previewUrl)) return previewUrl
  return `http://${previewUrl}`
}

function nativePreviewWarmupStories(userStories: UserStory[]) {
  return userStories
    .filter(nativePreviewWarmupStory)
    .sort(nativePreviewWarmupStorySort)
    .slice(0, nativePreviewRetainedSessionLimit)
}

function cloudPreviewWarmupStories(userStories: UserStory[]) {
  return userStories.filter(
    (story) =>
      isActivePreviewStatus(story.status) &&
      story.workspaceMode === "cloud-mirror" &&
      Boolean(story.worktree) &&
      typeof story.runConfigurationId === "string"
  )
}

function isActivePreviewStatus(status: UserStory["status"] | undefined) {
  return status === "in-progress" || status === "in-review"
}

function equalUserStoryPreviewWarmupProps(
  previous: { userStories: UserStory[] },
  next: { userStories: UserStory[] }
) {
  const previousKeys = nativePreviewWarmupKeys(previous.userStories)
  const nextKeys = nativePreviewWarmupKeys(next.userStories)
  const previousCloudKeys = cloudPreviewWarmupKeys(previous.userStories)
  const nextCloudKeys = cloudPreviewWarmupKeys(next.userStories)
  const previousLocalKeys = localPreviewAutoStartKeys(previous.userStories)
  const nextLocalKeys = localPreviewAutoStartKeys(next.userStories)
  return (
    previousKeys.length === nextKeys.length &&
    previousKeys.every((key, index) => key === nextKeys[index]) &&
    previousCloudKeys.length === nextCloudKeys.length &&
    previousCloudKeys.every((key, index) => key === nextCloudKeys[index]) &&
    previousLocalKeys === nextLocalKeys
  )
}

function localPreviewAutoStartKeys(userStories: UserStory[]) {
  return localPreviewAutoStartStories(userStories)
    .map((story) => `${story.id}:${story.worktree}:${story.runConfigurationId}`)
    .join("|")
}

function cloudPreviewWarmupKeys(userStories: UserStory[]) {
  return cloudPreviewWarmupStories(userStories)
    .map(
      (story) =>
        `${story.id}:${story.worktree}:${story.runConfigurationId}:${story.status}`
    )
    .sort()
}

function nativePreviewWarmupKeys(userStories: UserStory[]) {
  return nativePreviewWarmupStories(userStories)
    .map((story) => {
      const source = previewSource(story.previewUrl ?? "")
      return nativePreviewKeyFor(storyPreviewDevtoolsScope(story.id), source)
    })
    .sort()
}

function nativePreviewWarmupStory(story: UserStory) {
  return Boolean(
    story.previewUrl &&
    story.workspaceMode === "local-container" &&
    (story.status === "in-review" || story.status === "in-progress")
  )
}

function nativePreviewWarmupStorySort(left: UserStory, right: UserStory) {
  return (
    nativePreviewWarmupStatusPriority(right) -
      nativePreviewWarmupStatusPriority(left) ||
    nativePreviewWarmupTime(right) - nativePreviewWarmupTime(left)
  )
}

function nativePreviewWarmupStatusPriority(story: UserStory) {
  if (story.status === "in-review") return 2
  if (story.status === "in-progress") return 1
  return 0
}

function nativePreviewWarmupTime(story: UserStory) {
  const time = new Date(story.updatedAt ?? story.createdAt).getTime()
  return Number.isFinite(time) ? time : 0
}

function nativePreviewKeyFor(key: string | undefined, source?: string) {
  return [key ?? "preview", source ?? ""].join(":")
}

function nativePreviewStorageKeyFor(key: string | undefined, source?: string) {
  return key ?? previewAddressOrigin(source ?? "preview")
}

function previewFrameLocation(frame: HTMLIFrameElement, source?: string) {
  try {
    const location = frame.contentWindow?.location.href
    if (!location || !source) return location
    return new URL(location).origin === new URL(source).origin
      ? location
      : undefined
  } catch {
    return undefined
  }
}

// A preview started or restarted while open, for example after a setup
// repair or when a suspended preview resumes, loads its URL before the
// server answers; reload once the start or recovery is done.
function useReloadAfterRecovery(
  status: string | undefined,
  setReloadKey: React.Dispatch<React.SetStateAction<number>>
) {
  const unsettledSinceReady = React.useRef(
    status === "error" || status === "pending"
  )
  React.useEffect(() => {
    if (status === "error" || status === "pending")
      unsettledSinceReady.current = true
    if (status !== "ready" || !unsettledSinceReady.current) return
    unsettledSinceReady.current = false
    setReloadKey((current) => current + 1)
  }, [setReloadKey, status])
}
