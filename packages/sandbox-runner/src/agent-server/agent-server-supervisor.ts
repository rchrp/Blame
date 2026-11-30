import { spawn } from "node:child_process";
import { createPublicKey } from "node:crypto";
import { chown, mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  agentServerSandbox,
  agentStoryPath,
  parseAgentServerSandboxStart,
  type AgentServerSandboxStart,
  type AgentServerSandboxStatus,
} from "@blame/preview-runtime";
import {
  GatewaySupervisor,
  waitForListener,
  type GatewayInstance,
} from "../gateway/gateway-supervisor.js";
import type { GatewayRoute } from "../gateway/http-forwarder.js";
import { runnerError } from "../protocol/runner-errors.js";
import { isRunning } from "../running-process.js";
import { runtimePaths } from "../runtime-paths.js";
import type { RunnerRuntimeState } from "../runtime-state.js";

// The agent of a Cloud Sandbox story: the Blame server, run as a user of
// its own with the API's address and its token, its WebSocket behind a
// gateway of its own on the reserved port. A running server is kept as it
// is: a turn in progress is never cut by a second start.

export const agentServerGatewayInstance: GatewayInstance = {
  configPath: "/var/lib/blame/runtime/agent-server-gateway.json",
  logPath: "/var/log/blame/agent-server-gateway.log",
  pidPath: "/run/blame/agent-server-gateway.pid",
};

const logPath = "/var/log/blame/agent-server.log";

// The browser of the agent's DevTools: the headless Chromium the image pins
// (its ENV says the same). The server gets nothing else from the image's
// environment, so it is named here. Chrome runs without its own sandbox,
// which needs user namespaces a sandbox may not give: the story's sandbox is
// the boundary, and the browser opens only the story's preview.
export const agentServerBrowser = {
  BLAME_HEADLESS_CHROME: "/opt/blame/tools/chromium/chrome-headless-shell",
  BLAME_HEADLESS_CHROME_NO_SANDBOX: "1",
} as const;

type Identity = { uid: number; gid: number };

type AgentServerPaths = {
  config: string;
  home: string;
  pid: string;
  root: string;
};

const sandboxPaths: AgentServerPaths = {
  config: agentServerSandbox.configPath,
  home: agentServerSandbox.home,
  pid: "/run/blame/agent-server.pid",
  root: agentServerSandbox.root,
};

export type AgentServerSupervisorDependencies = {
  gateway?: Pick<GatewaySupervisor, "start" | "stop">;
  // The server's user, created once.
  identity: () => Promise<Identity>;
  spawnServer?: (identity: Identity) => Promise<number>;
  alive?: (pid: number) => boolean | Promise<boolean>;
  waitForServer?: () => Promise<void>;
  paths?: AgentServerPaths;
  // The story's path to the workspace, mounted again at each start (a
  // sandbox woken from its snapshot has none).
  mountStory?: (storyId: string, identity: Identity) => Promise<void>;
};

export type AgentServerStartResult = AgentServerSandboxStatus & {
  generation: number;
  sandboxPort: number;
  sessionId: string;
  started: boolean;
};

export class AgentServerSupervisor {
  private readonly gateway: Pick<GatewaySupervisor, "start" | "stop">;
  private readonly identity: () => Promise<Identity>;
  private readonly spawnServer: (identity: Identity) => Promise<number>;
  private readonly alive: (pid: number) => boolean | Promise<boolean>;
  private readonly waitForServer: () => Promise<void>;
  private readonly paths: AgentServerPaths;
  private readonly mountStory: (
    storyId: string,
    identity: Identity,
  ) => Promise<void>;

  constructor(dependencies: AgentServerSupervisorDependencies) {
    this.paths = dependencies.paths ?? sandboxPaths;
    this.mountStory = dependencies.mountStory ?? mountStoryWorkspace;
    this.gateway =
      dependencies.gateway ?? new GatewaySupervisor(agentServerGatewayInstance);
    this.identity = dependencies.identity;
    this.spawnServer = dependencies.spawnServer ?? spawnAgentServer;
    this.alive = dependencies.alive ?? agentServerRuns;
    this.waitForServer =
      dependencies.waitForServer ??
      (() => waitForListener(agentServerSandbox.websocketPort));
  }

