/**
 * Which of the account's projects a folder's code belongs to, from what Git
 * says about it (the desktop's `workspace-git-identity.ts`):
 * - `root:` first commit of the main line: the same in every clone;
 * - `origin:` / `remote:` a remote's host and path: the same over SSH or
 *   HTTPS, but not after the repository moves;
 * - the fingerprint of earlier versions, kept as `legacy:` once a project
 *   learns it, so they find the project too;
 * - the project this computer opened the folder as before.
 *
 * Every signal adds to a score; the best project above the threshold wins,
 * the most recently used one on a tie. Two different first commits, or two
 * different `origin`s, with nothing else in common, mean different code: the
 * project is then never chosen, whatever else matches.
 */
export type ProjectIdentity = {
  fingerprint?: string | null
  keys?: readonly string[]
  /** The project this computer had for the folder. */
  knownProjectId?: string | null
  name?: string
}

export type IdentifiedProject = {
  id: string
  name: string
  repositoryFingerprint: string | null
  repositoryKeys: readonly string[]
  updatedAt?: { toMillis(): number } | null
}

const weights = { legacy: 100, origin: 50, root: 40, known: 30, remote: 20 }
const threshold = 30
/** The most keys a project keeps; learning stops past it. */
export const maximumRepositoryKeys = 64

export function matchingProject<Project extends IdentifiedProject>(
  candidates: readonly Project[],
  identity: ProjectIdentity
): Project | undefined {
  let best: { project: Project; score: number } | undefined
  for (const project of candidates) {
    const score = projectScore(project, identity)
    if (score < threshold) continue
    if (
      !best ||
      score > best.score ||
      (score === best.score && usedAt(project) > usedAt(best.project))
    ) {
      best = { project, score }
    }
  }
  if (best) return best.project
  return namedProject(candidates, identity)
}

/** The project's keys with the identity's added, at most the maximum. */
export function learnedKeys(project: IdentifiedProject, identity: ProjectIdentity) {
  const keys = new Set(project.repositoryKeys)
  const fingerprint = identity.fingerprint?.trim()
  const learned = [
    ...(identity.keys ?? []),
    ...(fingerprint && fingerprint !== project.repositoryFingerprint
      ? [`legacy:${fingerprint}`]
      : []),
  ]
  for (const key of learned) {
    if (keys.size >= maximumRepositoryKeys) break
    keys.add(key)
  }
  return [...keys].sort()
}

function projectScore(project: IdentifiedProject, identity: ProjectIdentity) {
  const theirs = new Set(project.repositoryKeys)
  const ours = identity.keys ?? []
  const shared = (kind: string) => ours.some((key) => key.startsWith(`${kind}:`) && theirs.has(key))
  const has = (keys: Iterable<string>, kind: string) =>
    [...keys].some((key) => key.startsWith(`${kind}:`))

  const fingerprint = identity.fingerprint?.trim()
  const legacy =
    !!fingerprint &&
    (project.repositoryFingerprint === fingerprint || theirs.has(`legacy:${fingerprint}`))
  const root = shared('root')
  const origin = shared('origin')
  if (!legacy && !root && !origin) {
    const otherRoots = has(ours, 'root') && has(theirs, 'root')
    const otherOrigins = has(ours, 'origin') && has(theirs, 'origin')
    if (otherRoots || otherOrigins) return 0
  }
  return (
    (legacy ? weights.legacy : 0) +
    (origin ? weights.origin : 0) +
    (root ? weights.root : 0) +
    (shared('remote') ? weights.remote : 0) +
    (identity.knownProjectId && identity.knownProjectId === project.id ? weights.known : 0)
  )
}

/**
 * Earlier versions' last resort, kept: a project made before fingerprints
 * existed, by its name, when the folder has some identity to give it.
 */
function namedProject<Project extends IdentifiedProject>(
  candidates: readonly Project[],
  identity: ProjectIdentity
) {
  if (!identity.name || !(identity.fingerprint || identity.keys?.length)) return undefined
  return candidates
    .filter(
      (project) =>
        project.name === identity.name &&
        !project.repositoryFingerprint &&
        project.repositoryKeys.length === 0
    )
    .sort((a, b) => usedAt(b) - usedAt(a))[0]
}

function usedAt(project: IdentifiedProject) {
  return project.updatedAt?.toMillis() ?? 0
}

/** The keys a `repository_keys` column holds: a JSON list, or nothing. */
export function parseRepositoryKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((key): key is string => typeof key === 'string')
  if (typeof value !== 'string' || !value) return []
  try {
    return parseRepositoryKeys(JSON.parse(value))
  } catch {
    return []
  }
}
