// The Blame server's process: it runs the workspace server (worktrees, Git,
// project setups, local previews and the runtime VM's power) for the
// clients that attach to its socket, and keeps running when they leave.

import { appendFileSync, chmodSync, mkdirSync, rmSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { format } from "node:util";
import { serverPaths, type ServerPaths } from "./server-paths.ts";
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

const serverVersion = process.env.BLAME_SERVER_VERSION?.trim() || "development";

export async function serve(paths: ServerPaths = serverPaths()) {
  // The socket and everything the server writes are the user's alone.
  process.umask(0o077);
  for (const directory of [paths.stateDirectory, paths.dataDirectory]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
  }
  const log = fileLog(paths.log);
  setServerLogger(log);
  if (await serverAnswers(paths.socket))
    throw new Error(`A Blame server already runs on ${paths.socket}.`);
  rmSync(paths.socket, { force: true });

  const gateway = new ServerGateway({
    info: { version: serverVersion, startedAt: new Date().toISOString() },
    log: (line) => log.info(line),
  });
  for (const method of Object.keys(workspaceMethods) as WorkspaceMethod[])
    gateway.serve(method, (input) =>
      callWorkspaceMethod(method, input as never),
    );
  gateway.serve("server.status", () => ({
    version: serverVersion,
    pid: process.pid,
    clients: gateway.attached,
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
  log.info(
    `Blame server ${serverVersion} listens on ${paths.socket} (pid ${process.pid})`,
  );
  const stop = once(() => shutdown(server, gateway, paths, log));
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  process.once("SIGHUP", stop);
  return { gateway, server, stop };
}

async function shutdown(
  server: Server,
  gateway: ServerGateway,
  paths: ServerPaths,
  log: ReturnType<typeof fileLog>,
) {
  log.info("stopping");
  gateway.closeAll();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await shutdownWorkspaceProcesses().catch((error: unknown) =>
    log.error("workspace processes did not stop", error),
  );
  rmSync(paths.socket, { force: true });
  log.info("stopped");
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
