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

/** What stories placed in the cloud name (`runnerId`). */
export const cloudRunner = "cloud";

export type CloudConfig = {
  api: { url: string; token: string };
  /** The loopback port apps reach the server on, behind the gateway. */
  websocketPort: number;
};

/** The file `BLAME_SERVER_CLOUD_CONFIG` names, if any; throws when invalid. */
export function readCloudConfig(
  env: NodeJS.ProcessEnv = process.env,
): CloudConfig | undefined {
  const path = env.BLAME_SERVER_CLOUD_CONFIG?.trim();
  if (!path) return undefined;
  return parseCloudConfig(JSON.parse(readFileSync(path, "utf8")));
}

export function parseCloudConfig(value: unknown): CloudConfig {
  const { api, websocketPort } = (value ?? {}) as {
    api?: { url?: unknown; token?: unknown };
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
  const port = Number(websocketPort);
  if (!Number.isInteger(port) || port <= 0 || port > 65535)
    throw new Error("The cloud configuration's port is not valid.");
  return {
    api: { url: url.replace(/\/$/, ""), token },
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
