// The Blame server's process: it runs the workspace server (worktrees, Git,
// project setups, local previews and the runtime VM's power) and the engine
// host (the agents, their stories and tasks) for the clients that attach to
// its socket, and keeps running when they leave.

import { execFile } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, rmSync } from "node:fs";
import { access } from "node:fs/promises";
import { connect, createServer, type Server } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { format, promisify } from "node:util";
import {
  engineHostMethods,
  type EngineHostMethod,
} from "@blame/agent-runtime/engine-protocol";
import { serverPaths, type ServerPaths } from "./server-paths.ts";
import { openWorktrees } from "./server-worktrees.ts";
import { ServerTerminals } from "./server-terminals.ts";
import { ServerGateway } from "./server-gateway.ts";
import {
  callWorkspaceMethod,
  workspaceMethods,
  type WorkspaceMethod,
} from "../main/workspace-methods.ts";
import {
  setServerLogger,
  shutdownWorkspaceProcesses,
  startWorkspaceServer,
} from "../main/workspace-server.ts";
import { startRuntimePower } from "../main/runtime-power-setup.ts";
import {
  engineGitFlowCall,
  watchAgentWorkspaces,
} from "../main/agent-workspaces.ts";
import { startServerEngine, type ServerEngine } from "./server-engine.ts";
import { fileSecretStorage } from "./file-secret-storage.ts";
import { ApprovalInbox } from "./approval-inbox.ts";
import { ClientState } from "./client-state.ts";
import { ServerLocalApi } from "./server-local-api.ts";
import {
  configurePreviewVariables,
  previewVariablesStore,
} from "../main/preview-environment/variables-store.ts";
import { ServerCallError } from "./server-protocol.ts";
import { ingressConfig, ingressRefusal } from "./ingress/ingress-config.ts";
import { startIngress, type ServerIngress } from "./ingress/server-ingress.ts";
import { runnerForApi, serverIdentity } from "./server-identity.ts";
import {
  CloudGithub,
  cloudAgentPreview,
  cloudStorySync,
  cloudStoryPath,
  keepSandboxAwake,
  listenForApps,
  readCloudConfig,
  writeCloudPreviewSetup,
} from "./server-cloud.ts";
import { ClientApiRelay } from "./client-api-relay.ts";
import { projectMirrors } from "./project-mirrors.ts";
import { readServerMachine } from "./server-machine.ts";

const serverVersion = process.env.BLAME_SERVER_VERSION?.trim() || "development";
const execFileAsync = promisify(execFile);
// packages/desktop, from src/server/ or out/server/.
const applicationPath = fileURLToPath(new URL("../../", import.meta.url));

