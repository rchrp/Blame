// The app connected to a Blame server instead of running the work itself.
// BLAME_SERVER_SOCKET names a server's socket on this computer, or
// BLAME_SERVER_SSH a host whose server is reached with `ssh host
// blame-server attach` (developer's switches for now). The worktrees,
// previews, runtime VM and agents then live on the server, which goes on
// when the app quits. The app keeps its windows, its preview browsers and
// what only a screen has, which the server asks for (`desktop.<service>`,
// `app.<part>`). On another computer the server's API is the app's too,
// through SSH: the app never sends it an account's token. Without either
// variable nothing here runs, and the app works as it always has.

import { app, BrowserWindow } from "electron";
import log from "electron-log";
import { BlameServerClient } from "../server/server-client.ts";
import {
  socketDial,
  sshDial,
  SshForwards,
  type SshTarget,
} from "../server/server-dial.ts";
import {
  ServerCallError,
  type RequestHandler,
} from "../server/server-protocol.ts";
import { useWorkspaceServer } from "./workspace-client.ts";

type EngineListener = {
  event(event: unknown): void;
  /** The connection came back: the server may have restarted, or not. */
  reconnected(): void;
};

let link: BlameServerClient | undefined;
let remote:
  { target: SshTarget; forwards: SshForwards; api?: string } | undefined;
let engine: EngineListener | undefined;
const appServices = new Map<string, RequestHandler>();

/** Connects to the server when the variable names one; before the IPC handlers are registered. */
export function linkBlameServer() {
  const socket = process.env.BLAME_SERVER_SOCKET?.trim();
  const host = process.env.BLAME_SERVER_SSH?.trim();
  if ((!socket && !host) || link) return link;
  if (host) {
    const target: SshTarget = {
      host,
      // A short path: OpenSSH's control socket is a Unix socket.
      controlPath: "/tmp/bssh-%C",
      configFile: process.env.BLAME_SERVER_SSH_CONFIG?.trim() || undefined,
      command: process.env.BLAME_SERVER_COMMAND?.trim() || undefined,
    };
    remote = { target, forwards: new SshForwards(target) };
  }
  let connectedOnce = false;
  link = new BlameServerClient({
    dial: remote ? sshDial(remote.target) : socketDial(socket!),
    client: { name: "Blame desktop", version: app.getVersion() },
    onEvent: (channel, payload) => {
      if (channel === "engine") return engine?.event(payload);
      for (const window of BrowserWindow.getAllWindows())
        if (!window.isDestroyed() && !window.webContents.isDestroyed())
          window.webContents.send(channel, payload);
    },
    onRequest: (method, input, signal) => {
      const serve = appServices.get(method);
      if (!serve)
        throw new ServerCallError({
          message: `The Blame app does not serve ${method}.`,
          code: "unknown_method",
        });
      return serve(method, input, signal);
    },
    onState: (state, server) => {
      log.info(
        `Blame server ${state}${server ? ` (${server.version}, pid ${server.pid})` : ""}`,
      );
      if (state !== "connected") return;
      // A new master connection: forwards are opened again on demand.
      remote?.forwards.reset();
      if (connectedOnce) engine?.reconnected();
      connectedOnce = true;
    },
  }).start();
  useWorkspaceServer(link);
  return link;
}

export function blameServerLink() {
  return link;
}

/** Whether the server is on another computer, reached through SSH. */
export function blameServerRemote() {
  return remote !== undefined;
}

/** A port of the server's loopback, as this computer reaches it. */
export function serverPort(port: number) {
  if (!remote) return Promise.resolve(port);
  return remote.forwards.forward(port);
}

/**
 * The server's own API, for the app used without an account: its URL
 * through SSH, and its token.
 */
export async function serverLocalApiSession() {
  if (!link) throw new Error("No Blame server is connected.");
  const session = await link.request<{ url: string; token: string }>(
    "server.localApi",
    undefined,
  );
  const url = new URL(session.url);
  url.hostname = "127.0.0.1";
  url.port = String(await serverPort(Number(url.port)));
  if (remote) remote.api = url.origin;
  return { url: url.toString().replace(/\/$/, ""), token: session.token };
}

/**
 * Whether the server on another computer may be told this connection: only
 * its own API's. An account's token stays on this computer.
 */
export function serverMayConnect(input: unknown) {
  if (!remote) return true;
  const api = (input as { api?: { url?: string } | null } | undefined)?.api;
  if (!api) return true;
  return Boolean(remote.api && api.url?.startsWith(remote.api));
}

/** What the app answers when the server asks for it. */
export function serveBlameServer(
  method: string,
  serve: (input: unknown, signal: AbortSignal) => Promise<unknown>,
) {
  appServices.set(method, (_method, input, signal) => serve(input, signal));
}

/** The engine host's events and reconnections, for engine-host-ipc.ts. */
export function listenToServerEngine(listener: EngineListener) {
  engine = listener;
}

/** The app quits: the server and its agents go on without it. */
export function closeBlameServerLink() {
  link?.close();
}
