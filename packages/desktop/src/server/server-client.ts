// A client's side of its connection to a Blame server: it says hello, keeps
// the connection, and connects again when it drops (the server restarted,
// the computer slept), with a pause that grows to half a minute. A call made
// while it is reconnecting waits a little for the server, then fails.

import { connect } from "node:net";
import { randomUUID } from "node:crypto";
import {
  ServerCallError,
  ServerPeer,
  serverProtocolVersion,
  type RequestHandler,
  type ServerMessage,
} from "./server-protocol.ts";

export type ServerClientState = "connecting" | "connected" | "disconnected";

export type ServerClientOptions = {
  socket: string;
  client: { name: string; version: string };
  onEvent?(channel: string, payload: unknown): void;
  /** What the server asks of this client. */
  onRequest?: RequestHandler;
  /** Each time the connection comes up (again) or drops. */
  onState?(state: ServerClientState, server?: WelcomeServer): void;
  /** How long a call waits for a connection before it fails. */
  callWaitMs?: number;
};

type WelcomeServer = Extract<ServerMessage, { kind: "welcome" }>["server"];

const helloTimeoutMs = 5_000;
const maxRetryDelayMs = 30_000;

export class BlameServerClient {
  readonly id = randomUUID();
  private readonly options: ServerClientOptions;
  private peer: ServerPeer | undefined;
  private ready: Promise<ServerPeer> | undefined;
  private failures = 0;
  private stopped = false;
  private retry: NodeJS.Timeout | undefined;

  constructor(options: ServerClientOptions) {
    this.options = options;
  }

  start() {
    void this.connectOnce().catch(() => undefined);
    return this;
  }

  get connected() {
    return Boolean(this.peer && !this.peer.isClosed);
  }

  async request<Result>(
    method: string,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<Result> {
    const peer = await this.connectedPeer(signal);
    return peer.request<Result>(method, input, signal);
  }

  close() {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.peer?.close();
  }

  private async connectedPeer(signal?: AbortSignal) {
    if (this.peer && !this.peer.isClosed) return this.peer;
    const attempt = this.ready ?? this.connectOnce();
    const timeout = new Promise<never>((_resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new ServerCallError({
              message: "The Blame server is not reachable.",
              code: "server_unreachable",
            }),
          ),
        this.options.callWaitMs ?? 10_000,
      );
      timer.unref?.();
      signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    });
    return Promise.race([attempt, timeout]);
  }

  private connectOnce(): Promise<ServerPeer> {
    if (this.stopped)
      return Promise.reject(new Error("The Blame server client is closed."));
    this.ready ??= new Promise<ServerPeer>((resolve, reject) => {
      this.options.onState?.("connecting");
      const socket = connect(this.options.socket);
      const fail = (error: Error) => {
        clearTimeout(timer);
        socket.destroy();
        this.ready = undefined;
        this.scheduleRetry();
        reject(error);
      };
      const timer = setTimeout(
        () => fail(new Error("The Blame server did not answer.")),
        helloTimeoutMs,
      );
      const peer = new ServerPeer(socket, {
        onEvent: this.options.onEvent,
        onRequest: this.options.onRequest,
        onGreeting: (message) => {
          if (message.kind !== "welcome") return;
          if (message.protocol !== serverProtocolVersion)
            return fail(
              new Error(
                `The Blame server speaks protocol ${message.protocol}, this app ${serverProtocolVersion}.`,
              ),
            );
          clearTimeout(timer);
          this.failures = 0;
          this.peer = peer;
          void peer.closed.then(() => this.dropped(peer));
          this.options.onState?.("connected", message.server);
          resolve(peer);
        },
      });
      socket.once("error", (error) => {
        if (this.peer !== peer) fail(error);
      });
      socket.once("connect", () =>
        peer.send({
          kind: "hello",
          protocol: serverProtocolVersion,
          client: { id: this.id, ...this.options.client },
        }),
      );
    });
    return this.ready;
  }

  private dropped(peer: ServerPeer) {
    if (this.peer !== peer) return;
    this.peer = undefined;
    this.ready = undefined;
    this.options.onState?.("disconnected");
    this.scheduleRetry();
  }

  private scheduleRetry() {
    if (this.stopped || this.retry) return;
    const delay = Math.min(maxRetryDelayMs, 500 * 2 ** this.failures++);
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.connectOnce().catch(() => undefined);
    }, delay);
    this.retry.unref?.();
  }
}