export async function serve(paths: ServerPaths = serverPaths()) {
  // The server's own folders (its socket, keys, sessions, project copies
  // and log) are the user's alone, whatever is written in them. Worktrees
  // are not: with regular Docker, a preview's service whose manifest names
  // its own user is neither their owner nor root, and reads only what
  // others may read. In a story's cloud sandbox, its agent and the project's
  // code share the workspace through their group: what one writes, the
  // other may change.
  // In a story's cloud sandbox: its API and token come from the runner.
  const cloud = readCloudConfig();
  // Its story pushes to GitHub itself, with the GitHub App's token.
  const github = cloud
    ? new CloudGithub(cloud, {
        git: (cwd, args) =>
          execFileAsync("git", args, { cwd }).then(({ stdout }) => stdout),
      })
    : undefined;
  process.umask(cloud ? 0o002 : 0o022);
  for (const directory of [paths.stateDirectory, paths.dataDirectory]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
  }
  const log = fileLog(paths.log);
  setServerLogger(log);
  if (!cloud) void openWorktrees(log);
  // The preview variables people set on this server, sealed with its key.
  configurePreviewVariables(
    join(paths.dataDirectory, "preview-variables.json"),
    fileSecretStorage(paths.dataDirectory),
  );
  if (await serverAnswers(paths.socket))
    throw new Error(`A Blame server already runs on ${paths.socket}.`);
  rmSync(paths.socket, { force: true });

  // Each client's follows: dropped when it leaves, followed again when it
  // comes back.
  const follows = new Map<string, Set<string>>();
  let engine: ServerEngine | undefined;
  // The stories an app places on this server name it; their project's copy
  // lives here, and the app's API is reached through a relay.
  const id = serverIdentity(paths.dataDirectory);
  // What an orchestrator placing a story here reads (its GPU…).
  const machine = readServerMachine().catch(() => undefined);
  const mirrors = projectMirrors(paths.dataDirectory);
  const clientApi = await new ClientApiRelay(
    join(paths.dataDirectory, "client-api.json"),
  ).start();
  let clientApiBy: string | undefined;
  // Working for an app's API (the app's computer's, through the relay, or
  // the account's), the host runs the stories that name this server;
  // working for its own API (the whole app on this server), those that
  // name no machine.
  let runner = cloud?.runner;
  const learnRunner = (connect: unknown) => {
    if (cloud) return void (runner = cloud.runner);
    const url = (connect as { api?: { url?: string } | null } | undefined)?.api
      ?.url;
    runner = runnerForApi(id, url, (value) => clientApi.carries(value));
  };

  const gateway = new ServerGateway({
    info: { version: serverVersion, startedAt: new Date().toISOString() },
    log: (line) => log.info(line),
    onDetach: (client) => {
      for (const subscription of follows.get(client.id) ?? [])
        void engine?.call("unfollow", { subscription }).catch(() => undefined);
      follows.delete(client.id);
      // Its SSH session, and the API it forwarded, are gone.
      if (clientApiBy === client.id) clientApi.point(undefined);
    },
  });
  // A call waiting for Allow or Deny: listed for the apps that attach later.
  const approvals = new ApprovalInbox(
    join(paths.dataDirectory, "approvals.json"),
    (entry) => {
      log.info(
        `approval ${entry.state}: ${entry.tool ?? "a call"} in ${entry.session}`,
      );
      gateway.broadcast("server:approval", entry);
    },
  );
  engine = startServerEngine({
    applicationPath,
    dataDirectory: paths.dataDirectory,
    version: serverVersion,
    ask: (method, input, signal) => gateway.ask(method, input, signal),
    emit: (event) => gateway.broadcast("engine", event),
    onApproval: (change) => approvals.change(change),
    log: (line) => log.info(line),
    storyRunner: () => runner,
    mirrors,
    ...(cloud ? { cloudPreview: cloudAgentPreview(cloud) } : {}),
  });
  const host = engine;
  watchAgentWorkspaces(host.activeWorkspaces);
  gateway.serve("server.approvals", () => approvals.list());
  // Started again with no app attached, the host is told what the apps last
  // told it: the account, and the projects whose stories it runs.
  let appSpoke = false;
  const clientState = new ClientState(
    join(paths.dataDirectory, "client-state.json"),
    fileSecretStorage(paths.dataDirectory),
  );
  // The Blame API of this server, for apps used without an account.
  const localApi = new ServerLocalApi({
    dataDirectory: paths.dataDirectory,
    secrets: fileSecretStorage(paths.dataDirectory),
    log: (line) => log.info(line),
  });
  gateway.serve("server.localApi", () => localApi.session());
  // The app's API, forwarded by its SSH session to this port of the loopback.
  gateway.serve("server.clientApi", (value, { client }) => {
    const port = Number((value as { port?: unknown } | undefined)?.port);
    if (!Number.isInteger(port) || port <= 0 || port > 65535)
      throw new ServerCallError({ message: "The port is not valid." });
    clientApi.point(port);
    clientApiBy = client.id;
    return { url: clientApi.url() };
  });
  gateway.serve("server.projectMirror", (value) =>
    mirrors.prepare(value as Parameters<typeof mirrors.prepare>[0]),
  );
  gateway.serve("server.projectMirrorCheckout", (value) =>
    mirrors.checkout(value as Parameters<typeof mirrors.checkout>[0]),
  );
  gateway.serve("server.projectMirrorHas", (value) =>
    mirrors.has(value as Parameters<typeof mirrors.has>[0]),
  );
  // The project's preview variables as the app has them, sealed here with
  // this server's key: its stories' previews start with them.
  gateway.serve("server.projectVariables", async (value) => {
    const { projectId, variables } = (value ?? {}) as {
      projectId?: string;
      variables?: Array<{ key: string; value: string; serviceId?: string }>;
    };
    const store = previewVariablesStore();
    if (!store || !projectId || !Array.isArray(variables))
      throw new ServerCallError({ message: "The variables are not valid." });
    const root = mirrors.pathOf(projectId);
    const same = (
      left: { key: string; serviceId?: string },
      right: { key: string; serviceId?: string },
    ) =>
      left.key === right.key &&
      (left.serviceId ?? "") === (right.serviceId ?? "");
    for (const kept of await store.variables("project", root))
      if (!variables.some((variable) => same(variable, kept)))
        await store.set("project", root, {
          key: kept.key,
          ...(kept.serviceId ? { serviceId: kept.serviceId } : {}),
        });
    for (const variable of variables)
      await store.set("project", root, {
        key: variable.key,
        value: String(variable.value),
        ...(variable.serviceId ? { serviceId: variable.serviceId } : {}),
      });
    return { count: variables.length };
  });
  gateway.serve("engine.call", async (value, { client }) => {
    let { method, input } = (value ?? {}) as {
      method?: EngineHostMethod;
      input?: Record<string, unknown>;
    };
    if (!method || method === "shutdown" || !engineHostMethods.includes(method))
      throw new ServerCallError({
        message: `Unknown engine call ${String(method)}`,
        code: "unknown_method",
      });
    const subscription = String(input?.subscription ?? "");
    if (method === "follow" && subscription) {
      const held = follows.get(client.id) ?? new Set<string>();
      held.add(subscription);
      follows.set(client.id, held);
    }
    if (method === "unfollow") follows.get(client.id)?.delete(subscription);
    // An app reaches this server's API through its own forward: the host
    // reaches it on this computer's loopback.
    // In the cloud, the API is the one the runner gave: no app changes it.
    if (method === "connect" && cloud) return null;
    // A cloud sandbox's story reaches GitHub itself, with the App's token.
    if (
      cloud &&
      github &&
      (method === "storyApprove" || method === "openPullRequest")
    ) {
      await github.prepare(cloudStoryPath(cloud.runner));
      if (method === "storyApprove") input = { ...input, push: true };
    }
    if (method === "connect") {
      input = await ownApi(input, localApi);
      learnRunner(input);
    }
    if (method === "connect" || method === "storySync") appSpoke = true;
    // What a restarted server tells its host again; windows of apps that
    // left, which a newer window replaces, are let go.
    for (const window of clientState.remember(
      client.id,
      method,
      input,
      gateway.attachedIds(),
    ))
      void host.call("storyWindowClosed", { window }).catch(() => undefined);
    // A git flow: its preview synced by the app, if attached, and its
    // worktree counted as written while it runs.
    return engineGitFlowCall(
      method,
      input,
      (resolved) => host.call(method, resolved),
      async (worktree) => {
        await gateway
          .ask("app.syncBarrier", { worktree })
          .catch(() => undefined);
      },
    );
  });
  // Each story's preview at an address of its own, when the config enables it.
  const ingressSettings = ingressConfig(paths.configFile, paths.stateDirectory);
  let ingressOff = ingressRefusal(
    ingressSettings.config,
    ingressSettings.problems,
  );
  if (ingressOff && ingressSettings.config.enabled)
    log.warn(`the ingress does not start: ${ingressOff}`);
  const ingress: ServerIngress | undefined = ingressOff
    ? undefined
    : await startIngress({
        config: ingressSettings.config,
        dataDirectory: paths.dataDirectory,
        grant: (worktree) =>
          callWorkspaceMethod("workspace.localPreviewBridgeGrant", {
            worktree,
          }),
        log: (line) => log.info(line),
      }).catch((error: unknown) => {
        ingressOff = `it did not start (${String(error)})`;
        log.error("the ingress did not start", error);
        return undefined;
      });
  gateway.serve("server.ingressAccess", (input) => {
    if (!ingress)
      throw new ServerCallError({
        message: `This Blame server has no ingress: ${ingressOff}.`,
        code: "ingress_off",
      });
    return ingress.access(input);
  });
  for (const method of Object.keys(workspaceMethods) as WorkspaceMethod[])
    gateway.serve(method, async (input) => {
      const result = await callWorkspaceMethod(method, input as never);
      if (method === "workspace:remove-worktree")
        ingress?.forget(String((input as { worktree?: unknown })?.worktree));
      return result;
    });
  // A cloud sandbox's terminals, in its story's folder (the app's panel).
  const terminals = cloud
    ? new ServerTerminals({
        root: cloudStoryPath(cloud.runner),
        emit: (event) => gateway.broadcast("terminal", event),
      })
    : undefined;
  if (terminals) {
    gateway.serve("terminal.start", (value) =>
      terminals.start((value ?? {}) as Parameters<typeof terminals.start>[0]),
    );
    gateway.serve("terminal.write", (value) =>
      terminals.write((value ?? {}) as Parameters<typeof terminals.write>[0]),
    );
    gateway.serve("terminal.stop", (value) =>
      terminals.stop((value ?? {}) as Parameters<typeof terminals.stop>[0]),
    );
  }
  gateway.serve("server.status", async () => ({
    version: serverVersion,
    pid: process.pid,
    clients: gateway.attached,
    id,
    projectsDirectory: mirrors.directory,
    ...(cloud ? {} : { machine: await machine }),
    // A story's cloud sandbox: the path its agent works in.
    ...(cloud ? { workspace: cloudStoryPath(cloud.runner) } : {}),
  }));
  startWorkspaceServer((channel, payload) =>
    gateway.broadcast(channel, payload),
  );
  startRuntimePower((event) =>
    gateway.broadcast("workspace:runtime-power", event),
  );

  const server = createServer((socket) => gateway.accept(socket));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(paths.socket, () => resolve());
  });
  chmodSync(paths.socket, 0o600);
  const apps = cloud
    ? await listenForApps(cloud.websocketPort, (stream) =>
        gateway.accept(stream),
      )
    : undefined;
  const awake = cloud
    ? keepSandboxAwake(
        cloud,
        async () =>
          ((await host.call("running", undefined as never)) as string[])
            .length > 0,
        { log: (line) => log.warn(line) },
      )
    : undefined;
  if (cloud) {
    learnRunner(undefined);
    void keepTrying(
      () =>
        writeCloudPreviewSetup(cloud, {
          written: (worktree) =>
            access(
              join(worktree, ".blame/initialization/preview-manifest.json"),
            ).then(
              () => true,
              () => false,
            ),
          write: (input) =>
            callWorkspaceMethod("workspace:prepare-project-preview", input),
        }),
      (error) => log.warn("could not write the story's preview setup", error),
    );
    void host
      .call("connect", { api: cloud.api })
      .catch((error: unknown) => log.warn("could not reach the API", error));
  }
  // Told in the background: an API that does not answer never holds the
  // socket back. An app that already spoke knows better.
  void (async () => {
    const told = await clientState.load();
    if (cloud) told.connect = undefined;
    if (told.connect && !appSpoke) learnRunner(told.connect);
    if (told.connect && !appSpoke)
      await host
        .call("connect", told.connect)
        .catch((error: unknown) => log.warn("could not connect again", error));
    for (const sync of told.syncs)
      if (!appSpoke)
        await host
          .call("storySync", sync)
          .catch((error: unknown) =>
            log.warn("could not sync a window again", error),
          );
    // A cloud sandbox woken with no app open: it knows its story itself.
    if (cloud)
      await keepTrying(
        async () =>
          host.call("storySync", (await cloudStorySync(cloud)) as never),
        (error) => log.warn("could not sync the cloud story", error),
        () => !told.syncs.length && !appSpoke,
      );
  })();
  log.info(
    `Blame server ${serverVersion} listens on ${paths.socket} (pid ${process.pid})`,
  );
  const stop = once(async () => {
    await shutdown(server, gateway, host, paths, log);
    await ingress?.close();
    awake?.stop();
    terminals?.stopAll();
    await apps?.close();
    await localApi.close();
    await clientApi.close();
  });
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  process.once("SIGHUP", stop);
  return { gateway, server, engine: host, stop };
}

