// The Blame servers a story can run on (~/Documents/Blame-server/
// STORY-SUR-SERVEUR.md): each one the person added, reached with their own
// SSH, with its own engine host. A story that names one (`runnerId`) runs
// there entirely, its worktree, agent and preview; the others stay on this
// computer. This module knows which machine has which story, session,
// worktree and log stream, and tells each server what it needs: the API of
// this computer through an SSH tunnel with a token of its own (never the
// app's), the windows' projects as its copies of them, and the project's
// branch before a story starts there.
//
// With no server added nothing here runs: every call stays on this computer.

import { readFileSync, writeFileSync } from "node:fs";
import type {
  EngineHostEvent,
  EngineHostInput,
  EngineHostMethod,
} from "@blame/agent-runtime/engine-protocol";
import { BlameServerClient } from "../../server/server-client.ts";
import {
  sshDial,
  SshForwards,
  websocketDial,
  type ServerDial,
  type SshTarget,
} from "../../server/server-dial.ts";
import {
  wakeCloudStory,
  type CloudSandboxDeps,
  type CloudStory,
} from "./cloud-story-sandbox.ts";
import { ServerCallError } from "../../server/server-protocol.ts";
import { EngineHostRouter, type EngineViewer } from "./engine-host-router.ts";
import { remoteAppServices } from "./remote-app-services.ts";
import { keyForServer, type ServerKeyDeps } from "./story-server-keys.ts";
import {
  sshTerminalCommand,
  approveHere,
  pullRequestHere,
  pushProject,
  type ApproveInput,
  type GitHere,
  type GitServer,
  type PullRequestInput,
} from "./story-server-git.ts";

/** A server as the person added it (`servers.json` in the app's data). */
export type StoryServerEntry = {
  /** A host as their SSH config names it (`user@host`, an alias). */
  host: string;
  /** An `ssh -F` config file (a throwaway VM's, in tests). */
  sshConfig?: string;
  /** What the menus call it; the host by default. */
  name?: string;
  /** The name the server gave itself, learned at its first connection. */
  id?: string;
  /** For tests: what runs there instead of the installed launcher. */
  command?: string;
  /** A Cloud Sandbox story's own sandbox (never saved: one per story). */
  cloud?: CloudStory & { status?: string };
};

export type StoryServerState = "connecting" | "connected" | "unreachable";

/** A server, as the windows show it. */
export type StoryServerView = {
  /** `server:<id>`, what a story placed there names; null before it first answered. */
  runnerId: string | null;
  host: string;
  name: string;
  state: StoryServerState;
  reason?: string;
  version?: string;
};

/** A story that names a server, as the windows know it from the API. */
export type StoryPlacement = {
  storyId: string;
  projectId: string;
  runnerId: string;
  session?: string | null;
  worktree?: string | null;
  targetBranch?: string | null;
  /** For a Cloud Sandbox story: what its sandbox is woken with. */
  title?: string;
  branch?: string | null;
  status?: string;
  consentAt?: string;
};

type QueueState = Extract<EngineHostEvent, { type: "story-queue" }>["queue"];
type StorySync = EngineHostInput<"storySync">;
type ServerInfo = {
  id: string;
  projectsDirectory: string;
  version: string;
  /** A Cloud Sandbox's: the path its story's agent works in. */
  workspace?: string;
};

export type StoryServersDeps = {
  /** The app's data folder file that lists the servers. */
  file: string;
  clientVersion: string;
  /** What the app serves a server (its screen's services). */
  desktop: Record<string, unknown>;
  /** The windows' connection, as the app's own engine host was told it. */
  windowsConnection(): EngineHostInput<"connect"> | undefined;
  /** A workspace call made on this computer (its own preview variables). */
  localWorkspace(method: string, input: unknown): Promise<unknown>;
  /** A call to this computer's own engine host (its git flows). */
  localCall(method: EngineHostMethod, input: unknown): Promise<unknown>;
  /** Each window's projects and settings, as the app's engine host was told. */
  windowSyncs(): StorySync[];
  /** A window gets an event of a server's engine host. */
  route(event: EngineHostEvent, router: EngineHostRouter): void;
  /** The servers changed (added, connected, lost). */
  changed(views: StoryServerView[]): void;
  log(line: string): void;
  /** How Cloud Sandbox stories' sandboxes are woken (an account's). */
  cloud?: Pick<CloudSandboxDeps, "previews" | "git" | "githubAccess">;
};

