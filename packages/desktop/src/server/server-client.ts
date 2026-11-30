// A client's side of its connection to a Blame server: it says hello, keeps
// the connection, and connects again when it drops (the server restarted,
// the computer slept), with a pause that grows to half a minute. A call made
// while it is reconnecting waits a little for the server, then fails.

import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  ServerCallError,
  ServerPeer,
  serverProtocolVersion,
  type RequestHandler,
  type ServerMessage,
} from "./server-protocol.ts";
import { socketDial, type ServerDial, type ServerLink } from "./server-dial.ts";

export type ServerClientState = "connecting" | "connected" | "disconnected";

export type ServerClientOptions = {
  /** The server's Unix socket on this computer… */
  socket?: string;
  /** …or another way to reach it (`sshDial`). */
  dial?: ServerDial;
  client: { name: string; version: string };
  onEvent?(channel: string, payload: unknown): void;
  /** What the server asks of this client. */
  onRequest?: RequestHandler;
  /** Each time the connection comes up (again) or drops. */
  onState?(state: ServerClientState, server?: WelcomeServer): void;
  /** A try to connect that failed, before the next one. */
  onFailed?(error: Error): void;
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
  private link: ServerLink | undefined;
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

  /**
   * Tries to connect now if a later try is planned: what made the last one
   * fail changed. The pause before the next one still grows.
   */
  retryNow() {
    if (this.stopped || !this.retry) return;
    clearTimeout(this.retry);
    this.retry = undefined;
    void this.connectOnce().catch(() => undefined);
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
    this.link?.stream.destroy();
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
      const dial = this.options.dial ?? socketDial(this.options.socket ?? "");
      const link = dial();
      this.link = link;
      let failed = false;
      let timer: NodeJS.Timeout | undefined;
      const fail = (error: Error) => {
        if (failed) return;
        failed = true;
        clearTimeout(timer);
        link.stream.destroy();
        this.ready = undefined;
        reject(error);
        this.options.onFailed?.(error);
        this.scheduleRetry();
      };
      const peer = new ServerPeer(link.stream, {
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
      // Closed before its welcome: the reason is the transport's, once it
      // has told it (a little later at most).
      void peer.closed.then(async () => {
        await Promise.race([
          link.gone,
          delay(2_000, undefined, { ref: false }),
        ]);
        if (this.peer !== peer) fail(new Error(link.why()));
      });
      link.opened.then(
        () => {
          if (failed) return;
          // Counted from now: a link to a cloud sandbox opens once the
          // sandbox is made or woken, which takes much longer.
          timer = setTimeout(
            () => fail(new Error("The Blame server did not answer.")),
            helloTimeoutMs,
          );
          peer.send({
            kind: "hello",
            protocol: serverProtocolVersion,
            client: { id: this.id, ...this.options.client },
          });
        },
        (error: Error) => fail(error),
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
