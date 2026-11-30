import type { RuntimeProfileId } from "@blame/preview-runtime"
import type {
  PreviewManifest,
  ProjectPreviewRuntimeState,
} from "@blame/agent-runtime"
import type { PreviewSessionView } from "@blame/preview-runtime"
import * as React from "react"
import { toast } from "sonner"

import type { ProjectRunnerPendingOperation } from "@/components/backlog/board/project-runner-types"
import {
  CloudPreviewUnavailable,
  errorAfterLookup,
  nextReach,
  sessionToControl,
  unknownReach,
  type CloudPreviewError,
  type CloudPreviewLookup,
} from "@/components/backlog/drawer/cloud-preview-lookup"
import {
  acquireCloudPreviewControl,
  activeCloudPreviewControl,
  beginCloudPreviewControl,
  cachedCloudPreviewPendingOperation,
  cachedCloudPreviewSession,
  clearCloudPreviewSession,
  cloudPreviewSessionStorageId,
  publishCloudPreviewPendingOperation,
  publishCloudPreviewSession,
  subscribeCloudPreviewPendingOperation,
  subscribeCloudPreviewSession,
} from "@/components/backlog/drawer/cloud-preview-session-store"
import { wakeCloudPreview } from "@/components/backlog/drawer/cloud-preview-wake"
import { managedPreviewStopCommand } from "@/components/backlog/drawer/managed-preview-control"
import {
  idleManagedPreviewRuntime,
  managedPreviewRuntimeState,
} from "@/components/backlog/drawer/managed-preview-runtime-state"
import { primaryPreviewRoute } from "@/components/backlog/drawer/managed-preview-url"
import {
  clearPreviewStopped,
  forgetPendingCreation,
  isPreviewAutoStartDisabled,
  markPreviewBeingDeleted,
  markPreviewStopped,
  pendingCreationOperation,
  previewBeingDeleted,
} from "@/components/backlog/drawer/preview-story-flags"
import { previewStartSetup } from "@/components/backlog/drawer/preview-start-setup"
import {
  lastStoryManifest,
  readStoryManifest,
} from "@/components/backlog/drawer/story-preview-manifest"
import { previewFailureReport } from "@/components/backlog/lifecycle/preview-failure"
import {
  previewErrorPlace,
  previewRuns,
} from "@/components/backlog/lifecycle/preview-state"
import type { PreviewSetup } from "@/components/backlog/lifecycle/preview-setup"
import { useCloudAuth } from "@/context/cloud-auth"
import { usePlatform } from "@/context/platform"
import { requestHostedService } from "@/lib/hosted-services"
import { readableError } from "@/lib/readable-error"
import {
  recordRuntimeSessionState,
  type useRuntimePreference,
} from "@/lib/runtime-preference"
import type { PreviewRunnerAction } from "./use-user-story-preview-runner"

type Platform = ReturnType<typeof usePlatform>
type CloudClient = NonNullable<Platform["previewRuntime"]>

const sessionPollMs = 2_000
// No session yet, or one that could not be read: looked for less often.
const sessionSearchMs = 5_000
// An API that takes longer than this to answer cannot be reached.
const silentApiMs = 10_000

/**
 * A story's managed preview: its session, as the API has it, and what is
 * asked of it. Its setup is the story's own when it can be read, else the
 * project's: a start needs neither its files nor its sandbox awake.
 */