class StoryServer {
  readonly entry: StoryServerEntry;
  readonly target: SshTarget;
  readonly forwards: SshForwards;
  readonly router = new EngineHostRouter();
  readonly client: BlameServerClient;
  info: ServerInfo | undefined;
  state: StoryServerState = "connecting";
  reason: string | undefined;

  constructor(
    entry: StoryServerEntry,
    options: {
      clientVersion: string;
      onEvent(channel: string, payload: unknown): void;
      onRequest(method: string, input: unknown, signal: AbortSignal): unknown;
      onState(connected: boolean, why: string | undefined): void;
      dial?: ServerDial;
    },
  ) {
    this.entry = entry;
    this.target = {
      host: entry.host,
      controlPath: "/tmp/bssh-%C",
      configFile: entry.sshConfig,
      command: entry.command,
    };
    this.forwards = new SshForwards(this.target);
    this.client = new BlameServerClient({
      dial: options.dial ?? sshDial(this.target),
      client: { name: "Blame desktop", version: options.clientVersion },
      onEvent: options.onEvent,
      onRequest: (method, input, signal) =>
        options.onRequest(method, input, signal) as never,
      onState: (state) => {
        if (state === "connecting") return;
        // A new master connection: forwards are opened again on demand.
        this.forwards.reset();
        options.onState(state === "connected", undefined);
      },
    });
  }

  get runnerId() {
    if (this.entry.cloud) return `cloud:${this.entry.cloud.storyId}`;
    const id = this.info?.id ?? this.entry.id;
    return id ? `server:${id}` : undefined;
  }

  view(): StoryServerView {
    return {
      runnerId: this.runnerId ?? null,
      host: this.entry.host,
      name: this.entry.name || this.entry.host,
      state: this.state,
      ...(this.reason ? { reason: this.reason } : {}),
      ...(this.info?.version ? { version: this.info.version } : {}),
    };
  }

  /** Its link: opened on first use for a Cloud Sandbox, at once otherwise. */
  started = false;
  start() {
    if (this.started) return;
    this.started = true;
    this.client.start();
  }

  call(method: EngineHostMethod, input: unknown) {
    this.start();
    return this.client.request<unknown>("engine.call", { method, input });
  }

  request<Result>(method: string, input: unknown, signal?: AbortSignal) {
    this.start();
    return this.client.request<Result>(method, input, signal);
  }
}

export class StoryServers {
  private readonly deps: StoryServersDeps;
  private readonly servers = new Map<string, StoryServer>();
  // Which machine has what: a story, its session, its worktree, a log
  // stream or a follow that a server opened.
  private readonly stories = new Map<string, StoryPlacement>();
  private readonly sessions = new Map<string, string>();
  private readonly worktrees = new Map<string, string>();
  private readonly subscriptions = new Map<string, string>();
  private readonly streams = new Map<string, string>();
  // Each machine's queue, the windows' being all of them together.
  private readonly queues = new Map<string, QueueState>();
  // Until a window said which stories are on servers, a call about a
  // session waits: on the wrong host, reading a session ends its turn.
  private placed = false;
  private readonly waitingForPlacements: Array<() => void> = [];

  constructor(deps: StoryServersDeps) {
    this.deps = deps;
  }

  /** Reads the servers the person added and connects to each. */
  start() {
    for (const entry of readEntries(this.deps.file)) this.add(entry);
    return this;
  }

  get any() {
    return this.servers.size > 0;
  }

  list(): StoryServerView[] {
    return [...this.servers.values()]
      .filter((server) => !server.entry.cloud)
      .map((server) => server.view());
  }

