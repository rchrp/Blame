// The agent of a Cloud Sandbox story runs in the story's sandbox: the
// Blame server (packages/desktop/src/server) next to the preview. The
// runner starts it as a user of its own with what the API gives it (the
// API's address and a token for this server alone) and puts its WebSocket,
// on the sandbox's loopback, behind a gateway of its own on a port reserved
// when the sandbox is created: apps reach it with a capability, as they
// reach every preview route.

export const agentServerSandbox = {
  // Past the plan's gateway ports and the component preview's.
  gatewayPort: 43_901,
  // The server's own WebSocket, on the loopback only.
  websocketPort: 43_910,
  serviceId: "blame-server",
  endpointId: "server",
  // Installed by the runner's image.
  root: "/opt/blame-server",
  user: "blame-agent",
  // Its home, its data (the engine's sessions, its project copies) and
  // the configuration the runner writes for it: kept by snapshots.
  home: "/var/lib/blame-agent",
  configPath: "/var/lib/blame-agent/cloud.json",
  // The story's own path to the workspace (a bind mount of /workspace):
  // apps tell stories apart by their worktree's path.
  storiesRoot: "/var/lib/blame-agent/stories",
} as const;

/** The path a Cloud Sandbox story's agent works in: its workspace. */
export function agentStoryPath(storyId: string) {
  return `${agentServerSandbox.storiesRoot}/${storyId}`;
}

export type AgentServerSandboxStart = {
  // What a server started now uses; a running one is kept as it is.
  api?: { url: string; token: string };
  // The story whose sandbox this is: the only one its agent runs.
  storyId: string;
};

export type AgentServerSandboxStatus = {
  running: boolean;
  version?: string;
  pid?: number;
};

export function parseAgentServerSandboxStart(
  value: unknown,
):
  | { ok: true; value: AgentServerSandboxStart }
  | { ok: false; message: string } {
  const record =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const storyId = typeof record.storyId === "string" ? record.storyId : "";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(storyId))
    return { ok: false, message: "The agent server's story is invalid." };
  if (record.api === undefined) return { ok: true, value: { storyId } };
  const api =
    record.api && typeof record.api === "object"
      ? (record.api as Record<string, unknown>)
      : {};
  const url = typeof api.url === "string" ? api.url.trim() : "";
  const token = typeof api.token === "string" ? api.token.trim() : "";
  let parsed: URL | undefined;
  try {
    parsed = new URL(url);
  } catch {
    parsed = undefined;
  }
  if (
    !parsed ||
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    url.length > 2_048
  )
    return { ok: false, message: "The agent server's API is invalid." };
  if (!token || token.length > 4_096 || /[\s\0]/.test(token))
    return { ok: false, message: "The agent server's token is invalid." };
  return { ok: true, value: { api: { url, token }, storyId } };
}

// The sandbox's published ports with the agent server's, when the
// provider's limit (15) leaves room for it.
export function withAgentServerGatewayPort(ports: readonly number[]) {
  if (ports.includes(agentServerSandbox.gatewayPort)) return [...ports];
  if (ports.length >= 15) return [...ports];
  return [...ports, agentServerSandbox.gatewayPort];
}
