// The main process side of the engine host (docs/engine-in-the-app.md): it
// forks the utility process, starts it again when it dies, relays the
// windows' calls and routes its events back. It loads only the host's
// protocol module, so the main process stays light.

import {
  BrowserWindow,
  ipcMain,
  utilityProcess,
  type UtilityProcess,
  type WebContents,
} from "electron";
import {
  engineHostMethods,
  type EngineHostEvent,
  type EngineHostInput,
  type EngineHostResult,
  isEngineHostMessage,
  type EngineHostMessage,
  type EngineHostMethod,
} from "@blame/agent-runtime/engine-protocol";
import { vmWorkspaceRoots } from "./vm-engine.ts";
import type { BinaryLookup } from "./engine-binary.ts";
import type { EngineDesktopHandlers } from "./engine-desktop-services.ts";
import { EngineHostRouter } from "./engine-host-router.ts";
import {
  blameServerLink,
  blameServerRemote,
  listenToServerEngine,
  serveBlameServer,
  serverMayConnect,
} from "../blame-server-link.ts";
import { ServerCallError } from "../../server/server-protocol.ts";
import { remoteAppServices } from "./remote-app-services.ts";
import log from "electron-log";
import type { BlameServerClient } from "../../server/server-client.ts";
import {
  StoryServers,
  type StoryPlacement,
  type StoryServersDeps,
} from "./story-servers.ts";
import type { StoryServerView } from "./story-server.ts";
import { routeWorkspaceCalls } from "../workspace-client.ts";
import {
  callWorkspaceMethod,
  type WorkspaceMethod,
} from "../workspace-methods.ts";

export type EngineHostRegistration = {
  modulePath: string;
  /** When no engine binary was found, every call says why. */
  binary: BinaryLookup;
  /** The engine's workspace harness (`blame-harness`); missing, every call says why too. */
  harness: BinaryLookup;
  dataDir: string;
  clientVersion: string;
  isAppWindow(sender: WebContents): boolean;
  /** What the host and its agents' commands run with (PATH and Blame's folders). */
  environment: NodeJS.ProcessEnv;
  /** The services the agents' tools use (engine-desktop-services.ts). */
  desktop: EngineDesktopHandlers;
  /** A session's turn started or its turns all ended. */
  onActivity?(event: Extract<EngineHostEvent, { type: "activity" }>): void;
  /** The Blame servers a story can run on, when the whole app is not on one. */
  storyServers?: {
    /** The file listing them (`servers.json` in the app's data). */
    file: string;
    /** How Cloud Sandbox stories' sandboxes are woken. */
    cloud?: StoryServersDeps["cloud"];
  };
  /** Adds what only main knows to a window's call (the git flows'), then makes it. */
  prepareCall?(
    method: EngineHostMethod,
    input: unknown,
    call: (input: unknown) => Promise<unknown>,
  ): Promise<unknown>;
};

const readyTimeoutMs = 15_000;
const shutdownTimeoutMs = 10_000;
const maxRestartDelayMs = 30_000;

type Pending = { resolve(value: unknown): void; reject(error: Error): void };

class EngineHostProcess {
  private child: UtilityProcess | undefined;
  private ready: Promise<UtilityProcess> | undefined;
  private readonly pending = new Map<number, Pending>();
  private readonly desktopRequests = new Map<number, AbortController>();
  private nextId = 1;
  private failures = 0;
  private stopping = false;
  private readonly registration: EngineHostRegistration;
  readonly router = new EngineHostRouter();

  constructor(registration: EngineHostRegistration) {
    this.registration = registration;
  }