  close() {
    for (const server of this.servers.values()) server.client.close();
  }

  /** A server the person added: kept, then connected. */
  addServer(input: { host: string; name?: string }) {
    const host = input.host.trim();
    // A host as SSH takes it: no option, no space, no shell.
    if (!/^[A-Za-z0-9_.@:[\]-]{1,255}$/.test(host) || host.startsWith("-"))
      throw new Error(
        "Give the server as your SSH config names it, like my-vps or me@my-vps.",
      );
    if (!this.servers.has(host)) {
      this.add({
        host,
        ...(input.name?.trim() ? { name: input.name.trim() } : {}),
      });
      this.saveEntries();
    }
    this.changed();
    return this.list();
  }

  /** A server the person removed: its link closed, its token revoked. */
  async removeServer(host: string) {
    const server = this.servers.get(host);
    if (!server) return this.list();
    server.client.close();
    this.servers.delete(host);
    this.saveEntries();
    this.changed();
    const id = server.info?.id ?? server.entry.id;
    const session = id ? this.windowsApi() : undefined;
    if (id && session)
      await fetch(
        `${session.url}/account/servers/${encodeURIComponent(id)}/token`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${session.token}` },
        },
      ).catch(() => undefined);
    return this.list();
  }

  // ------------------------------------------------------------- placing

  /**
   * A terminal in a worktree a server has: ssh with a terminal there, in
   * that folder, through the server's own SSH connection.
   */
  /** SSH to a server's folder; none for a cloud sandbox (no SSH there). */
  terminalCommand(path: string) {
    const server = this.forPath(path);
    return server && !server.entry.cloud
      ? sshTerminalCommand(server, path)
      : undefined;
  }

  /** The `ssh -F` config a server was added with, if any. */
  sshConfig(host: string) {
    return this.servers.get(host)?.entry.sshConfig;
  }

  /** A server added here, connected; throws with why when it is not. */
  connected(host: string) {
    const server = this.servers.get(host);
    if (!server) throw new Error(`${host} is not one of your servers.`);
    if (server.state !== "connected")
      throw new Error(`${server.view().name} is not connected.`);
    return server;
  }

  /** Settles once a window told the placements, or after `timeoutMs`. */
  placementsKnown(timeoutMs: number) {
    if (this.placed || !this.servers.size) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      this.waitingForPlacements.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /** What the windows know of the stories placed on servers. */
  place(placements: StoryPlacement[], projectId?: string) {
    // A window tells every story of its project placed on a server: one it
    // no longer names runs on this computer again.
    if (projectId)
      for (const [storyId, placement] of this.stories)
        if (
          placement.projectId === projectId &&
          !placements.some((each) => each.storyId === storyId)
        )
          this.stories.delete(storyId);
    if (!this.placed) {
      this.placed = true;
      for (const resolve of this.waitingForPlacements.splice(0)) resolve();
    }
    for (const placement of placements) {
      if (!/^(server|cloud):[A-Za-z0-9_-]{1,64}$/.test(placement.runnerId))
        continue;
      if (placement.runnerId.startsWith("cloud:")) this.cloudStory(placement);
      this.stories.set(placement.storyId, placement);
      if (placement.session)
        this.sessions.set(placement.session, placement.runnerId);
      if (placement.worktree)
        this.worktrees.set(placement.worktree, placement.runnerId);
    }
  }

  private byRunner(runnerId: string | undefined | null) {
    if (!runnerId) return undefined;
    for (const server of this.servers.values())
      if (server.runnerId === runnerId) return server;
    // A Cloud Sandbox that went to sleep: woken again by its use.
    if (runnerId.startsWith("cloud:"))
      for (const placement of this.stories.values())
        if (placement.runnerId === runnerId) return this.cloudStory(placement);
    return undefined;
  }

  /** The server that runs a story, if a server does. */
  forStory(storyId: string | undefined) {
    return storyId
      ? this.byRunner(this.stories.get(storyId)?.runnerId)
      : undefined;
  }

  forSession(session: string | undefined) {
    return session ? this.byRunner(this.sessions.get(session)) : undefined;
  }

  /** The server a worktree (or a folder in it) is on. */
  forPath(path: string | undefined) {
    if (!path) return undefined;
    for (const [worktree, runnerId] of this.worktrees)
      if (path === worktree || path.startsWith(`${worktree}/`))
        return this.byRunner(runnerId);
    for (const server of this.servers.values()) {
      const projects = server.info?.projectsDirectory;
      if (projects && path.startsWith(`${projects}/`)) return server;
      const workspace = server.info?.workspace;
      if (workspace && (path === workspace || path.startsWith(`${workspace}/`)))
        return server;
    }
    return undefined;
  }

  /** Whether the runner names a server this app knows (connected or not). */
  knows(runnerId: string | null | undefined) {
    return Boolean(this.byRunner(runnerId));
  }

  // -------------------------------------------------------- engine calls

  /**
   * Where a window's engine call goes: a server, every machine, or this
   * computer (undefined). A call about a story, a session or a worktree a
   * server has goes there; one about the windows' projects goes everywhere.
   */
  engineTarget(
    method: EngineHostMethod,
    input: unknown,
  ): StoryServer | "all" | "split" | undefined {
    if (!this.servers.size) return undefined;
    const value = (input ?? {}) as Record<string, unknown>;
    if (
      method === "storySync" ||
      method === "storyRefresh" ||
      method === "storyQueueState" ||
      method === "running" ||
      (method === "storyRetry" && !value.storyId)
    )
      return "all";
    if (method === "connect") return undefined;
    if (typeof value.storyId === "string") return this.forStory(value.storyId);
    if (method === "unfollow" && typeof value.subscription === "string")
      return this.byRunner(this.subscriptions.get(value.subscription));
    if (typeof value.session === "string")
      return this.forSession(value.session);
    // A status of several sessions: each machine answers for its own.
    if (Array.isArray(value.sessions)) {
      const owners = new Set(
        (value.sessions as unknown[]).map((session) =>
          this.forSession(typeof session === "string" ? session : undefined),
        ),
      );
      return owners.size > 1 ? "split" : [...owners][0];
    }
    for (const key of ["worktree", "root", "cwd", "repositoryRoot"])
      if (typeof value[key] === "string")
        return this.forPath(value[key] as string);
    return undefined;
  }

  /** A status of sessions on several machines, asked of each and put back in order. */
  async splitStatus(
    viewer: EngineViewer,
    input: { sessions: string[] },
    local: (input: unknown) => Promise<unknown>,
  ) {
    const groups = new Map<StoryServer | undefined, string[]>();
    for (const session of input.sessions) {
      const owner = this.forSession(session);
      groups.set(owner, [...(groups.get(owner) ?? []), session]);
    }
    const answers = new Map<string, unknown>();
    await Promise.all(
      [...groups].map(async ([owner, sessions]) => {
        const part = { ...input, sessions };
        const statuses = (await (owner
          ? this.callServer(owner, viewer, "status", part)
          : local(part))) as Array<{ session: string }> | undefined;
        for (const status of statuses ?? [])
          answers.set(status.session, status);
      }),
    );
    return input.sessions.flatMap((session) =>
      answers.has(session) ? [answers.get(session)] : [],
    );
  }

  /** Every server, for a call that goes to every machine. */
  connectedServers() {
    return [...this.servers.values()].filter(
      (server) => server.state === "connected" && server.info,
    );
  }

  /** A window's call to a server: noted for routing, then made. */
  async callServer(
    server: StoryServer,
    viewer: EngineViewer,
    method: EngineHostMethod,
    input: unknown,
  ) {
    if (method === "storySync")
      input = this.syncFor(server, input as StorySync);
    // A Linux server runs Local Container stories on its own engine, not
    // in a runtime VM as this computer may.
    const location = (input as { location?: unknown } | undefined)?.location;
    if (location === "vm") input = { ...(input as object), location: "host" };
    if (!server.router.observe(viewer, method, input as never))
      throw new Error(`${String(method)} cannot be called from a window`);
    if (method === "follow") {
      const { subscription } = input as { subscription: string };
      if (server.runnerId)
        this.subscriptions.set(subscription, server.runnerId);
    }
    // The story's work joins the project here, with this computer's Git,
    // remote and GitHub sign-in: the server only commits it. A Cloud
    // Sandbox's story pushes and merges there, with the GitHub App's token.
    if (server.entry.cloud) return server.call(method, input);
    if (method === "storyApprove")
      return approveHere(this.git(server), this.here(), input as ApproveInput);
    if (method === "openPullRequest")
      return pullRequestHere(
        this.git(server),
        this.here(),
        input as PullRequestInput,
      );
    return server.call(method, input);
  }

  /** A window's projects, as a server has them: its copies. */
  private syncFor(server: StoryServer, sync: StorySync): StorySync {
    const projects = server.info?.projectsDirectory;
    const cloud = server.entry.cloud;
    // A cloud sandbox has its story's project only, where its agent works.
    if (cloud)
      return {
        ...sync,
        projects: server.info?.workspace
          ? sync.projects
              .filter((project) => project.id === cloud.projectId)
              .map((project) => ({ ...project, path: server.info!.workspace! }))
          : [],
        preferences: { ...sync.preferences, runtimePhase: "ready" },
      };
    return {
      ...sync,
      projects: projects
        ? sync.projects.map((project) => ({
            ...project,
            path: `${projects}/${project.id}`,
          }))
        : [],
      // The server's own runtime: its Docker, checked when a story starts.
      preferences: { ...sync.preferences, runtimePhase: "ready" },
    };
  }

  /** The queue the windows see: this computer's and every server's. */
  mergeQueue(source: string, queue: QueueState): QueueState {
    this.queues.set(source, queue);
    const local = this.queues.get("local");
    // This computer's first, then each server's.
    const all = [
      ...(local ? [local] : []),
      ...[...this.queues].flatMap(([key, state]) =>
        key === "local" ? [] : [state],
      ),
    ];
    return {
      waiting: all.flatMap((state) => state.waiting),
      starting: all.flatMap((state) => state.starting),
      localRunning: local?.localRunning ?? queue.localRunning,
    };
  }

  /** A window closed: each server lets its projects and follows go. */
  windowClosed(viewerId: number) {
    for (const server of this.servers.values()) {
      const window = server.router.storyWindow(viewerId);
      if (window)
        void server
          .call("storyWindowClosed", { window })
          .catch(() => undefined);
      for (const subscription of server.router.forget(viewerId)) {
        this.subscriptions.delete(subscription);
        void server.call("unfollow", { subscription }).catch(() => undefined);
      }
    }
  }

  /** The windows' connection changed: each server is told what it may use. */
  windowsConnected() {
    for (const server of this.connectedServers())
      void this.connect(server).catch((error: unknown) =>
        this.deps.log(
          `${server.entry.host}: could not connect its engine: ${String(error)}`,
        ),
      );
  }

  // ------------------------------------------------------- the servers

  private add(entry: StoryServerEntry, dial?: ServerDial) {
    const known = this.servers.get(entry.host);
    if (known) return known;
    const server: StoryServer = new StoryServer(entry, {
      clientVersion: this.deps.clientVersion,
      dial,
      onEvent: (channel, payload) => {
        if (channel === "engine")
          this.serverEvent(server, payload as EngineHostEvent);
      },
      onRequest: (method, input, signal) =>
        this.serve(server, method, input, signal),
      onState: (connected) => {
        if (!connected) {
          // A Cloud Sandbox with no turn to run sleeps: woken on use.
          if (entry.cloud && !cloudActive(entry.cloud.status)) {
            server.client.close();
            this.servers.delete(entry.host);
            return;
          }
          server.state = "unreachable";
          server.reason = entry.cloud
            ? "The story's cloud sandbox is not reachable."
            : "The SSH connection to the server is closed.";
          this.changed();
          return;
        }
        void this.attached(server);
      },
    });
    this.servers.set(entry.host, server);
    if (!entry.cloud) server.start();
    return server;
  }

  /**
   * A Cloud Sandbox story's server: its sandbox woken while it is queued or
   * runs, else on first use, through its agent's WebSocket.
   */
  private cloudStory(placement: StoryPlacement) {
    const cloud = {
      storyId: placement.storyId,
      projectId: placement.projectId,
      title: placement.title ?? "",
      targetBranch: placement.targetBranch ?? "main",
      branch: placement.branch ?? null,
      status: placement.status,
      consentAt: placement.consentAt,
    };
    const known = this.servers.get(placement.runnerId);
    if (known?.entry.cloud) Object.assign(known.entry.cloud, cloud);
    const server: StoryServer =
      known ??
      this.add(
        { host: placement.runnerId, name: "Cloud Sandbox", cloud },
        websocketDial(() => {
          const wake = this.deps.cloud;
          if (!wake) throw new Error("Cloud Sandbox needs a Blame account.");
          return wakeCloudStory(server.entry.cloud!, {
            ...wake,
            api: () => this.windowsApi(),
            projectPath: (id) => this.projectPath(id),
            log: (line) => this.deps.log(line),
          });
        }),
      );
    if (cloudActive(cloud.status)) server.start();
    return server;
  }

  /** Connected (again): who it is, then the API, projects and follows. */
  private async attached(server: StoryServer) {
    try {
      const info = await server.request<ServerInfo>("server.status", undefined);
      server.info = info;
      if (server.entry.id !== info.id) {
        server.entry.id = info.id;
        this.saveEntries();
      }
      // Its API and tunnel, tried again a moment later: a server that just
      // restarted (an update) may not take the forward at once. A cloud
      // sandbox's server has its API from the runner.
      for (let attempt = 1; !server.entry.cloud; attempt += 1) {
        try {
          await this.connect(server);
          break;
        } catch (error) {
          if (attempt >= 3) throw error;
          await new Promise((resolve) => setTimeout(resolve, 2_000));
        }
      }
      server.state = "connected";
      server.reason = undefined;
      this.changed();
      for (const sync of this.deps.windowSyncs())
        await server
          .call("storySync", this.syncFor(server, sync))
          .catch(() => undefined);
      for (const { method, input } of server.router.replay())
        if (method !== "storySync" && method !== "connect")
          void server.call(method, input).catch(() => undefined);
    } catch (error) {
      server.state = "unreachable";
      server.reason = error instanceof Error ? error.message : String(error);
      this.deps.log(`${server.entry.host}: ${server.reason}`);
      this.changed();
      // Tried again while its link stays up.
      setTimeout(() => {
        if (
          this.servers.get(server.entry.host) === server &&
          server.client.connected
        )
          void this.attached(server);
      }, 10_000).unref();
    }
  }

  /**
   * The server's engine works for the windows' API with a token minted for
   * it (never the app's own): this computer's API without an account,
   * through an SSH tunnel, or the account's, directly. Signed out, it is
   * told it has none.
   */
  private async connect(server: StoryServer) {
    if (!server.info) return;
    const api = this.windowsApi();
    if (!api) {
      await server.call("connect", { api: null });
      return;
    }
    const minted = await fetch(
      `${api.url}/account/servers/${encodeURIComponent(server.info.id)}/token`,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${api.token}`,
        },
      },
    );
    if (!minted.ok)
      throw new Error(
        `The API did not give the server a token (${minted.status}).`,
      );
    const { token } = (await minted.json()) as { token: string };
    const url = loopback(api.url)
      ? await this.tunnel(server, api.url)
      : api.url;
    await server.call("connect", { api: { url, token } });
  }

  /** This computer's API, as the server reaches it: an SSH tunnel and its relay. */
  private async tunnel(server: StoryServer, url: string) {
    const port = Number(new URL(url).port);
    const remote = await server.forwards.reverse(port);
    const relayed = await server.request<{ url: string }>("server.clientApi", {
      port: remote,
    });
    return relayed.url;
  }

  /** The windows' API connection, local or the account's, when signed in. */
  private windowsApi() {
    const api = this.deps.windowsConnection()?.api;
    return api?.url && api.token
      ? { url: api.url.replace(/\/$/, ""), token: api.token }
      : undefined;
  }

  private serverEvent(server: StoryServer, event: EngineHostEvent) {
    const runnerId = server.runnerId;
    if (runnerId) this.learn(runnerId, event);
    if (event.type === "story-queue")
      // The windows get the queue of every machine, from this computer.
      return this.deps.route(
        {
          ...event,
          queue: this.mergeQueue(runnerId ?? server.entry.host, event.queue),
        },
        server.router,
      );
    this.deps.route(event, server.router);
  }

  /** What a server's event says of where its stories and sessions are. */
  private learn(runnerId: string, event: EngineHostEvent) {
    if (event.type === "activity") {
      this.sessions.set(event.session, runnerId);
      if (event.workspace) this.worktrees.set(event.workspace, runnerId);
    }
    if (event.type === "story") {
      const story = event.story as {
        runnerId?: string | null;
        engineSessionId?: string | null;
        worktree?: string | null;
        targetBranch?: string | null;
      };
      if (story?.runnerId === runnerId)
        this.place([
          {
            storyId: event.storyId,
            projectId: event.projectId,
            runnerId,
            session: story.engineSessionId,
            worktree: story.worktree,
            targetBranch: story.targetBranch,
          },
        ]);
    }
  }

  /** What a server asks of this app. */
  private async serve(
    server: StoryServer,
    method: string,
    input: unknown,
    signal: AbortSignal,
  ) {
    if (method === "app.syncProject") {
      // A cloud sandbox has its project from S3, once (cloud-story-sandbox.ts).
      if (server.entry.cloud) return null;
      const { projectId } = input as { projectId: string };
      return pushProject(this.git(server), this.here(), {
        projectId,
        targetBranches: [...this.stories.values()].flatMap((story) =>
          story.projectId === projectId && story.targetBranch
            ? [story.targetBranch]
            : [],
        ),
      });
    }
    // This computer's parts of a story's step: none for a story there.
    if (
      method === "app.prepareStoryTurn" ||
      method === "app.stopStoryRuntime" ||
      method === "app.syncBarrier"
    )
      return null;
    // The model key of a story there: this computer's, kept sealed there.
    if (method === "desktop.deviceCredentialResolve") {
      const key = await keyForServer(input, {
        device: this.deps.desktop
          .deviceCredentialResolve as ServerKeyDeps["device"],
        api: () => this.windowsApi(),
      });
      if (key)
        this.deps.log(
          `[story-servers] ${server.entry.host} uses this computer's ${key.providerId} key`,
        );
      return key;
    }
    const service = method.startsWith("desktop.")
      ? method.slice("desktop.".length)
      : undefined;
    const serve = service ? this.deps.desktop[service] : undefined;
    // What only a screen has; never a key or a token of this computer.
    if (!service || !serve || !remoteAppServices.has(service))
      throw new ServerCallError({
        message: `${method} needs the server's own computer.`,
        code: "client_away",
      });
    return (serve as (input: unknown, signal: AbortSignal) => unknown)(
      input,
      signal,
    );
  }

  /** A server, as the Git flows use it. */
  private git(server: StoryServer): GitServer {
    return {
      host: server.entry.host,
      target: server.target,
      projectsDirectory: server.info?.projectsDirectory,
      call: (method, input) => server.call(method, input),
      request: (method, input) => server.request(method, input),
    };
  }

  /** This computer, as the Git flows use it. */
  private here(): GitHere {
    return {
      projectPath: (projectId) => this.projectPath(projectId),
      localCall: (method, input) => this.deps.localCall(method, input),
      api: () => this.windowsApi(),
      log: (line) => this.deps.log(line),
    };
  }

  private projectPath(projectId: string) {
    for (const sync of this.deps.windowSyncs())
      for (const project of sync.projects)
        if (project.id === projectId) return project.path;
    return undefined;
  }

  /** A workspace call to a server: its log streams are remembered there. */
  async workspaceCall(server: StoryServer, method: string, input: unknown) {
    const value = (input ?? {}) as {
      streamId?: unknown;
      scope?: unknown;
      worktree?: unknown;
    };
    // A project's variable set from a server story: this computer keeps
    // the project's variables, and sends them with the project.
    if (method === "preview-environment:set" && value.scope === "project") {
      const home = this.projectPathOfWorktree(String(value.worktree ?? ""));
      if (home)
        await this.deps.localWorkspace("preview-environment:set", {
          ...(input as object),
          worktree: home,
        });
    }
    const result = await server.request<unknown>(method, input);
    const streamId = (result as { streamId?: unknown } | null)?.streamId;
    if (typeof streamId === "string" && server.runnerId)
      this.streams.set(streamId, server.runnerId);
    if (
      method.includes("stop-project-service-logs") &&
      typeof value.streamId === "string"
    )
      this.streams.delete(value.streamId);
    return result;
  }

  /** The project folder here of a story worktree on a server. */
  private projectPathOfWorktree(worktree: string) {
    for (const story of this.stories.values())
      if (
        story.worktree &&
        (worktree === story.worktree ||
          worktree.startsWith(`${story.worktree}/`))
      )
        return this.projectPath(story.projectId);
    return undefined;
  }

  /** The server a workspace call is about, if a server has it. */
  workspaceTarget(input: unknown) {
    if (!this.servers.size) return undefined;
    const value = (input ?? {}) as Record<string, unknown>;
    if (typeof value.streamId === "string")
      return this.byRunner(this.streams.get(value.streamId));
    if (typeof value.storyId === "string") {
      const server = this.forStory(value.storyId);
      if (server) return server;
    }
    for (const key of ["worktree", "root", "cwd", "repositoryRoot"])
      if (typeof value[key] === "string") {
        const server = this.forPath(value[key] as string);
        if (server) return server;
      }
    return undefined;
  }

  private changed() {
    this.deps.changed(this.list());
  }

  private saveEntries() {
    const entries = [...this.servers.values()]
      .filter((server) => !server.entry.cloud)
      .map((server) => server.entry);
    try {
      writeFileSync(
        this.deps.file,
        `${JSON.stringify({ servers: entries }, null, 2)}\n`,
        {
          mode: 0o600,
        },
      );
    } catch (error) {
      this.deps.log(`could not save the servers: ${String(error)}`);
    }
  }
}

/** A Cloud Sandbox story queued or running: its sandbox stays awake. */
function cloudActive(status: string | undefined) {
  return status === "ready" || status === "in-progress";
}

/** This computer's own API, which a server reaches only through SSH. */
function loopback(url: string) {
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

function readEntries(file: string): StoryServerEntry[] {
  try {
    const { servers } = JSON.parse(readFileSync(file, "utf8")) as {
      servers?: unknown;
    };
    if (!Array.isArray(servers)) return [];
    return servers.flatMap((value) => {
      const entry = value as Partial<StoryServerEntry> | null;
      if (!entry || typeof entry.host !== "string" || !entry.host.trim())
        return [];
      return [
        {
          host: entry.host.trim(),
          ...(typeof entry.sshConfig === "string"
            ? { sshConfig: entry.sshConfig }
            : {}),
          ...(typeof entry.name === "string" ? { name: entry.name } : {}),
          ...(typeof entry.id === "string" && /^[a-z0-9]{12}$/.test(entry.id)
            ? { id: entry.id }
            : {}),
          ...(typeof entry.command === "string"
            ? { command: entry.command }
            : {}),
        },
      ];
    });
  } catch {
    return [];
  }
}
