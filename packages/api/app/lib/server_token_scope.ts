/**
 * What a Blame server's token opens on the local API of the person's
 * computer: what its engine needs to run a story's turn (the stories, their
 * project's preparation and memories, the engine's own records, attachments,
 * epics and the web search). Never the provider keys, the account or its
 * settings: the server keeps its own keys.
 */
export const serverTokenAbility = 'blame-server'

const allowed: Array<[methods: readonly string[], path: RegExp]> = [
  [['GET', 'POST', 'PATCH'], /^\/api\/v1\/projects\/user-stories(\/[^/]+)?$/],
  [['GET'], /^\/api\/v1\/projects\/[^/]+\/initialization$/],
  [['GET', 'POST'], /^\/api\/v1\/projects\/[^/]+\/agent-memories$/],
  [['GET', 'POST', 'PUT'], /^\/api\/v1\/engine\//],
  [['GET'], /^\/api\/v1\/attachments\/[^/]+(\/[^/]+)?$/],
  [['GET', 'POST', 'PATCH'], /^\/api\/v1\/projects\/epics(\/.*)?$/],
  // The agent's web search, with an account.
  [['POST'], /^\/api\/v1\/web\/search$/],
  // A Cloud Sandbox story's server keeps its sandbox awake during a turn.
  [['POST'], /^\/api\/v1\/preview-sessions\/keep-awake$/],
  // and pushes its story with the GitHub App's token, for its story's
  // project only and at the level the person chose (ProjectGithubController).
  [['POST'], /^\/api\/v1\/projects\/[^/]+\/github\/agent-token$/],
  // and the API key of its story's model, which the account keeps
  // (ProviderCredentialsController: a cloud server's only, never a
  // subscription's sign-in).
  [['POST'], /^\/api\/v1\/providers\/credentials\/resolve$/],
  // and its own preview's state and logs, for its agent's preview tools
  // (PreviewSessionsController: its story's only).
  [['GET'], /^\/api\/v1\/preview-sessions(\?.*)?$/],
  [['GET'], /^\/api\/v1\/preview-sessions\/[^/]+\/logs(\?.*)?$/],
]

/** A Cloud Sandbox story's server: its token is `server:cloud-<story>`. */
export function cloudServerToken(token: { abilities: string[]; name?: string | null } | undefined) {
  return Boolean(
    token?.abilities.includes(serverTokenAbility) && token.name?.startsWith('server:cloud-')
  )
}

export function serverMayUse(method: string, path: string) {
  return allowed.some(
    ([methods, pattern]) => methods.includes(method.toUpperCase()) && pattern.test(path)
  )
}

/** Whether a server token may read this story's preview: its own story's only. */
export function serverMayReadStory(
  token: { abilities: string[]; name?: string | null } | undefined,
  storyId: string
) {
  if (!token?.abilities.includes(serverTokenAbility)) return true
  return token.name === `server:cloud-${storyId}`
}
