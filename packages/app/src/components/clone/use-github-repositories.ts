import * as React from "react"
import { toast } from "sonner"

import { useCloudAuth } from "@/context/cloud-auth"
import { usePlatform } from "@/context/platform"
import { createCloudApi } from "@/lib/cloud-api"
import { readableError } from "@/lib/readable-error"
import type {
  GithubInstallation,
  GithubRepositories,
} from "@/lib/github-cloud-api"

const pollMs = 2_000
const waitMs = 5 * 60_000

type Listing =
  | { status: "loading" }
  | { status: "ready"; data: GithubRepositories }
  | { status: "error"; error: string }

/**
 * The person's connected GitHub accounts and the repositories each one lets
 * Blame read. While they are on GitHub (connecting an account, or letting the
 * app see more repositories), the lists reload by themselves, and again when
 * they come back to the window.
 */
export function useGithubRepositories(enabled: boolean) {
  const auth = useCloudAuth()
  const platform = usePlatform()
  const api = React.useMemo(
    () => createCloudApi(auth.apiConnection),
    [auth.apiConnection]
  )
  const [installations, setInstallations] = React.useState<
    GithubInstallation[] | undefined
  >()
  const [installationsError, setInstallationsError] = React.useState<string>()
  const [selected, setSelected] = React.useState<string>()
  const [listings, setListings] = React.useState<Record<string, Listing>>({})
  const [waiting, setWaiting] = React.useState(false)
  const deadline = React.useRef(0)
  const known = React.useRef(new Set<string>())

  const loadInstallations = React.useCallback(async () => {
    try {
      const { installations: next } = await api.githubInstallations()
      setInstallationsError(undefined)
      setInstallations(next)
      setSelected((current) =>
        next.some(({ id }) => id === current) ? current : next[0]?.id
      )
      return next
    } catch (cause) {
      setInstallationsError(message(cause, "GitHub could not be reached."))
      return undefined
    }
  }, [api])

  const loadRepositories = React.useCallback(
    async (installationId: string, quiet = false) => {
      if (!quiet)
        setListings((current) => ({
          ...current,
          [installationId]: { status: "loading" },
        }))
      try {
        const data = await api.githubRepositories(installationId)
        setListings((current) => ({
          ...current,
          [installationId]: { status: "ready", data },
        }))
      } catch (cause) {
        setListings((current) => ({
          ...current,
          [installationId]: {
            status: "error",
            error: message(cause, "The repositories could not be loaded."),
          },
        }))
      }
    },
    [api]
  )

  // Opening the dialog loads the accounts afresh.
  React.useEffect(() => {
    if (!enabled) return
    const timer = window.setTimeout(() => void loadInstallations(), 0)
    return () => window.clearTimeout(timer)
  }, [enabled, loadInstallations])

  // The selected account's repositories load once, then on request.
  const listed = selected ? listings[selected] : undefined
  React.useEffect(() => {
    if (!enabled || !selected || listed) return
    const timer = window.setTimeout(() => void loadRepositories(selected), 0)
    return () => window.clearTimeout(timer)
  }, [enabled, listed, loadRepositories, selected])

  // While the person is on GitHub: look for a new account, and reload the
  // repositories when they return.
  React.useEffect(() => {
    if (!enabled || !waiting) return
    const poll = window.setInterval(() => {
      if (Date.now() >= deadline.current) {
        setWaiting(false)
        return
      }
      void loadInstallations().then((next) => {
        const added = next?.find(({ id }) => !known.current.has(id))
        if (!added) return
        setSelected(added.id)
        setWaiting(false)
        toast.success(`GitHub connected on ${added.accountLogin}.`)
      })
    }, pollMs)
    const refocus = () => {
      if (selected) void loadRepositories(selected, true)
    }
    window.addEventListener("focus", refocus)
    return () => {
      window.clearInterval(poll)
      window.removeEventListener("focus", refocus)
    }
  }, [enabled, loadInstallations, loadRepositories, selected, waiting])

  // Without an account, the app's authorization finds the ones made on GitHub
  // before; with some, GitHub's installation page adds an account or
  // repositories.
  const openGithub = React.useCallback(async () => {
    known.current = new Set((installations ?? []).map(({ id }) => id))
    try {
      const intent = await api.githubConnectIntent({
        install: (installations ?? []).length > 0,
      })
      deadline.current = Math.min(
        Date.parse(intent.expiresAt),
        Date.now() + waitMs
      )
      setWaiting(true)
      platform.openExternalLink?.(intent.url)
    } catch (cause) {
      toast.error(message(cause, "GitHub connection could not be started."))
    }
  }, [api, installations, platform])

  const reload = React.useCallback(() => {
    void loadInstallations().then(() => {
      if (selected) void loadRepositories(selected)
    })
  }, [loadInstallations, loadRepositories, selected])

  return {
    api,
    error: installationsError,
    installations,
    listing: listed,
    openGithub,
    reload,
    select: setSelected,
    selected,
    waiting,
  }
}

function message(cause: unknown, fallback: string) {
  return readableError(cause) || fallback
}
