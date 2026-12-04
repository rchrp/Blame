import * as React from "react"

import { useCloudAuth } from "@/context/cloud-auth"
import { usePlatform } from "@/context/platform"
import type { SkillsClient, SkillsCloudMerge } from "@/context/platform-skills"

export type SkillsSyncStatus =
  | { phase: "idle"; at?: number }
  | { phase: "syncing"; at?: number }
  | { phase: "error"; message: string; at?: number }

let status: SkillsSyncStatus = { phase: "idle" }
const listeners = new Set<() => void>()
let running: Promise<void> | undefined
let again = false

function setStatus(next: SkillsSyncStatus) {
  status = next
  for (const listener of listeners) listener()
}

/** How the last sync with the account went, for Settings → Skills. */
export function useSkillsSyncStatus() {
  return React.useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => status
  )
}

type Account = {
  updateSkillConfiguration: ReturnType<
    typeof useCloudAuth
  >["updateSkillConfiguration"]
  userId: string
}

/**
 * Brings the account's skills to this computer and this computer's to the
 * account. A sync asked for while one runs runs once more after it, so the
 * last change is never left out.
 */
export function syncSkills(client: SkillsClient, account: Account) {
  if (running) {
    again = true
    return running
  }
  const run = async () => {
    setStatus({ phase: "syncing", at: status.at })
    try {
      do {
        again = false
        let merge: SkillsCloudMerge | undefined
        await account.updateSkillConfiguration(async (current) => {
          merge = await client.mergeCloud(account.userId, current)
          return merge.next
        })
        if (merge) await client.confirmCloud(account.userId, merge)
      } while (again)
      setStatus({ phase: "idle", at: Date.now() })
    } catch (error) {
      setStatus({
        phase: "error",
        message:
          error instanceof Error && error.message
            ? error.message
            : "The skills could not be synced.",
        at: status.at,
      })
    } finally {
      running = undefined
    }
  }
  running = run()
  return running
}

/** The account sync, when there is an account and the desktop to write skills. */
export function useSkillsAccountSync() {
  const client = usePlatform().skills
  const auth = useCloudAuth()
  const userId =
    auth.status === "authenticated" && auth.mode === "account"
      ? auth.user?.id
      : undefined
  const update = auth.updateSkillConfiguration
  return React.useMemo(
    () =>
      client && userId
        ? () => syncSkills(client, { updateSkillConfiguration: update, userId })
        : undefined,
    [client, update, userId]
  )
}

const refreshAfter = 10 * 60 * 1000

/**
 * Keeps the skills in step with the account: once signed in, then whenever
 * the window comes back after a while.
 */
export function SkillsCloudSync() {
  const sync = useSkillsAccountSync()
  React.useEffect(() => {
    if (!sync) return
    void sync()
    const onFocus = () => {
      if (!status.at || Date.now() - status.at > refreshAfter) void sync()
    }
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [sync])
  return null
}
