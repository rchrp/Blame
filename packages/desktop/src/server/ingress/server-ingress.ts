// The ingress of a Blame server (DESIGN.md, tranche 4: prepared, not
// shipped). It starts when the server's config enables it, on a Unix socket
// that a client reaches through SSH (`ssh -O forward -L
// 127.0.0.1:<port>:<socket>`), and serves each story's preview endpoints at
// an address of their own: `http://<service>--<story>--<project>.localhost:
// <port>/`. `access` publishes a story's endpoints as routes and signs the
// capabilities to enter them, for a client attached to the server.

import { chmodSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { DesktopBridgeGrant } from "../../main/preview-browser/preview-bridge-grant.ts";
import { IngressKeys } from "./ingress-capability.ts";
import type { IngressConfig } from "./ingress-config.ts";
import { IngressProxy } from "./ingress-proxy.ts";
import { IngressRouteTable, worktreeNames } from "./ingress-routes.ts";
import { IngressSessions } from "./ingress-session.ts";

export type IngressAccess = {
  /** The ingress's socket on the server. */
  socket: string;
  scheme: "http";
  routes: Array<{
    routeId: string;
    hostname: string;
    serviceId: string;
    endpointId: string;
    primary: boolean;
    /** A capability to enter it: a header for the bridge, a link's fragment for a browser. */
    token: string;
    expiresAt: string;
  }>;
};

export type ServerIngress = Awaited<ReturnType<typeof startIngress>>;

export async function startIngress(input: {
  config: IngressConfig;
  dataDirectory: string;
  /** The server's grant of a story's preview endpoints (workspace.localPreviewBridgeGrant). */
  grant(worktree: string): Promise<DesktopBridgeGrant>;
  log(line: string): void;
}) {
  const { socket } = input.config;
  const keys = IngressKeys.load(input.dataDirectory);
  const routes = new IngressRouteTable(input.config.suffix);
  const sessions = new IngressSessions(keys.sessionSecret, { secure: false });
  const proxy = new IngressProxy({
    routes,
    keys,
    sessions,
    scheme: "http",
    log: input.log,
  });
  const server = createServer(
    (request, response) => void proxy.handle(request, response),
  );
  server.on("upgrade", (request, client, head) =>
    proxy.upgrade(request, client, head),
  );
  rmSync(socket, { force: true });
  await listen(server, socket);
  chmodSync(socket, 0o600);
  input.log(`ingress listens on ${socket} (*.${input.config.suffix})`);

  return {
    socket,
    async access(value: unknown): Promise<IngressAccess> {
      const worktree = (value as { worktree?: unknown } | undefined)?.worktree;
      if (typeof worktree !== "string" || !worktree)
        throw new Error("Which story's preview: its worktree is missing.");
      let grant: DesktopBridgeGrant;
      try {
        grant = await input.grant(worktree);
      } catch (error) {
        routes.remove(worktree);
        throw error;
      }
      const published = routes.publish({
        worktree,
        ...worktreeNames(worktree),
        endpoints: grant.routes.map((route) => ({
          routeId: route.routeId,
          sessionId: grant.sessionId,
          serviceId: route.serviceId,
          endpointId: route.endpointId,
          logicalPort: route.logicalPort,
          providerUrl: route.providerUrl,
        })),
      });
      return {
        socket,
        scheme: "http",
        routes: published.map((route) => ({
          routeId: route.routeId,
          hostname: route.hostname,
          serviceId: route.serviceId,
          endpointId: route.endpointId,
          primary: route.routeId === grant.primaryRouteId,
          ...keys.sign(route),
        })),
      };
    },
    /** A worktree went: its routes go with it. */
    forget(worktree: string) {
      routes.remove(worktree);
    },
    close() {
      return new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          rmSync(socket, { force: true });
          resolve();
        });
      });
    },
  };
}

function listen(server: Server, socket: string) {
  return new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, () => {
      server.off("error", reject);
      resolve();
    });
  });
}