/**
 * Tried again, later each time, while it is needed: a cloud sandbox's API
 * may not answer at first, and nobody else would ask it again.
 */
async function keepTrying(
  task: () => Promise<unknown>,
  failed: (error: unknown) => void,
  needed: () => boolean = () => true,
) {
  let wait = 2_000;
  for (let tries = 0; tries < 20 && needed(); tries += 1)
    try {
      return await task();
    } catch (error) {
      failed(error);
      await delay(wait, undefined, { ref: false });
      wait = Math.min(60_000, wait * 2);
    }
}

async function shutdown(
  server: Server,
  gateway: ServerGateway,
  engine: ServerEngine,
  paths: ServerPaths,
  log: ReturnType<typeof fileLog>,
) {
  log.info("stopping");
  gateway.closeAll();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  // Running turns end as interrupted, as when the app quits.
  await engine
    .shutdown()
    .catch((error: unknown) => log.error("the engine did not stop", error));
  await shutdownWorkspaceProcesses().catch((error: unknown) =>
    log.error("workspace processes did not stop", error),
  );
  rmSync(paths.socket, { force: true });
  log.info("stopped");
}

/** A connection to this server's own API, with the URL this computer reaches it at. */
async function ownApi(input: unknown, localApi: ServerLocalApi) {
  const connect = (input ?? {}) as {
    api?: { url: string; token?: string | null } | null;
  };
  const own = await localApi.current();
  if (!own || !connect.api?.token || connect.api.token !== own.token)
    return input as never;
  return { ...connect, api: { ...connect.api, url: own.url } } as never;
}