  async call(method: EngineHostMethod, input: unknown): Promise<unknown> {
    const child = await this.start();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      child.postMessage({
        kind: "request",
        id,
        method,
        input,
      } satisfies EngineHostMessage);
    });
  }

  /** Ends running turns as interrupted and stops the engine: agents stop with the app. */
  async shutdown() {
    this.stopping = true;
    const child = this.child;
    if (!child) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    const id = this.nextId++;
    child.postMessage({
      kind: "request",
      id,
      method: "shutdown",
      input: undefined,
    } satisfies EngineHostMessage);
    const timer = setTimeout(() => child.kill(), shutdownTimeoutMs);
    await exited;
    clearTimeout(timer);
  }

  private start(): Promise<UtilityProcess> {
    if (this.stopping) return Promise.reject(new Error("Blame is quitting."));
    this.ready ??= this.fork();
    return this.ready;
  }

  private fork(): Promise<UtilityProcess> {
    const { binary, harness, dataDir, clientVersion, modulePath } =
      this.registration;
    // Every call fails with the reason; nothing is started.
    if ("missing" in binary) return Promise.reject(new Error(binary.missing));
    if ("missing" in harness) return Promise.reject(new Error(harness.missing));
    const child = utilityProcess.fork(modulePath, [], {
      env: {
        ...this.registration.environment,
        BLAME_ENGINE_HOST_CONFIG: JSON.stringify({
          binary: binary.path,
          harness: harness.path,
          dataDir,
          clientVersion,
          ...engineHostVmConfig(),
        }),
      },
      serviceName: "Blame Engine Host",
      stdio: "inherit",
    });
    this.child = child;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("The engine host did not start."));
        child.kill();
      }, readyTimeoutMs);
      child.on("message", (message: unknown) => {
        if (!isEngineHostMessage(message)) return;
        if (message.kind === "ready") {
          clearTimeout(timer);
          this.failures = 0;
          resolve(child);
          return;
        }
        this.onMessage(child, message);
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`The engine host exited (${code}).`));
        this.onExit(child, code);
      });
    });
  }

  private onMessage(child: UtilityProcess, message: EngineHostMessage) {
    if (message.kind === "event") {
      if (message.event.type === "activity")
        this.registration.onActivity?.(message.event);
      return this.router.route(message.event);
    }
    if (message.kind === "response") {
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) pending?.reject(new Error(message.error.message));
      else pending?.resolve(message.result);
      return;
    }
    if (message.kind === "desktop-request")
      void this.serveDesktop(child, message);
    if (message.kind === "desktop-cancel")
      this.desktopRequests.get(message.id)?.abort();
  }

  private async serveDesktop(
    child: UtilityProcess,
    message: Extract<EngineHostMessage, { kind: "desktop-request" }>,
  ) {
    const controller = new AbortController();
    this.desktopRequests.set(message.id, controller);
    try {
      const service = this.registration.desktop[message.method] as
        ((input: unknown, signal: AbortSignal) => Promise<unknown>) | undefined;
      if (!service)
        throw new Error(`Unknown desktop service ${String(message.method)}`);
      const result = await service(message.input, controller.signal);
      child.postMessage({
        kind: "desktop-response",
        id: message.id,
        result,
      } satisfies EngineHostMessage);
    } catch (error) {
      child.postMessage({
        kind: "desktop-response",
        id: message.id,
        error: {
          message: error instanceof Error ? error.message : String(error),
        },
      } satisfies EngineHostMessage);
    } finally {
      this.desktopRequests.delete(message.id);
    }
  }

  private onExit(child: UtilityProcess, code: number) {
    if (this.child !== child) return;
    this.child = undefined;
    this.ready = undefined;
    for (const controller of this.desktopRequests.values()) controller.abort();
    this.desktopRequests.clear();
    for (const pending of this.pending.values())
      pending.reject(
        new Error(`The engine host stopped (${code}); try again.`),
      );
    this.pending.clear();
    // Its turns ended with it.
    this.router.hostStopped();
    if (this.stopping) return;
    // Started again at once if a window follows a session, after a pause
    // that grows with each crash in a row so a crash loop cannot spin.
    const replay = this.router.replay();
    if (!replay.length) return;
    const delay = Math.min(maxRestartDelayMs, 500 * 2 ** this.failures++);
    setTimeout(() => {
      for (const { method, input } of replay)
        void this.call(method, input).catch(() => undefined);
    }, delay).unref();
  }
}

/**
 * The engine host of the Blame server the app is connected to: the same
 * calls and events, over the server's connection. The server runs the
 * agents, so a quit leaves them running; when the connection comes back,
 * the windows' connection, story settings and follows are told again, as
 * to a restarted host (the server let the old follows go).
 */
class ServerEngineHost {
  readonly router = new EngineHostRouter();
  private readonly server: BlameServerClient;

  constructor(registration: EngineHostRegistration, server: BlameServerClient) {
    this.server = server;
    listenToServerEngine({
      event: (value) => {
        const event = value as EngineHostEvent;
        if (event.type === "activity") registration.onActivity?.(event);
        this.router.route(event);
      },
      reconnected: () => {
        for (const { method, input } of this.router.replay())
          void this.call(method, input).catch(() => undefined);
      },
    });
    for (const [method, service] of Object.entries(registration.desktop))
      serveBlameServer(`desktop.${method}`, (input, signal) => {
        // The project's files are on the server's computer, not here: what
        // works on them (a component preview, a Direct story's app) is not
        // served from this one.
        if (blameServerRemote() && !remoteAppServices.has(method))
          throw new ServerCallError({
            message: `${method} needs the server's own computer.`,
            code: "client_away",
          });
        return (
          service as (input: unknown, signal: AbortSignal) => Promise<unknown>
        )(input, signal);
      });
  }

