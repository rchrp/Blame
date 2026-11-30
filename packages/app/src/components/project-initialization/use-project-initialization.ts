import * as React from "react"

import type {
  CloudProjectInitialization,
  CloudProjectInitializationStatus,
} from "@/context/cloud-auth"
import { useCloudAuth } from "@/context/cloud-auth"
import { useProjects } from "@/context/projects"
import { createCloudApi } from "@/lib/cloud-api"
import { Readings, type Reading } from "@/lib/readings"
import { subscribeProjectInitializationUpdated } from "@/components/project-initialization/project-initialization-events"
import {
  initializationRunningHere,
  projectInitializationAvailability,
  subscribeInitializationRunning,
} from "@/components/project-initialization/project-initialization-availability"

type Initialization = CloudProjectInitialization | null

// Each project's preview environment, as its account has it: read once for
// everything that shows it, kept, and read again until it answers.
const initializations = new Readings<Initialization>()

/** The active project's preview environment, once it is known. */
export function useProjectInitialization() {
  const { projectId, reading } = useInitializationReading()
  const availability = useInitializationAvailability(projectId, reading)
  if (reading.status !== "read" || !projectId) return undefined
  return {
    availability,
    initialization: reading.value ?? undefined,
    projectId,
    status: (reading.value?.status ??
      "pending") as CloudProjectInitializationStatus,
  }
}

/** The same, with what tells a wait from a failure. */
export function useProjectInitializationReading() {
  const { projectId, reading } = useInitializationReading()
  const availability = useInitializationAvailability(projectId, reading)
  return { availability, reading }
}

function useInitializationReading(): {
  projectId?: string
  reading: Reading<Initialization>
} {
  const auth = useCloudAuth()
  const projectId = useProjects().activeProject?.id
  const connection = auth.apiConnection
  const signedIn = auth.status === "authenticated"
  const key =
    projectId && signedIn ? `${connection.url}\n${projectId}` : undefined
  const reading = React.useSyncExternalStore(
    initializations.subscribe,
    () => initializations.get(key),
    () => initializations.get(undefined)
  )

  React.useEffect(() => {
    if (!projectId || !key) return
    const cloud = createCloudApi(connection)
    const stop = initializations.watch(key, async () => {
      const { initialization } = await cloud.projectInitialization(projectId)
      return initialization ?? null
    })
    const refresh = () => initializations.refresh(key)
    const unsubscribe = subscribeProjectInitializationUpdated(
      projectId,
      refresh
    )
    const unsubscribeRunning = subscribeInitializationRunning(refresh)
    return () => {
      stop()
      unsubscribe()
      unsubscribeRunning()
    }
  }, [connection, key, projectId])

  return { ...(key ? { projectId } : {}), reading }
}

function useInitializationAvailability(
  projectId: string | undefined,
  reading: Reading<Initialization>
) {
  const runningHere = React.useSyncExternalStore(
    subscribeInitializationRunning,
    () => Boolean(projectId && initializationRunningHere(projectId))
  )
  return projectInitializationAvailability(
    reading.status === "read" ? reading.value : undefined,
    { runningHere }
  )
}