/** Joins this process's stdin and stdout to the server's socket. */
export function attach(paths: ServerPaths = serverPaths()) {
  const socket = connect(paths.socket);
  socket.once("error", (error) => {
    process.stderr.write(`blame-server attach: ${error.message}\n`);
    process.exit(1);
  });
  socket.once("connect", () => {
    process.stdin.pipe(socket);
    socket.pipe(process.stdout);
  });
  socket.once("close", () => process.exit(0));
  process.stdin.once("end", () => socket.end());
}

function serverAnswers(socket: string) {
  return new Promise<boolean>((resolve) => {
    const probe = connect(socket);
    probe.once("connect", () => {
      probe.destroy();
      resolve(true);
    });
    probe.once("error", () => resolve(false));
  });
}

/** The server's log: its file, and stderr while it runs in a terminal. */
function fileLog(path: string) {
  const write = (level: string, values: unknown[]) => {
    const line = `${new Date().toISOString()} ${level} ${format(...values)}\n`;
    try {
      appendFileSync(path, line);
    } catch {}
    if (process.stderr.isTTY) process.stderr.write(line);
  };
  return {
    info: (...values: unknown[]) => write("info", values),
    warn: (...values: unknown[]) => write("warn", values),
    error: (...values: unknown[]) => write("error", values),
  };
}

function once(run: () => Promise<void>) {
  let running: Promise<void> | undefined;
  return () => {
    running ??= run().finally(() => process.exit(0));
    return running;
  };
}