  /** `state` is the sandbox's, with the request's session (agentServerState). */
  async start(
    state: Pick<RunnerRuntimeState, "generation" | "sessionId">,
    request: unknown,
  ): Promise<AgentServerStartResult> {
    const parsed = parseAgentServerSandboxStart(request);
    if (!parsed.ok) throw runnerError("INVALID_AGENT_SERVER", parsed.message);
    const { routeId, capabilityPublicKey } = (request ?? {}) as {
      routeId?: unknown;
      capabilityPublicKey?: unknown;
    };
    if (typeof routeId !== "string" || !/^[a-f0-9]{40}$/.test(routeId))
      throw runnerError(
        "INVALID_AGENT_SERVER",
        "The agent server's route is invalid.",
      );
    // Refused before the server starts: it would run behind no gateway.
    if (!isPublicKey(capabilityPublicKey))
      throw runnerError(
        "GATEWAY_KEY_MISSING",
        "The agent server's gateway verification key is missing.",
      );
    const identity = await this.identity();
    await this.mountStory(parsed.value.storyId, identity);
    // A running server keeps its token and its turn; one that stopped
    // starts with the API given.
    let started = false;
    if (!(await this.runningPid())) {
      if (!parsed.value.api)
        throw runnerError(
          "INVALID_AGENT_SERVER",
          "The agent's server is not running: give it its API to start.",
        );
      await this.stopServer();
      await writeConfig(this.paths, cloudConfig(parsed.value), identity);
      const pid = await this.spawnServer(identity);
      await writeFile(this.paths.pid, String(pid), {
        mode: 0o600,
        flush: true,
      });
      started = true;
    }
    try {
      // Its gateway starts while it loads. Both are over before either is
      // stopped: none starts after that.
      const starts = await Promise.allSettled([
        this.waitForServer(),
        this.gateway.start({
          publicKeyPem: capabilityPublicKey,
          routes: [agentServerGatewayRoute(state, routeId)],
        }),
      ]);
      for (const start of starts)
        if (start.status === "rejected") throw start.reason;
    } catch (error) {
      await this.stop();
      throw runnerError(
        "AGENT_SERVER_START_FAILED",
        `The agent's server did not start: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return {
      ...(await this.status()),
      generation: state.generation,
      sandboxPort: agentServerSandbox.gatewayPort,
      sessionId: state.sessionId,
      started,
    };
  }

  async status(): Promise<AgentServerSandboxStatus> {
    const pid = await this.runningPid();
    const version = (await readText(join(this.paths.root, "version"))).trim();
    return {
      running: Boolean(pid),
      ...(pid ? { pid } : {}),
      ...(version ? { version } : {}),
    };
  }

  async stop() {
    await this.gateway.stop();
    await this.stopServer();
    return { stopped: true };
  }

  private async stopServer() {
    const pid = await this.runningPid();
    if (pid)
      try {
        // Its process group: the engine and the harness go with it.
        process.kill(-pid, "SIGTERM");
      } catch {}
    await rm(this.paths.pid, { force: true });
  }

  private async runningPid() {
    const pid = Number((await readText(this.paths.pid)).trim());
    return Number.isSafeInteger(pid) && pid > 0 && (await this.alive(pid))
      ? pid
      : undefined;
  }
}

/**
 * The sandbox's state with the session its agent's start names. A story's
 * agent starts before any preview of it: nothing gave the sandbox its
 * session yet (`prepare-engine` does, with the preview's plan).
 */
export function agentServerState<
  State extends Pick<RunnerRuntimeState, "generation" | "sessionId">,
>(state: State, request: { sessionId?: unknown; generation?: unknown }): State {
  const { sessionId, generation } = request;
  if (
    typeof sessionId !== "string" ||
    !sessionId ||
    !Number.isSafeInteger(generation) ||
    (generation as number) < state.generation ||
    (state.sessionId && state.sessionId !== sessionId)
  )
    throw runnerError(
      "INVALID_SESSION_CONTEXT",
      "Runner session context is invalid.",
    );
  return { ...state, sessionId, generation: generation as number };
}

function isPublicKey(value: unknown): value is string {
  if (typeof value !== "string" || !value.includes("BEGIN PUBLIC KEY"))
    return false;
  try {
    createPublicKey(value);
    return true;
  } catch {
    return false;
  }
}

export function agentServerGatewayRoute(
  state: Pick<RunnerRuntimeState, "generation" | "sessionId">,
  routeId: string,
): GatewayRoute {
  return {
    sessionId: state.sessionId ?? "",
    routeId,
    serviceId: agentServerSandbox.serviceId,
    endpointId: agentServerSandbox.endpointId,
    generation: state.generation,
    logicalPort: agentServerSandbox.websocketPort,
    sandboxPort: agentServerSandbox.gatewayPort,
    targetHost: "127.0.0.1",
    targetPort: agentServerSandbox.websocketPort,
  };
}

function cloudConfig(start: AgentServerSandboxStart) {
  return `${JSON.stringify({
    api: start.api!,
    runner: `cloud:${start.storyId}`,
    websocketPort: agentServerSandbox.websocketPort,
  })}\n`;
}

async function writeConfig(
  paths: AgentServerPaths,
  config: string,
  identity: Identity,
) {
  await mkdir(paths.home, { recursive: true, mode: 0o700 });
  await chown(paths.home, identity.uid, identity.gid);
  await writeFile(paths.config, config, { mode: 0o600, flush: true });
  await chown(paths.config, identity.uid, identity.gid);
}

async function spawnAgentServer(identity: Identity) {
  await mkdir("/run/blame", { recursive: true, mode: 0o750 });
  const log = await open(logPath, "a", 0o600);
  const home = agentServerSandbox.home;
  const child = spawn(
    join(agentServerSandbox.root, "bin", "blame-server"),
    ["serve"],
    {
      detached: true,
      uid: identity.uid,
      gid: identity.gid,
      cwd: home,
      env: {
        HOME: home,
        PATH: "/usr/local/bin:/usr/bin:/bin",
        LANG: "C.UTF-8",
        BLAME_SERVER_CLOUD_CONFIG: agentServerSandbox.configPath,
        BLAME_SERVER_DATA_DIR: join(home, "data"),
        BLAME_SERVER_STATE_DIR: join(home, "state"),
        ...agentServerBrowser,
      },
      stdio: ["ignore", log.fd, log.fd],
    },
  );
  child.unref();
  await log.close();
  if (!child.pid)
    throw runnerError(
      "AGENT_SERVER_START_FAILED",
      "The agent's server did not start.",
    );
  return child.pid;
}

async function mountStoryWorkspace(storyId: string, identity: Identity) {
  const path = agentStoryPath(storyId);
  await mkdir(path, { recursive: true, mode: 0o755 });
  await chown(agentServerSandbox.storiesRoot, identity.uid, identity.gid);
  const mounted = await commandSucceeds("mountpoint", ["-q", path]);
  if (!mounted) {
    if (
      !(await commandSucceeds("mount", [
        "--bind",
        runtimePaths.workspace,
        path,
      ]))
    )
      throw runnerError(
        "AGENT_SERVER_START_FAILED",
        "The story's workspace could not be mounted for its agent.",
      );
  }
}

function commandSucceeds(program: string, args: string[]) {
  return new Promise<boolean>((resolve) => {
    const child = spawn(program, args, { stdio: "ignore" });
    child.once("error", () => resolve(false));
    child.once("exit", (code) => resolve(code === 0));
  });
}

function agentServerRuns(pid: number) {
  return isRunning(pid, (args) =>
    args.some((each) => each.startsWith(`${agentServerSandbox.root}/`)),
  );
}

function readText(path: string) {
  return readFile(path, "utf8").catch(() => "");
}