  call(method: EngineHostMethod, input: unknown): Promise<unknown> {
    // A server on another computer is never told an account's token.
    if (method === "connect" && !serverMayConnect(input)) {
      log.warn(
        "A Blame server on another computer uses its own API: the app's account stays here.",
      );
      return Promise.resolve(null);
    }
    return this.server.request("engine.call", { method, input });
  }

  /** The agents run on the server: they go on when the app quits. */
  async shutdown() {}
}

let host: EngineHostProcess | ServerEngineHost | undefined;
let stories: StoryServers | undefined;

// Calls about one session: made on the machine that has it, once known.
const sessionMethods = new Set<string>([
  "follow",
  "status",
  "send",
  "interrupt",
  "withdraw",
  "promote",
  "compact",
  "rewind",
  "undoRewind",
  "resolveApproval",
  "configure",
  "deleteSession",
]);

export function registerEngineIpcHandlers(
  registration: EngineHostRegistration,
) {
  if (host) return;
  const server = blameServerLink();
  const engine = server
    ? new ServerEngineHost(registration, server)
    : new EngineHostProcess(registration);
  host = engine;
  // Stories placed on a Blame server the person added (never with the
  // whole app on one): each server's engine host next to this computer's.
  if (!server && registration.storyServers) {
    const servers = new StoryServers({
      file: registration.storyServers.file,
      clientVersion: registration.clientVersion,
      desktop: registration.desktop as Record<string, unknown>,
      windowsConnection: () => engine.router.windowsConnection(),
      localWorkspace: (method, input) =>
        callWorkspaceMethod(method as WorkspaceMethod, input as never),
      // Its git flows go through what main adds to them, as a window's do.
      localCall: (method, input) => {
        const call = (prepared: unknown) => engine.call(method, prepared);
        return registration.prepareCall
          ? registration.prepareCall(method, input, call)
          : call(input);
      },
      windowSyncs: () => engine.router.windowSyncs(),
      route: (event, router) =>
        event.type === "follow"
          ? router.route(event)
          : engine.router.broadcast(event),
      changed: (views) => tellStoryServers(views),
      log: (line) => log.info(`[story servers] ${line}`),
      cloud: registration.storyServers.cloud,
    }).start();
    stories = servers;
    engine.router.rewrite = (event) =>
      event.type === "story-queue" && servers.any
        ? { ...event, queue: servers.mergeQueue("local", event.queue) }
        : event;
    routeWorkspaceCalls((method, input) => {
      const target = servers.workspaceTarget(input);
      return target ? servers.workspaceCall(target, method, input) : undefined;
    });
  }
  ipcMain.handle("story-servers:list", (event) => {
    if (!registration.isAppWindow(event.sender))
      throw new Error("Untrusted story servers request");
    return stories?.list() ?? [];
  });
  ipcMain.handle("story-servers:add", (event, input: unknown) => {
    if (!registration.isAppWindow(event.sender))
      throw new Error("Untrusted story servers request");
    if (!stories) throw new Error("Blame servers are not available here.");
    const { host, name } = (input ?? {}) as { host?: unknown; name?: unknown };
    return stories.addServer({
      host: String(host ?? ""),
      ...(typeof name === "string" ? { name } : {}),
    });
  });
  ipcMain.handle("story-servers:remove", (event, host: unknown) => {
    if (!registration.isAppWindow(event.sender))
      throw new Error("Untrusted story servers request");
    return stories?.removeServer(String(host ?? "")) ?? [];
  });
  ipcMain.handle(
    "story-servers:place",
    (event, placements: unknown, projectId: unknown) => {
      if (!registration.isAppWindow(event.sender))
        throw new Error("Untrusted story servers request");
      stories?.place(
        Array.isArray(placements) ? (placements as StoryPlacement[]) : [],
        typeof projectId === "string" ? projectId : undefined,
      );
      return null;
    },
  );
  const known = new Set<number>();
  ipcMain.handle(
    "engine:call",
    async (event, method: unknown, input: unknown) => {
      if (!registration.isAppWindow(event.sender))
        throw new Error("Untrusted engine request");
      if (!engineHostMethods.includes(method as EngineHostMethod))
        throw new Error(`Unknown engine call ${String(method)}`);
      const viewer = event.sender;
      // A story, session or worktree of a server: its own engine host.
      if (stories?.any && sessionMethods.has(String(method)))
        await stories.placementsKnown(5_000);
      const target = stories?.engineTarget(method as EngineHostMethod, input);
      if (target === "split") {
        if (!engine.router.observe(viewer, "status", input as never))
          throw new Error("status cannot be called from a window");
        watchViewer(viewer);
        return stories!.splitStatus(
          viewer,
          input as { sessions: string[] },
          (part) => engine.call("status", part),
        );
      }
      if (target && target !== "all") {
        watchViewer(viewer);
        return stories!.callServer(
          target,
          viewer,
          method as EngineHostMethod,
          input,
        );
      }
      if (
        !engine.router.observe(
          viewer,
          method as EngineHostMethod,
          input as never,
        )
      )
        throw new Error(`${String(method)} cannot be called from a window`);
      watchViewer(viewer);
      if (method === "connect") {
        // Nothing is told for a window that would sign the others out.
        const told = engine.router.connect(
          viewer,
          input as EngineHostInput<"connect">,
        );
        if (!told) return null;
        input = told;
        const answer = await engine.call("connect", told);
        // Each server is told what it may use of this connection.
        stories?.windowsConnected();
        return answer;
      }
      const call = (prepared: unknown) =>
        engine.call(method as EngineHostMethod, prepared);
      // A Blame server adds what it knows of its own git flows.
      const local =
        registration.prepareCall && !server
          ? registration.prepareCall(method as EngineHostMethod, input, call)
          : call(input);
      if (method === "storySync") stories?.retrySooner();
      if (target !== "all") return local;
      // The windows' projects and queue are every machine's.
      const remote = stories!.connectedServers().map((each) =>
        stories!
          .callServer(each, viewer, method as EngineHostMethod, input)
          .then((answer) => ({ each, answer }))
          .catch(() => undefined),
      );
      const [answer, ...others] = await Promise.all([local, ...remote]);
      if (method === "storyQueueState") {
        for (const other of others)
          if (other?.answer && other.each.runnerId)
            stories!.mergeQueue(other.each.runnerId, other.answer as never);
        return stories!.mergeQueue("local", answer as never);
      }
      if (method === "running")
        return [
          ...((answer as string[]) ?? []),
          ...others.flatMap((other) => (other?.answer as string[]) ?? []),
        ];
      return answer;
    },
  );

  function watchViewer(viewer: WebContents) {
    if (!known.has(viewer.id)) {
      known.add(viewer.id);
      viewer.once("destroyed", () => {
        known.delete(viewer.id);
        stories?.windowClosed(viewer.id);
        // Its projects stop starting stories unless another window lists them.
        const window = engine.router.storyWindow(viewer.id);
        if (window)
          void engine
            .call("storyWindowClosed", { window })
            .catch(() => undefined);
        for (const subscription of engine.router.forget(viewer.id))
          void engine.call("unfollow", { subscription }).catch(() => undefined);
        const signOut = engine.router.signOutLeft();
        if (!signOut) return;
        void engine.call("connect", signOut).catch(() => undefined);
        stories?.windowsConnected();
      });
    }
  }
}

