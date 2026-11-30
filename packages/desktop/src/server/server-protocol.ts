// What a Blame server and its clients say to each other: one JSON message
// per line, over a Unix socket on the server's computer or the stdio of
// `ssh host blame-server attach`. Either side asks the other (a client asks
// the server for workspace and engine work, the server asks a client for
// what only a screen has) and both number their own requests. The server
// also sends events: a window's channel and its payload, as the app's main
// process sent them to its windows.

import type { Duplex } from "node:stream";

/** Changes when a message changes meaning: a client and a server of another protocol refuse each other. */
export const serverProtocolVersion = 1;

/** The longest line either side reads: an attachment of 25 MB, in base64, with room to spare. */
export const maxServerMessageBytes = 64 * 1024 * 1024;

export type ServerError = { message: string; code?: string };

/** What an app without a project says of it; one of before, without a code. */
export const projectNotOpen = "The project is not open on this computer.";

export type ServerMessage =
  | {
      kind: "hello";
      protocol: number;
      client: { id: string; name: string; version: string };
    }
  | {
      kind: "welcome";
      protocol: number;
      server: { version: string; pid: number; startedAt: string };
    }
  | { kind: "request"; id: number; method: string; input?: unknown }
  | { kind: "response"; id: number; result?: unknown; error?: ServerError }
  /** The asker no longer waits for its request: its work stops. */
  | { kind: "cancel"; id: number }
  | { kind: "event"; channel: string; payload?: unknown };

/** A request the other side refused or could not answer, with its code. */
export class ServerCallError extends Error {
  readonly code?: string;
  constructor(error: ServerError) {
    super(error.message);
    this.name = "ServerCallError";
    this.code = error.code;
  }
}

export type RequestHandler = (
  method: string,
  input: unknown,
  signal: AbortSignal,
) => Promise<unknown>;

export type ServerPeerOptions = {
  onRequest?: RequestHandler;
  onEvent?(channel: string, payload: unknown): void;
  /** The first message, before any request: `hello` or `welcome`. */
  onGreeting?(
    message: Extract<ServerMessage, { kind: "hello" | "welcome" }>,
  ): void;
  /** Lines that are not messages, for the log. */
  onInvalid?(reason: string): void;
};

/**
 * One end of a connection: it sends and answers requests, cancels the ones
 * nobody waits for, and rejects what is pending once the stream closes.
 */
export class ServerPeer {
  private readonly pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  private readonly serving = new Map<number, AbortController>();
  private nextId = 1;
  private buffer = "";
  private ended = false;
  private readonly stream: Duplex;
  private readonly options: ServerPeerOptions;
  readonly closed: Promise<void>;
  private markClosed!: () => void;

  constructor(stream: Duplex, options: ServerPeerOptions = {}) {
    this.stream = stream;
    this.options = options;
    this.closed = new Promise((resolve) => (this.markClosed = resolve));
    stream.setEncoding?.("utf8");
    stream.on("data", (chunk: string | Buffer) => this.read(String(chunk)));
    stream.on("error", () => this.end());
    stream.on("close", () => this.end());
    stream.on("end", () => this.end());
  }

  get isClosed() {
    return this.ended;
  }

  /** Asks the other side; rejects when it refuses, when the signal aborts or the connection ends. */
  request<Result = unknown>(
    method: string,
    input?: unknown,
    signal?: AbortSignal,
  ): Promise<Result> {
    if (this.ended)
      return Promise.reject(
        new ServerCallError({
          message: "The Blame server connection is closed.",
          code: "disconnected",
        }),
      );
    const id = this.nextId++;
    return new Promise<Result>((resolve, reject) => {
      const abort = () => {
        if (!this.pending.delete(id)) return;
        this.send({ kind: "cancel", id });
        reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
      };
      if (signal?.aborted) return abort();
      signal?.addEventListener("abort", abort, { once: true });
      this.pending.set(id, {
        resolve: (value) => {
          signal?.removeEventListener("abort", abort);
          resolve(value as Result);
        },
        reject: (error) => {
          signal?.removeEventListener("abort", abort);
          reject(error);
        },
      });
      this.send({ kind: "request", id, method, input });
    });
  }

  /** Sends an event; false once the connection is closed. */
  event(channel: string, payload?: unknown) {
    return this.send({ kind: "event", channel, payload });
  }

  send(message: ServerMessage) {
    if (this.ended || this.stream.destroyed) return false;
    this.stream.write(`${JSON.stringify(message)}\n`);
    return true;
  }

  close() {
    this.stream.end();
    this.end();
  }

  private read(chunk: string) {
    this.buffer += chunk;
    if (
      this.buffer.length > maxServerMessageBytes &&
      !this.buffer.includes("\n")
    ) {
      this.options.onInvalid?.("a message longer than the limit");
      this.stream.destroy();
      return;
    }
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.receive(line);
      newline = this.buffer.indexOf("\n");
    }
  }

  private receive(line: string) {
    let message: ServerMessage;
    try {
      message = JSON.parse(line) as ServerMessage;
    } catch {
      this.options.onInvalid?.("a line that is not JSON");
      return;
    }
    switch (message?.kind) {
      case "hello":
      case "welcome":
        return this.options.onGreeting?.(message);
      case "event":
        return this.options.onEvent?.(message.channel, message.payload);
      case "response": {
        const pending = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) pending?.reject(new ServerCallError(message.error));
        else pending?.resolve(message.result);
        return;
      }
      case "cancel":
        return this.serving.get(message.id)?.abort();
      case "request":
        return void this.serve(message);
      default:
        this.options.onInvalid?.("a message of no known kind");
    }
  }

  private async serve(message: Extract<ServerMessage, { kind: "request" }>) {
    const controller = new AbortController();
    this.serving.set(message.id, controller);
    try {
      if (!this.options.onRequest)
        throw new ServerCallError({
          message: `${message.method} is not served here.`,
          code: "unknown_method",
        });
      const result = await this.options.onRequest(
        message.method,
        message.input,
        controller.signal,
      );
      this.send({ kind: "response", id: message.id, result });
    } catch (error) {
      this.send({
        kind: "response",
        id: message.id,
        error: {
          message: error instanceof Error ? error.message : String(error),
          ...(error instanceof ServerCallError && error.code
            ? { code: error.code }
            : {}),
        },
      });
    } finally {
      this.serving.delete(message.id);
    }
  }

  private end() {
    if (this.ended) return;
    this.ended = true;
    for (const controller of this.serving.values()) controller.abort();
    this.serving.clear();
    for (const pending of this.pending.values())
      pending.reject(
        new ServerCallError({
          message: "The Blame server connection closed.",
          code: "disconnected",
        }),
      );
    this.pending.clear();
    this.markClosed();
  }
}
