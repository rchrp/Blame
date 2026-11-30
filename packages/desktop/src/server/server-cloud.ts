// A Blame server in a story's cloud sandbox (Cloud Sandbox stories,
// ~/Documents/Blame-server/AGENT-CLOUD.md). The sandbox's runner starts it
// with no app: it reads what the API gave it from a file (the account's
// API and a token for the server alone), connects at once, and runs the
// stories placed in the cloud. Apps reach it by WebSocket on a port of the
// sandbox's loopback, which the runner's gateway puts behind a capability;
// they never tell it which API to use.

import { readFileSync } from "node:fs";
import type { Duplex } from "node:stream";
import { createWebSocketStream, WebSocketServer } from "ws";
import type { PrepareProjectPreviewInput } from "../main/project-setup.ts";

export type CloudConfig = {
  api: { url: string; token: string };
  /** `cloud:<story id>`: the one story its sandbox is for. */
  runner: string;
  /** The loopback port apps reach the server on, behind the gateway. */
  websocketPort: number;
};

/**
 * The path a cloud sandbox's story is worked on in: its workspace, mounted
 * there by the runner (preview-runtime's `agentStoryPath`).
 */
export function cloudStoryPath(runner: string) {
  return `/var/lib/blame-agent/stories/${runner.slice("cloud:".length)}`;
}

/** The file `BLAME_SERVER_CLOUD_CONFIG` names, if any; throws when invalid. */
export function readCloudConfig(
  env: NodeJS.ProcessEnv = process.env,
): CloudConfig | undefined {
  const path = env.BLAME_SERVER_CLOUD_CONFIG?.trim();
  if (!path) return undefined;
  return parseCloudConfig(JSON.parse(readFileSync(path, "utf8")));
}

export function parseCloudConfig(value: unknown): CloudConfig {
  const { api, runner, websocketPort } = (value ?? {}) as {
    api?: { url?: unknown; token?: unknown };
    runner?: unknown;
    websocketPort?: unknown;
  };
  const url = typeof api?.url === "string" ? api.url.trim() : "";
  const token = typeof api?.token === "string" ? api.token.trim() : "";
  let parsed: URL | undefined;
  try {
    parsed = new URL(url);
  } catch {
    parsed = undefined;
  }
  if (!parsed || (parsed.protocol !== "https:" && parsed.protocol !== "http:"))
    throw new Error("The cloud configuration names no API.");
  if (!token) throw new Error("The cloud configuration has no token.");
  if (typeof runner !== "string" || !/^cloud:[A-Za-z0-9_-]{1,64}$/.test(runner))
    throw new Error("The cloud configuration names no story.");
  const port = Number(websocketPort);
  if (!Number.isInteger(port) || port <= 0 || port > 65535)
    throw new Error("The cloud configuration's port is not valid.");
  return {
    api: { url: url.replace(/\/$/, ""), token },
    runner,
    websocketPort: port,
  };
}

/** Apps' connections on the loopback port, each a client of the gateway. */
export async function listenForApps(
  port: number,
  accept: (stream: Duplex) => void,
  host = "127.0.0.1",
) {
  const server = new WebSocketServer({
    host,
    port,
    // A file or a diff fits; a runaway message does not.
    maxPayload: 64 * 1024 * 1024,
  });
  server.on("connection", (socket) => {
    const stream = createWebSocketStream(socket);
    // A peer that went away mid-message: the gateway sees the stream end.
    stream.on("error", () => stream.destroy());
    accept(stream);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", reject);
  });
  return {
    port: (server.address() as { port: number }).port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of server.clients) client.terminate();
        server.close(() => resolve());
      }),
  };
}

/**
 * Keeps the story's sandbox awake while its agent works: every few minutes
 * a turn runs, the server tells the API with its token. The sandbox sleeps
 * once its turns end (the API's idle lease).
 */
