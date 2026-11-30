// A Blame server's side of its connections: every client says hello with
// its protocol, then asks for the server's methods; the server sends every
// client its events, and asks the latest client for what only a screen has
// (a browser to open, a page to render). Clients come and go: nothing the
// server runs depends on one being attached.

import type { Duplex } from "node:stream";
import { randomUUID } from "node:crypto";
import {
  projectNotOpen,
  ServerCallError,
  ServerPeer,
  serverProtocolVersion,
} from "./server-protocol.ts";

export type GatewayClient = {
  id: string;
  name: string;
  version: string;
  connectedAt: number;
  peer: ServerPeer;
};

export type ServerMethod = (
  input: unknown,
  context: { client: GatewayClient; signal: AbortSignal },
) => unknown;

export type ServerInfo = { version: string; startedAt: string };

export class ServerGateway {
  private readonly clients = new Set<GatewayClient>();
  private readonly methods = new Map<string, ServerMethod>();
  private readonly info: ServerInfo;
  private readonly log: (line: string) => void;
  private readonly onDetach?: (client: GatewayClient) => void;

  constructor(options: {
    info: ServerInfo;
    log(line: string): void;
    /** A client left: what it held open is let go. */
    onDetach?(client: GatewayClient): void;
  }) {
    this.info = options.info;
    this.log = options.log;
    this.onDetach = options.onDetach;
  }

  serve(method: string, run: ServerMethod) {
    this.methods.set(method, run);
  }

  get attached() {
    return this.clients.size;
  }

  /** The ids of the clients attached now. */
  attachedIds(): ReadonlySet<string> {
    return new Set([...this.clients].map((client) => client.id));
  }

  /** Takes a new connection; it may ask nothing before its hello. */
  accept(stream: Duplex) {
    let client: GatewayClient | undefined;
    const peer: ServerPeer = new ServerPeer(stream, {
      onGreeting: (message) => {
        if (message.kind !== "hello" || client) return;
        if (message.protocol !== serverProtocolVersion) {
          this.log(
            `refused a client of protocol ${message.protocol} (${message.client?.name ?? "unknown"})`,
          );
          peer.close();
          return;
        }
        client = {
          id: message.client.id || randomUUID(),
          name: message.client.name,
          version: message.client.version,
          connectedAt: Date.now(),
          peer,
        };
        this.clients.add(client);
        peer.send({
          kind: "welcome",
          protocol: serverProtocolVersion,
          server: { ...this.info, pid: process.pid },
        });
        this.log(`client attached: ${client.name} ${client.version}`);
      },
      onRequest: async (method, input, signal) => {
        if (!client)
          throw new ServerCallError({
            message: "Say hello first.",
            code: "no_hello",
          });
        const run = this.methods.get(method);
        if (!run)
          throw new ServerCallError({
            message: `The Blame server has no method ${method}.`,
            code: "unknown_method",
          });
        return run(input, { client, signal });
      },
      onInvalid: (reason) => this.log(`a client sent ${reason}`),
    });
    void peer.closed.then(() => {
      if (!client) return;
      this.clients.delete(client);
      this.log(`client detached: ${client.name}`);
      this.onDetach?.(client);
    });
  }

  /** Sends an event to every attached client. */
  broadcast(channel: string, payload: unknown) {
    for (const client of this.clients) client.peer.event(channel, payload);
  }

  /**
   * Asks the latest attached client that serves it: refused with
   * `client_away` when none does, since nothing here can do it.
   */
  async ask<Result>(method: string, input: unknown, signal?: AbortSignal) {
    // The latest first; one that does not serve it (a probe, the installer,
    // an app without the project open) leaves it to the one before.
    for (const client of [...this.clients].reverse()) {
      try {
        return await client.peer.request<Result>(method, input, signal);
      } catch (error) {
        if (
          !(error instanceof ServerCallError) ||
          (error.code !== "unknown_method" && error.message !== projectNotOpen)
        )
          throw error;
      }
    }
    throw new ServerCallError({
      message: "This needs the Blame app, and none is connected.",
      code: "client_away",
    });
  }

  closeAll() {
    for (const client of this.clients) client.peer.close();
  }
}
