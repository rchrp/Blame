import type { PreviewManifest } from "@blame/agent-runtime"
import * as React from "react"

import { usePlatform } from "@/context/platform"

// A story's own preview manifest, else the project's: what its tab shows
// (a page, a screen, a device), its services and what its start needs. The
// last one read stays known while its sandbox sleeps or its server is away.

const manifestPath = ".blame/initialization/preview-manifest.json"
const lastManifests = new Map<string, PreviewManifest>()

type Workspace = Pick<
  NonNullable<ReturnType<typeof usePlatform>["workspace"]>,
  "readFile"
>

/** Reads the story's own; throws when it has none that can be read. */
export async function readStoryManifest(
  workspace: Workspace,
  input: { background?: boolean; worktree: string }
) {
  const text = await workspace.readFile({
    ...(input.background ? { background: true } : {}),
    path: manifestPath,
    root: input.worktree,
  })
  const manifest = JSON.parse(text) as PreviewManifest | null
  // Written by an agent: one that names no service is not a manifest.
  if (!manifest || !Array.isArray(manifest.services))
    throw new Error("The story's preview manifest is not valid.")
  lastManifests.set(input.worktree, manifest)
  return manifest
}

export function lastStoryManifest(worktree: string) {
  return lastManifests.get(worktree)
}

export function useStoryManifest({
  account,
  background,
  provided,
  refreshKey,
  worktree,
}: {
  /** The project's, for a story whose own cannot be read. */
  account?: PreviewManifest | null
  /** A read that leaves the story's cloud sandbox asleep. */
  background: boolean
  /** Known already: nothing is read. */
  provided?: PreviewManifest
  /** Read again when it changes: a new story writes its manifest later. */
  refreshKey?: string
  worktree: string | undefined
}) {
  const workspace = usePlatform().workspace
  const [read, setRead] = React.useState<{
    manifest: PreviewManifest
    worktree: string
  }>()
  React.useEffect(() => {
    if (provided || !worktree || !workspace) return
    let cancelled = false
    void readStoryManifest(workspace, { background, worktree }).then(
      (manifest) => {
        if (!cancelled) setRead({ manifest, worktree })
      },
      () => undefined
    )
    return () => {
      cancelled = true
    }
  }, [background, provided, refreshKey, workspace, worktree])
  const own =
    read && read.worktree === worktree
      ? read.manifest
      : worktree
        ? lastStoryManifest(worktree)
        : undefined
  return provided ?? own ?? account ?? undefined
}