export function useCloudPreviewRuntime(input: {
  /** The project's manifest, for a story whose own cannot be read. */
  accountManifest?: PreviewManifest | null
  autoStart: boolean
  enabled: boolean
  localRuntime?: ProjectPreviewRuntimeState
  platform: Platform
  preference: ReturnType<typeof useRuntimePreference>
  premium: boolean
  /** The story runs in its own sandbox: no copy of it here to make one from. */
  sandboxed: boolean
  setup: PreviewSetup
  userStoryId?: string
  worktree?: string | null
}) {
  const auth = useCloudAuth()
  const [session, setSession] = React.useState<PreviewSessionView>()
  const [reached, setReached] = React.useState(unknownReach)
  const reach = reached.state
  const [error, setError] = React.useState<CloudPreviewError>()
  const [pendingOperation, setPendingOperation] =
    React.useState<ProjectRunnerPendingOperation>()
  const stoppingSessionIdRef = React.useRef<string | undefined>(undefined)
  const client = input.platform.previewRuntime
  const profile: RuntimeProfileId = input.preference.profile
  const managed = profile !== "local-container"
  const storageId = input.userStoryId
    ? cloudPreviewSessionStorageId(input.userStoryId, profile)
    : undefined
  const sessionId = session?.id
  const updateSession = React.useCallback(
    (value: PreviewSessionView) => {
      const current = storageId
        ? publishCloudPreviewSession(localStorage, storageId, value)
        : value
      setSession(current)
      return current
    },
    [storageId]
  )
  const updatePendingOperation = React.useCallback(
    (operation: ProjectRunnerPendingOperation | undefined) => {
      setPendingOperation(operation)
      if (storageId) {
        publishCloudPreviewPendingOperation(storageId, operation)
      }
    },
    [storageId]
  )
  const userStoryId = input.userStoryId
  const findRef = React.useRef<{
    key: string
    lookup: Promise<CloudPreviewLookup>
  }>(undefined)
  const find = React.useCallback((): Promise<CloudPreviewLookup> => {
    if (!client || !storageId || !userStoryId)
      return Promise.resolve({ status: "none" })
    // One at a time: an API that hangs is not asked again on top of it.
    if (findRef.current?.key === storageId) return findRef.current.lookup
    const silent = window.setTimeout(() => {
      setReached((current) => nextReach(current, "silent"))
      // It may never answer, even once the API does: another one may.
      findRef.current = undefined
    }, silentApiMs)
    const lookup = client
      .findForUserStory({ userStoryId, profile: "vercel-compose" })
      .then(
        ({ session }): CloudPreviewLookup =>
          session ? { status: "found", session } : { status: "none" },
        (cause: unknown): CloudPreviewLookup => ({ status: "failed", cause })
      )
      .then((answer) => {
        setReached((current) => nextReach(current, answer.status))
        setError((current) => errorAfterLookup(current, answer.status))
        if (answer.status === "none" && !activeCloudPreviewControl(userStoryId))
          clearCloudPreviewSession(localStorage, storageId)
        return answer
      })
      .finally(() => {
        window.clearTimeout(silent)
        if (findRef.current?.lookup === lookup) findRef.current = undefined
      })
    findRef.current = { key: storageId, lookup }
    return lookup
  }, [client, storageId, userStoryId])

  React.useEffect(() => {
    let cancelled = false
    if (!input.enabled || !managed || !client || !storageId) {
      queueMicrotask(() => {
        if (!cancelled) setSession(undefined)
      })
      return () => {
        cancelled = true
      }
    }
    queueMicrotask(() => {
      if (cancelled) return
      const latest = cachedCloudPreviewSession(storageId)
      setSession(latest)
    })
    const accept = (value: PreviewSessionView | undefined) => {
      if (cancelled) return
      setSession(value)
    }
    const unsubscribe = subscribeCloudPreviewSession(storageId, accept)
    void find().then((answer) => {
      if (answer.status === "found" && !cancelled) updateSession(answer.session)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [client, find, input.enabled, managed, storageId, updateSession])

  React.useEffect(() => {
    let cancelled = false
    if (!input.enabled || !managed || !client || !storageId) {
      queueMicrotask(() => {
        if (!cancelled) setPendingOperation(undefined)
      })
      return () => {
        cancelled = true
      }
    }
    const accept = (operation: ProjectRunnerPendingOperation | undefined) => {
      if (!cancelled) setPendingOperation(operation)
    }
    const unsubscribe = subscribeCloudPreviewPendingOperation(storageId, accept)
    queueMicrotask(() => {
      if (!cancelled) {
        setPendingOperation(cachedCloudPreviewPendingOperation(storageId))
      }
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [client, input.enabled, managed, storageId])

  React.useEffect(() => {
    if (!sessionId || !client || !input.enabled) return
    return client.onEvent({ sessionId }, () => {
      void client
        .get({ sessionId })
        .then((value) => {
          if (stoppingSessionIdRef.current !== sessionId) {
            updateSession(value)
          }
        })
        .catch(() => undefined)
    })
  }, [client, input.enabled, sessionId, updateSession])

  // Kept current while it shows. In the background, a story with no session
  // has nothing to follow until its sandbox is made, once the API said so.
  const follows = Boolean(sessionId) || !input.autoStart || reached.failures > 0
  React.useEffect(() => {
    if (!managed || !client || !input.enabled || !storageId || !follows) return
    const interval = window.setInterval(
      () => {
        // The session's events still come; the window reads again once shown.
        if (document.visibilityState === "hidden") return
        void find().then((answer) => {
          if (
            answer.status === "found" &&
            stoppingSessionIdRef.current !== answer.session.id
          )
            updateSession(answer.session)
        })
      },
      sessionId && reach !== "lost" ? sessionPollMs : sessionSearchMs
    )
    return () => window.clearInterval(interval)
  }, [
    client,
    find,
    follows,
    input.enabled,
    managed,
    reach,
    sessionId,
    storageId,
    updateSession,
  ])

  const control = React.useCallback(
    async (action: PreviewRunnerAction, configurationId?: string) => {
      if (action !== "stop" && !input.premium) {
        requestHostedService(auth, "cloud-preview")
        return undefined
      }
      if (
        !client ||
        !input.worktree ||
        !input.userStoryId ||
        !configurationId ||
        !managed ||
        !input.preference.confirmedCloudUploadAt ||
        pendingOperation
      )
        return undefined
      if (previewBeingDeleted(input.userStoryId)) return undefined
      const configuration = input.setup.configurations.find(
        ({ id }) => id === configurationId
      )
      if (!configuration) return undefined
      const controlLease = beginCloudPreviewControl(input.userStoryId)
      if (!controlLease.acquired) {
        await controlLease.completed
        return undefined
      }
      updatePendingOperation({ action, configurationId })
      setError(undefined)
      let active = session
      let servicesRequested = false
      const worktree = input.worktree
      // In the background, or asked by a person of a sandbox that is awake:
      // its link may then be opened for its files.
      const startSetup = (background: boolean) =>
        previewStartSetup(
          storySetupFiles(input.platform.workspace, worktree, background),
          { accountManifest: input.accountManifest, configuration }
        )
      try {
        let importedCurrentWorkspace = false
        const cancelAutoStartIfRequested = async () => {
          if (
            !input.autoStart ||
            !isPreviewAutoStartDisabled(input.userStoryId!)
          ) {
            return false
          }
          active = await client.command({
            sessionId: active!.id,
            command: managedPreviewStopCommand("stop"),
            operationId: crypto.randomUUID(),
          })
          active = updateSession(active)
          return true
        }
        // Its sandbox may be known to the API only.
        active ??= sessionToControl(
          await find(),
          input.sandboxed && action !== "stop"
        )
        if (!active && action === "stop") return undefined
        if (!active) {
          const { manifest: previewManifest } = await startSetup(true)
          const operationId = await pendingCreationOperation(
            input.userStoryId,
            profile,
            JSON.stringify(previewManifest)
          )
          active = await client.create({
            userStoryId: input.userStoryId,
            profile,
            previewManifest,
            cloudUploadConsentAt: input.preference.confirmedCloudUploadAt,
            operationId,
            localPath: input.worktree,
          })
          active = updateSession(active)
          forgetPendingCreation(input.userStoryId)
        }
        if ((action === "start" || action === "restart") && !input.autoStart) {
          clearPreviewStopped(input.userStoryId)
        }
        if (
          (action === "start" || action === "restart") &&
          (await cancelAutoStartIfRequested())
        ) {
          return managedPreviewRuntimeState(active!, input.localRuntime)
        }
        if (action === "start" || action === "restart") {
          if (
            active.pendingDeltaArtifactId &&
            ["pending_local_sync", "conflict"].includes(active.state.sync)
          ) {
            active = (
              await client.syncOut({
                sessionId: active.id,
                localPath: input.worktree,
              })
            ).session
            active = updateSession(active)
          }
          active = await wakeCloudPreview(client, active, updateSession)
        }
        if (action === "stop") {
          const optimistic = stoppedCloudPreviewSession(active)
          stoppingSessionIdRef.current = active.id
          updateSession(optimistic)
          try {
            active = await settleCloudPreviewStop(
              client,
              active.id,
              input.userStoryId,
              optimistic,
              updateSession
            )
          } finally {
            if (stoppingSessionIdRef.current === active?.id) {
              stoppingSessionIdRef.current = undefined
            }
          }
          return managedPreviewRuntimeState(active, input.localRuntime)
        }
        // A Cloud Sandbox story's workspace is its agent's: no local copy.
        const agentWorkspace = active.state.sync === "agent"
        if (!active.sourceRevision && !agentWorkspace) {
          active = (
            await client.syncIn({
              sessionId: active.id,
              localPath: input.worktree,
            })
          ).session
          importedCurrentWorkspace = true
        }
        if (action === "restart") {
          active = await client.command({
            sessionId: active.id,
            command: managedPreviewStopCommand(action),
            operationId: crypto.randomUUID(),
          })
        }
        if (action === "start" || action === "restart") {
          if (await cancelAutoStartIfRequested()) {
            return managedPreviewRuntimeState(active!, input.localRuntime)
          }
          if (
            !importedCurrentWorkspace &&
            !agentWorkspace &&
            ["idle", "stopped", "failed"].includes(active.state.engine)
          ) {
            active = (
              await client.syncIn({
                sessionId: active.id,
                localPath: input.worktree,
              })
            ).session
          }
          // Awake, its own files can be read: they come first.
          const own = await startSetup(input.autoStart)
          servicesRequested = true
          active = await client.command({
            sessionId: active.id,
            command: {
              type: "start-services",
              configurationId,
              serviceIds: own.configuration.services,
              primaryRoute: primaryPreviewRoute(
                own.manifest,
                own.configuration
              ),
            },
            operationId: crypto.randomUUID(),
          })
        }
        active = updateSession(active)
        return managedPreviewRuntimeState(active, input.localRuntime)
      } catch (error) {
        // A start that fails before its services run leaves nothing worth
        // keeping in the sandbox: suspend it now instead of after the idle
        // timeout. A failed setup or app keeps its sandbox for its logs.
        if (
          active &&
          (action === "start" || action === "restart") &&
          !servicesRequested &&
          active.desired.services !== "running"
        ) {
          void client
            .command({
              sessionId: active.id,
              command: managedPreviewStopCommand("stop"),
              operationId: crypto.randomUUID(),
            })
            .then(updateSession)
            .catch(() => undefined)
        }
        const report = previewFailureReport(
          { message: readableError(error) },
          { place: "cloud" }
        )
        const place = previewErrorPlace({
          action,
          background: input.autoStart,
          runs: previewRuns(active && managedPreviewRuntimeState(active)),
        })
        if (place === "tab")
          setError({
            code: report.code,
            message: report.detail,
            ...(error instanceof CloudPreviewUnavailable
              ? { until: error.until }
              : report.kind === "connection"
                ? { until: "answered" }
                : {}),
          })
        else
          toast.error(report.title, {
            description: report.explanation ?? report.detail,
            position: "bottom-right",
          })
        return undefined
      } finally {
        controlLease.release()
        updatePendingOperation(undefined)
      }
    },
    [
      auth,
      client,
      find,
      input.accountManifest,
      input.localRuntime,
      input.platform.workspace,
      input.autoStart,
      input.premium,
      input.preference.confirmedCloudUploadAt,
      input.sandboxed,
      input.setup.configurations,
      input.userStoryId,
      input.worktree,
      managed,
      pendingOperation,
      profile,
      session,
      updatePendingOperation,
      updateSession,
    ]
  )

  const runtime = session
    ? managedPreviewRuntimeState(session, input.localRuntime)
    : idleManagedPreviewRuntime(input.localRuntime)
  // It runs: what failed is over.
  if (error && previewRuns(runtime)) setError(undefined)
  return { control, error, pendingOperation, reach, runtime, session }
}

function storySetupFiles(
  workspace: Platform["workspace"],
  worktree: string,
  background: boolean
) {
  return {
    last: lastStoryManifest(worktree),
    manifest: () =>
      workspace
        ? readStoryManifest(workspace, { background, worktree })
        : Promise.reject(new Error("The story's files are out of reach.")),
    runtime: () =>
      workspace?.projectPreviewRuntimeState?.({
        background,
        workspaceMode: "cloud-mirror",
        worktree,
      }) ?? Promise.resolve(undefined),
  }
}

function stoppedCloudPreviewSession(session: PreviewSessionView) {
  const stateChangedAt = new Date().toISOString()
  return {
    ...session,
    desired: {
      ...session.desired,
      host: "suspended" as const,
      services: "stopped" as const,
      preview: "closed" as const,
      agent: "idle" as const,
    },
    state: {
      ...session.state,
      engine: "stopping" as const,
      preview: "closing" as const,
      agent: "idle" as const,
    },
    endpointMap: undefined,
    stateChangedAt,
  } satisfies PreviewSessionView
}

async function settleCloudPreviewStop(
  client: CloudClient,
  sessionId: string,
  userStoryId: string,
  optimistic: PreviewSessionView,
  updateSession: (session: PreviewSessionView) => PreviewSessionView
) {
  markPreviewStopped(userStoryId)
  try {
    const next = await client.command({
      sessionId,
      command: managedPreviewStopCommand("stop"),
      operationId: crypto.randomUUID(),
    })
    return updateSession(next)
  } catch (error) {
    toast.error("The preview couldn't be stopped", {
      description: readableError(error),
      position: "bottom-right",
    })
    try {
      return updateSession(await client.get({ sessionId }))
    } catch {
      // Keep the optimistic stopped state when the follow-up read is unavailable.
      return optimistic
    }
  }
}

export async function stopManagedCloudPreview(
  platform: Platform,
  userStoryId: string
) {
  markPreviewStopped(userStoryId)
  const controlLease = await acquireCloudPreviewControl(userStoryId)
  try {
    const client = platform.previewRuntime
    if (!client) return false
    const storageId = cloudPreviewSessionStorageId(
      userStoryId,
      "vercel-compose"
    )
    const cachedSessionId = localStorage.getItem(storageId)
    const sessionId = await client
      .findForUserStory({ userStoryId, profile: "vercel-compose" })
      .then(({ session }) => session?.id)
      .catch(() => cachedSessionId)
    if (!sessionId) return false
    const session = await client.command({
      sessionId,
      command: managedPreviewStopCommand("stop"),
      operationId: crypto.randomUUID(),
    })
    publishCloudPreviewSession(localStorage, storageId, session)
    recordRuntimeSessionState(userStoryId, "vercel-compose", true)
    return true
  } finally {
    controlLease.release()
  }
}

export async function beginUserStoryPreviewDeletion(userStoryId: string) {
  markPreviewBeingDeleted(userStoryId, true)
  markPreviewStopped(userStoryId)
  await activeCloudPreviewControl(userStoryId)
}

export function clearUserStoryPreviewState(userStoryId: string) {
  const storageId = cloudPreviewSessionStorageId(userStoryId, "vercel-compose")
  clearCloudPreviewSession(localStorage, storageId)
  clearPreviewStopped(userStoryId)
  forgetPendingCreation(userStoryId)
  recordRuntimeSessionState(userStoryId, "local-container", true)
  recordRuntimeSessionState(userStoryId, "vercel-compose", true)
  markPreviewBeingDeleted(userStoryId, false)
}

export function cancelUserStoryPreviewDeletion(userStoryId: string) {
  markPreviewBeingDeleted(userStoryId, false)
  clearPreviewStopped(userStoryId)
}
