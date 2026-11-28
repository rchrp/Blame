// The app connected to a Blame server instead of running the work itself.
// BLAME_SERVER_SOCKET names the server's socket (a developer's switch for
// now). The worktrees, previews, runtime VM and agents then live on the
// server, which goes on when the app quits. The app keeps its windows, its
// preview browsers and what only a screen has, which the server asks for
// (`desktop.<service>`, `app.<part>`). Without the variable nothing here
// runs, and the app works as it always has.

import { app, BrowserWindow } from "electron";
import log from "electron-log";
import { BlameServerClient } from "../server/server-client.ts";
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
let engine: EngineListener | undefined;
const appServices = new Map<string, RequestHandler>();

/** Connects to the server when the variable names one; before the IPC handlers are registered. */
export function linkBlameServer() {
  const socket = process.env.BLAME_SERVER_SOCKET?.trim();
  if (!socket || link) return link;
  let connectedOnce = false;
  link = new BlameServerClient({
    socket,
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
