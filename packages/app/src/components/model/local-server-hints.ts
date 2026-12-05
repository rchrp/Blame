import type {
  LocalServer,
  LocalServerKind,
} from "@blame/agent-runtime/engine-protocol"

// What the connect dialog says about a model server on this computer: its
// name, and whether the context it runs a model with leaves an agent room
// to work. Below about 64K tokens an agent compacts all the time.

export const agentContextFloor = 64_000

const names: Record<LocalServerKind, string> = {
  "llama.cpp": "llama.cpp",
  ollama: "Ollama",
  "lm-studio": "LM Studio",
}

const raise: Record<LocalServerKind, string> = {
  "llama.cpp": "restart llama-server with -c 65536",
  ollama: "start Ollama with OLLAMA_CONTEXT_LENGTH=65536",
  "lm-studio": "load it with a Context Length of 65536",
}

export function localServerName(kind: LocalServerKind) {
  return names[kind]
}

/** `localhost:8080`, as people know the address. */
export function localServerAddress(server: LocalServer) {
  const url = new URL(server.baseUrl)
  return `localhost:${url.port}`
}

/** One line under the server's name: its model and context, or a count. */
export function localServerSummary(server: LocalServer) {
  const [only, ...others] = server.models
  if (!only) return "No model loaded"
  if (others.length) return `${server.models.length} models`
  return only.contextWindow
    ? `${only.id} · ${tokens(only.contextWindow)} context`
    : only.id
}

/** A warning for each chosen model whose context is too small or unknown. */
export function contextHints(server: LocalServer, modelIds: string[]) {
  return server.models
    .filter((model) => modelIds.includes(model.id))
    .flatMap((model) => {
      const context = model.contextWindow
      if (context !== undefined) {
        if (context >= agentContextFloor) return []
        return [
          `${model.id} runs with ${tokens(context)} tokens of context, and an agent needs about 64K: ${raise[server.kind]}.`,
        ]
      }
      if (server.kind === "ollama")
        return [
          `Ollama does not say what context ${model.id} gets until it runs, and cuts longer prompts without an error: ${raise.ollama}.`,
        ]
      if (server.kind === "lm-studio")
        return [
          `${model.id} is not loaded, so its context is unknown: ${raise["lm-studio"]}.`,
        ]
      return []
    })
}

/** Whether a base URL points at this computer, where a key is rarely set. */
export function isLocalBaseUrl(baseUrl: string) {
  try {
    const host = new URL(baseUrl.trim()).hostname
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "[::1]" ||
      host.endsWith(".localhost")
    )
  } catch {
    return false
  }
}

function tokens(count: number) {
  return count >= 1000 ? `${Math.round(count / 1024)}K` : String(count)
}