export function keepSandboxAwake(
  config: CloudConfig,
  turnRunning: () => Promise<boolean>,
  options: {
    everyMs?: number;
    fetch?: typeof fetch;
    log?: (line: string) => void;
  } = {},
) {
  const storyId = config.runner.slice("cloud:".length);
  const tick = async () => {
    if (!(await turnRunning().catch(() => false))) return;
    const response = await (options.fetch ?? fetch)(
      `${config.api.url}/preview-sessions/keep-awake`,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.api.token}`,
        },
        body: JSON.stringify({ storyId }),
        signal: AbortSignal.timeout(15_000),
      },
    ).catch((error: unknown) => {
      options.log?.(`could not keep the sandbox awake: ${String(error)}`);
      return undefined;
    });
    if (response && !response.ok)
      options.log?.(
        `could not keep the sandbox awake: HTTP ${response.status}`,
      );
  };
  const timer = setInterval(() => void tick(), options.everyMs ?? 5 * 60_000);
  timer.unref();
  return { tick, stop: () => clearInterval(timer) };
}

/**
 * GitHub for a cloud sandbox's story, which pushes and opens its pull
 * request or merges itself: the GitHub App's token for its project's
 * repository, asked of the API with the server's own token (at the level
 * the person chose: the API refuses more), renewed before it expires and
 * given to Git and gh through the environment; the project's remote set to
 * the repository. The person's own GitHub token never comes here.
 */
export class CloudGithub {
  private readonly config: CloudConfig;
  private readonly fetchImplementation: typeof fetch;
  private readonly git: (cwd: string, args: string[]) => Promise<string>;
  private current?: { token: string; expiresAt: number; repository: string };
  private projectId?: string;

  constructor(
    config: CloudConfig,
    deps: {
      git(cwd: string, args: string[]): Promise<string>;
      fetch?: typeof fetch;
    },
  ) {
    this.config = config;
    this.git = deps.git;
    this.fetchImplementation = deps.fetch ?? fetch;
  }

  /** Before a Git flow that reaches GitHub: its token, its remote. */
  async prepare(workspace: string, env: NodeJS.ProcessEnv = process.env) {
    const { token, repository } = await this.token();
    const url = `https://github.com/${repository}.git`;
    const remote = await this.git(workspace, ["remote", "get-url", "origin"])
      .then((value) => value.trim())
      .catch(() => "");
    if (!remote) await this.git(workspace, ["remote", "add", "origin", url]);
    else if (remote !== url)
      await this.git(workspace, ["remote", "set-url", "origin", url]);
    env.GH_TOKEN = token;
    // Git asks this helper for github.com, which answers with GH_TOKEN.
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = "credential.https://github.com.helper";
    env.GIT_CONFIG_VALUE_0 =
      '!f() { test "$1" = get || exit 0; echo username=x-access-token; echo "password=$GH_TOKEN"; }; f';
    return { repository };
  }

  private async token() {
    if (this.current && this.current.expiresAt - Date.now() > 5 * 60_000)
      return this.current;
    const projectId = (this.projectId ??= await this.storyProject());
    const issued = await this.api<{
      token: string;
      expiresAt: string;
      repository: string;
    }>(`/projects/${encodeURIComponent(projectId)}/github/agent-token`, {
      level: "write",
    });
    this.current = {
      token: issued.token,
      expiresAt: Date.parse(issued.expiresAt),
      repository: issued.repository,
    };
    return this.current;
  }

  private async storyProject() {
    const storyId = this.config.runner.slice("cloud:".length);
    const story = await this.api<{ projectId: string }>(
      `/projects/user-stories/${encodeURIComponent(storyId)}`,
    );
    return story.projectId;
  }

  private async api<Result>(path: string, body?: unknown): Promise<Result> {
    const response = await this.fetchImplementation(
      `${this.config.api.url}${path}`,
      {
        method: body ? "POST" : "GET",
        headers: {
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
          Authorization: `Bearer ${this.config.api.token}`,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(20_000),
      },
    );
    const text = await response.text();
    const parsed = (text ? JSON.parse(text) : {}) as {
      data?: unknown;
      message?: string;
      errors?: Array<{ message?: string }>;
    };
    if (!response.ok)
      throw new Error(
        parsed.message ??
          parsed.errors?.[0]?.message ??
          `GitHub access was refused (${response.status}).`,
      );
    return (parsed.data ?? parsed) as Result;
  }
}

/**
 * The agent's view of its Cloud Sandbox's preview: the primary service
 * where the runner says it is, and its state and logs from the API.
 */
export function cloudAgentPreview(
  config: CloudConfig,
  options: {
    endpointsFile?: string;
    fetch?: typeof fetch;
    readFile?: (path: string) => Promise<string>;
    logWindowMs?: number;
  } = {},
) {
  const endpointsFile =
    options.endpointsFile ?? "/var/lib/blame-agent/preview-endpoints.json";
  const fetchImplementation = options.fetch ?? fetch;
  const headers = {
    Accept: "application/json",
    Authorization: `Bearer ${config.api.token}`,
  };
  const findForUserStory = async (storyId: string) => {
    const query = new URLSearchParams({
      userStoryId: storyId,
      profile: "vercel-compose",
    });
    const response = await fetchImplementation(
      `${config.api.url}/preview-sessions?${query.toString()}`,
      { headers, signal: AbortSignal.timeout(15_000) },
    );
    if (!response.ok) return {};
    const body = (await response.json()) as {
      data?: { session?: unknown };
      session?: unknown;
    };
    return { session: (body.data ?? body).session ?? undefined };
  };
  return {
    async url() {
      const text = await (
        options.readFile ??
        ((path) =>
          import("node:fs/promises").then(({ readFile }) =>
            readFile(path, "utf8"),
          ))
      )(endpointsFile).catch(() => "");
      if (!text) return undefined;
      const endpoints = JSON.parse(text) as {
        primaryRouteId?: string;
        routes?: Array<{
          routeId: string;
          targetHost: string;
          targetPort: number;
        }>;
      };
      const route =
        endpoints.routes?.find(
          ({ routeId }) => routeId === endpoints.primaryRouteId,
        ) ?? endpoints.routes?.[0];
      return route
        ? `http://${route.targetHost}:${route.targetPort}/`
        : undefined;
    },
    findForUserStory,
    // A few seconds of its log stream: what the agent reads now.
    async logs(storyId: string) {
      const { session } = await findForUserStory(storyId);
      const id = (session as { id?: string } | undefined)?.id;
      if (!id)
        return {
          available: false,
          reason: "PREVIEW_NOT_STARTED",
          message: "The cloud sandbox's preview has not started.",
          services: [],
        };
      const lines: string[] = [];
      try {
        const response = await fetchImplementation(
          `${config.api.url}/preview-sessions/${encodeURIComponent(id)}/logs`,
          {
            headers: { ...headers, Accept: "text/event-stream" },
            signal: AbortSignal.timeout(options.logWindowMs ?? 3_000),
          },
        );
        const reader = response.body?.getReader();
        const decoder = new TextDecoder();
        let buffered = "";
        while (reader) {
          const { done, value } = await reader.read();
          if (done) break;
          buffered += decoder.decode(value, { stream: true });
          const parts = buffered.split("\n");
          buffered = parts.pop() ?? "";
          for (const line of parts)
            if (line.startsWith("data:")) lines.push(line.slice(5).trim());
        }
      } catch {
        // The window closed: what came is what the agent reads.
      }
      const entries = lines.flatMap((line) => {
        try {
          return [JSON.parse(line) as unknown];
        } catch {
          return [];
        }
      });
      return { available: true, entries };
    },
  } satisfies import("./server-agent-preview.ts").CloudAgentPreview;
}

/** Reads the account's API with the server's own token. */
function cloudApiReader(
  config: CloudConfig,
  fetchImplementation: typeof fetch,
) {
  return async <Result>(path: string) => {
    const response = await fetchImplementation(`${config.api.url}${path}`, {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${config.api.token}`,
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    const body = (await response.json()) as { data?: unknown };
    return (body.data ?? body) as Result;
  };
}

/**
 * Writes the project's preview setup, as its account keeps it, in the
 * story's folder, where its preview, its windows and its agent read it: a
 * story gets it so on a computer too. Written once: what its agent repaired
 * since stays.
 */
export async function writeCloudPreviewSetup(
  config: CloudConfig,
  deps: {
    written(worktree: string): Promise<boolean>;
    write(input: PrepareProjectPreviewInput): Promise<unknown>;
    fetch?: typeof fetch;
  },
) {
  const worktree = cloudStoryPath(config.runner);
  if (await deps.written(worktree)) return false;
  const read = cloudApiReader(config, deps.fetch ?? fetch);
  const story = await read<{
    projectId: string;
    runConfigurationId?: string | null;
  }>(
    `/projects/user-stories/${encodeURIComponent(config.runner.slice("cloud:".length))}`,
  );
  const { initialization } = await read<{
    initialization: Partial<PrepareProjectPreviewInput> | null;
  }>(`/projects/${encodeURIComponent(story.projectId)}/initialization`);
  if (!initialization?.previewManifest) return false;
  await deps.write({
    worktree,
    previewManifest: initialization.previewManifest,
    runConfigurations: initialization.runConfigurations ?? [],
    runConfigurationId: story.runConfigurationId,
    hostDependenciesChecked: true,
    runtimeProfile: "vercel-compose",
    databaseMode: initialization.databaseMode,
  });
  return true;
}

/**
 * What a window tells a host, made by a cloud sandbox's server itself when
 * no app has (its story started while no app was open): its story's
 * project in its folder, the account's model, the cloud's run mode.
 */
export async function cloudStorySync(
  config: CloudConfig,
  fetchImplementation: typeof fetch = fetch,
) {
  const read = cloudApiReader(config, fetchImplementation);
  const storyId = config.runner.slice("cloud:".length);
  const [story, preferences] = await Promise.all([
    read<{ projectId: string }>(
      `/projects/user-stories/${encodeURIComponent(storyId)}`,
    ),
    read<{
      agentModel?: {
        providerId: string;
        modelId: string;
        credentialLabel?: string | null;
        reasoningEffort?: string | null;
      } | null;
    } | null>("/account/ai-preferences").catch(() => null),
  ]);
  const model = preferences?.agentModel;
  return {
    window: "cloud",
    projects: [{ id: story.projectId, path: cloudStoryPath(config.runner) }],
    preferences: {
      ...(model
        ? {
            agentModel: {
              providerId: model.providerId,
              modelId: model.modelId,
              ...(model.credentialLabel
                ? { credentialLabel: model.credentialLabel }
                : {}),
              ...(model.reasoningEffort
                ? { reasoning: model.reasoningEffort }
                : {}),
            },
          }
        : {}),
      runMode: "vercel-compose" as const,
      premium: true,
      runtimePhase: "ready",
    },
  };
}
