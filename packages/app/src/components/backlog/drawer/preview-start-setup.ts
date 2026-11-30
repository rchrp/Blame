import type {
  PreviewManifest,
  ProjectPreviewRuntimeState,
  ProjectRunConfiguration,
} from "@blame/agent-runtime"

// Long enough for files on another machine; a start does not wait for a
// machine that may not answer.
const readTimeoutMs = 5_000

/** The story's own setup, read where its files are. */
export type StorySetupFiles = {
  manifest(): Promise<PreviewManifest>
  runtime(): Promise<
    Pick<ProjectPreviewRuntimeState, "configurations"> | undefined
  >
  /** Its manifest as it was last read. */
  last: PreviewManifest | undefined
}

/**
 * What a managed preview starts with: the story's own files, when they can
 * be read in time, since its agent may have repaired them; else its last
 * manifest known, or the project's. A start never waits for files that may
 * not be there.
 */
export async function previewStartSetup(
  files: StorySetupFiles,
  known: {
    accountManifest: PreviewManifest | null | undefined
    /** As it was picked: the project's, while the story's was out of reach. */
    configuration: ProjectRunConfiguration
  },
  timeoutMs = readTimeoutMs
): Promise<{
  configuration: ProjectRunConfiguration
  manifest: PreviewManifest
}> {
  const [own, runtime] = await Promise.all([
    inTime(files.manifest(), timeoutMs),
    inTime(files.runtime(), timeoutMs),
  ])
  const manifest = own ?? files.last ?? known.accountManifest
  if (!manifest)
    throw new Error("Set up the project's preview environment first.")
  return {
    configuration:
      runtime?.configurations.find(({ id }) => id === known.configuration.id) ??
      known.configuration,
    manifest,
  }
}

function inTime<T>(read: Promise<T>, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    read.catch(() => undefined),
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs)
    }),
  ]).finally(() => clearTimeout(timer))
}
