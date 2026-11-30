import type { PreviewManifest } from "@blame/agent-runtime"

import {
  lastStoryManifest,
  readStoryManifest,
} from "@/components/backlog/drawer/story-preview-manifest"
import type { usePlatform } from "@/context/platform"

// Long enough for files on another machine; a start does not wait for a
// machine that may not answer.
const readTimeoutMs = 5_000

/**
 * What a managed preview starts from: the story's own manifest, as it can
 * be read now or was last read, else the project's. The start never waits
 * for files that may not be there.
 */
export async function previewStartManifest(
  workspace: ReturnType<typeof usePlatform>["workspace"],
  worktree: string,
  account: PreviewManifest | null | undefined,
  // Asked by a person, of a sandbox awake: its link may be opened for it.
  { background = true } = {}
): Promise<PreviewManifest> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const own = workspace
    ? await Promise.race([
        readStoryManifest(workspace, { background, worktree }).catch(
          () => undefined
        ),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), readTimeoutMs)
        }),
      ]).finally(() => clearTimeout(timer))
    : undefined
  const manifest = own ?? lastStoryManifest(worktree) ?? account
  if (!manifest)
    throw new Error("Set up the project's preview environment first.")
  return manifest
}
