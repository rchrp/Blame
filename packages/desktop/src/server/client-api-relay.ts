// The API of an app's computer, as this server's engine host reaches it: a
// port of this server's loopback that stays the same, relayed to the port
// the app's SSH session forwards here (`ssh -R`), which changes each time
// the app connects. While no app is attached, a request fails at once and
// the engine sends its records later, as with any API that does not answer.

import { readFileSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Server } from "node:net";

export class ClientApiRelay {
  private readonly file: string;
  private server: Server | undefined;
  private target: number | undefined;
  private port = 0;

  constructor(file: string) {
    this.file = file;
  }

  /** Listens on the port it had before when it is still free, else on a new one. */
  async start() {
    const known = previousPort(this.file);
    const listen = (port: number) =>
      new Promise<Server>((resolve, reject) => {
        const server = createServer((socket) => this.relay(socket));
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => resolve(server));
      });
    this.server = await listen(known).catch(() => listen(0));
    this.port = (this.server.address() as AddressInfo).port;
    if (this.port !== known)
      writeFileSync(this.file, `${JSON.stringify({ port: this.port })}\n`, {
        mode: 0o600,
      });
    return this;
  }

  /** The app's API is now at this port of the loopback (or nowhere). */
  point(port: number | undefined) {
    this.target = port;
  }

  /** The API's address for the engine host. */
  url() {
    return `http://127.0.0.1:${this.port}/api/v1`;
  }

  /** Whether an API connection goes through this relay. */
  carries(url: string | undefined) {
    if (!url || !this.port) return false;
    try {
      const parsed = new URL(url);
      return (
        parsed.hostname === "127.0.0.1" && Number(parsed.port) === this.port
      );
    } catch {
      return false;
    }
  }

  close() {
    return new Promise<void>((resolve) =>
      this.server ? this.server.close(() => resolve()) : resolve(),
    );
  }

  private relay(socket: import("node:net").Socket) {
    const target = this.target;
    if (!target) return socket.destroy();
    const upstream = connect(target, "127.0.0.1");
    socket.pipe(upstream).pipe(socket);
    const end = () => {
      socket.destroy();
      upstream.destroy();
    };
    socket.once("error", end);
    upstream.once("error", end);
    socket.once("close", end);
    upstream.once("close", end);
  }
}

function previousPort(file: string) {
  try {
    const { port } = JSON.parse(readFileSync(file, "utf8")) as {
      port?: unknown;
    };
    return typeof port === "number" && port > 0 && port < 65536 ? port : 0;
  } catch {
    return 0;
  }
}