/** The windows hear that the servers changed (added, connected, lost). */
function tellStoryServers(views: StoryServerView[]) {
  for (const window of BrowserWindow.getAllWindows())
    if (!window.isDestroyed() && !window.webContents.isDestroyed())
      window.webContents.send("story-servers:changed", views);
}

/** A terminal in a server story's worktree: ssh to it, if a server has it. */
/** A Cloud Sandbox story's terminal, opened through its sandbox's server. */
export function storyServerCloudTerminal(path: string) {
  return stories?.cloudTerminal(path);
}

export function storyServerTerminal(path: string) {
  return stories?.terminalCommand(path);
}

/** The Blame servers stories run on, when the whole app is not on one. */
export function storyServers() {
  return stories;
}

/** The Blame server a worktree or folder is on, if a story server has it. */
export function storyServerForPath(path: string | undefined) {
  return stories?.forPath(path)?.view();
}

/** A port of the server a worktree is on, as this computer reaches it (SSH). */
export function storyServerPort(path: string, port: number) {
  const server = stories?.forPath(path);
  return server ? server.forwards.forward(port) : undefined;
}

export function closeStoryServers() {
  stories?.close();
}

/** A call of the main process itself (an MCP sign-in, a Direct story's files). */
export function callEngineHost<M extends EngineHostMethod>(
  method: M,
  input: EngineHostInput<M>,
): Promise<EngineHostResult<M>> {
  if (!host) return Promise.reject(new Error("The engine host is not set up."));
  return host.call(method, input) as Promise<EngineHostResult<M>>;
}

/** Folders an engine turn is writing in right now. */
export function engineActiveWorkspaces(): string[] {
  return host?.router.activeWorkspaces() ?? [];
}

export async function shutdownEngineHost() {
  await host?.shutdown();
}

/**
 * The runtime VM, for the engine host: where its folders are and how the VM
 * reaches this computer. Linux runs local-container worktrees natively.
 */
function engineHostVmConfig() {
  if (process.platform === "darwin")
    return {
      vm: { workspaceRoots: vmWorkspaceRoots, hostAlias: "host.lima.internal" },
    };
  if (process.platform === "win32")
    return { vm: { workspaceRoots: vmWorkspaceRoots } };
  return {};
}
