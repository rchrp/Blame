// How a client reaches a Blame server: its Unix socket on the same computer,
// or `ssh host blame-server attach` on another one. SSH is the user's own
// OpenSSH, with their config, keys and agent; it never asks anything
// (BatchMode), so a host it does not know yet fails with OpenSSH's reason.
// One master connection per server carries the session and the port
// forwards a preview or the server's API need (ControlMaster). It lives as
// long as the session: a master left in the background would keep the
// app's pipes open, and its quit would wait for it.

import { spawn } from "node:child_process";
import { connect, createServer, type AddressInfo } from "node:net";
import { Duplex, PassThrough } from "node:stream";
import { createWebSocketStream, WebSocket } from "ws";

export type ServerLink = {
  stream: Duplex;
  /** Settles once bytes can flow; rejects when the link never opened. */
  opened: Promise<void>;
  /** Why the link ended, in the transport's words (ssh's stderr). */
  why(): string;
  /**
   * Settles once the transport is gone and its reason told: ssh's stderr
   * may come after its output closed.
   */
  gone: Promise<void>;
};

export type ServerDial = () => ServerLink;

export function socketDial(path: string): ServerDial {
  return () => {
    const socket = connect(path);
    let reason = "";
    socket.once("error", (error) => (reason = error.message));
    return {
      stream: socket,
      opened: new Promise((resolve, reject) => {
        socket.once("connect", () => resolve());
        socket.once("error", reject);
      }),
      why: () => reason || "The Blame server's socket closed.",
      gone: new Promise((resolve) => socket.once("close", () => resolve())),
    };
  };
}

/**
 * A Blame server in a cloud sandbox, by WebSocket through the sandbox's
 * gateway. Each dial asks where to and with what capability again: a
 * capability lives seconds, and the sandbox may have been woken elsewhere.
 */
export function websocketDial(
  open: () => Promise<{ url: string; headers?: Record<string, string> }>,
): ServerDial {
  return () => {
    const toServer = new PassThrough();
    const fromServer = new PassThrough();
    const stream = Duplex.from({ readable: fromServer, writable: toServer });
    let reason = "";
    let socket: WebSocket | undefined;
    let ended!: () => void;
    const gone = new Promise<void>((resolve) => (ended = resolve));
    const opened = (async () => {
      const target = await open();
      if (stream.destroyed) throw new Error("The link was closed.");
      const current = new WebSocket(target.url, {
        headers: target.headers,
        maxPayload: 64 * 1024 * 1024,
      });
      socket = current;
      await new Promise<void>((resolve, reject) => {
        current.once("open", () => resolve());
        current.once("error", reject);
        current.once("unexpected-response", (_request, response) =>
          reject(
            new Error(
              `The cloud sandbox refused the connection (HTTP ${response.statusCode}).`,
            ),
          ),
        );
      });
      const remote = createWebSocketStream(current);
      remote.on("error", (error) => (reason ||= error.message));
      toServer.pipe(remote);
      remote.pipe(fromServer);
      current.once("close", (code, why) => {
        reason ||= why.toString() || `The cloud sandbox closed (${code}).`;
        stream.destroy();
        ended();
      });
    })();
    opened.catch((error: unknown) => {
      reason = error instanceof Error ? error.message : String(error);
      stream.destroy();
      ended();
    });
    stream.once("close", () => socket?.close());
    return {
      stream,
      opened,
      why: () => reason || "The connection to the cloud sandbox closed.",
      gone,
    };
  };
}

export type SshTarget = {
  /** A host as the user's SSH config names it (`user@host`, an alias). */
  host: string;
  /** What runs there; the installed server's launcher by default. */
  command?: string;
  /** The master connection's socket: short, it is a Unix socket path. */
  controlPath: string;
  /** For tests and throwaway VMs: an `ssh -F` config file. */
  configFile?: string;
  /** The ssh program. */
  ssh?: string;
};

export const defaultRemoteCommand = "~/.local/bin/blame-server attach";

/**
 * The ssh command that goes through a server's master connection, for
 * another program that runs ssh itself (Git's `GIT_SSH_COMMAND`).
 */
export function sshCommand(target: SshTarget) {
  return [target.ssh ?? "ssh", ...sshOptions(target)]
    .map((part) =>
      /^[\w@%+=:,./-]+$/.test(part) ? part : `'${part.replace(/'/g, "'\\''")}'`,
    )
    .join(" ");
}

/** The options of ssh through a server's master connection, for a command of its own. */
export function sshArguments(target: SshTarget) {
  return sshOptions(target);
}

function sshOptions(target: SshTarget) {
  return [
    ...(target.configFile ? ["-F", target.configFile] : []),
    "-o",
    "BatchMode=yes",
    "-o",
    "ControlMaster=auto",
    "-o",
    `ControlPath=${target.controlPath}`,
    "-o",
    "ControlPersist=no",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=3",
  ];
}

export function sshDial(target: SshTarget): ServerDial {
  return () => {
    const child = spawn(
      target.ssh ?? "ssh",
      [
        "-T",
        ...sshOptions(target),
        target.host,
        target.command ?? defaultRemoteCommand,
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    let stderr = "";
    child.stderr!.on("data", (chunk) => {
      stderr = `${stderr}${String(chunk)}`.slice(-4_000);
    });
    const stream = Duplex.from({
      readable: child.stdout!,
      writable: child.stdin!,
    });
    // Once ssh is gone with all it said read (its output and its reason).
    const gone = new Promise<void>((resolve) => {
      child.once("close", () => resolve());
      child.once("error", () => resolve());
    });
    child.once("close", () => stream.destroy());
    // The link closed: ssh goes too, with the forwards it carries (a browser
    // may hold one of them open, and ssh would wait for it). When ssh closed
    // it, ssh is on its way out and may still be telling why: it gets a
    // moment to.
    const running = () => child.exitCode === null && child.signalCode === null;
    stream.once("close", () => {
      if (!running()) return;
      if (!child.stdout!.readableEnded) return void child.kill("SIGTERM");
      setTimeout(() => {
        if (running()) child.kill("SIGTERM");
      }, 5_000).unref();
    });
    return {
      stream,
      opened: new Promise((resolve, reject) => {
        child.once("spawn", () => resolve());
        child.once("error", reject);
      }),
      why: () =>
        stderr.trim().split("\n").at(-1) ||
        "The SSH connection to the Blame server closed.",
      gone,
    };
  };
}

/**
 * Ports of the server's computer reached from this one, through the SSH
 * master connection: a preview's ports, the server's API. Each is forwarded
 * once, on loopback, and again after the master changed.
 */
export class SshForwards {
  private readonly target: SshTarget;
  private readonly ports = new Map<number | string, Promise<number>>();
  private readonly reverses = new Map<number, Promise<number>>();

  constructor(target: SshTarget) {
    this.target = target;
  }

  /**
   * The local port that reaches `remote` on the server: a port of its
   * loopback, or the path of a Unix socket there (its ingress's).
   */
  forward(remote: number | string): Promise<number> {
    let local = this.ports.get(remote);
    if (!local) {
      local = this.open(remote).catch((error: unknown) => {
        this.ports.delete(remote);
        throw error;
      });
      this.ports.set(remote, local);
    }
    return local;
  }

  /**
   * The port of the server's loopback that reaches `local` on this
   * computer (`ssh -R`), chosen by the server: an app's API, for a story
   * placed there.
   */
  reverse(local: number): Promise<number> {
    let remote = this.reverses.get(local);
    if (!remote) {
      remote = this.openReverse(local).catch((error: unknown) => {
        this.reverses.delete(local);
        throw error;
      });
      this.reverses.set(local, remote);
    }
    return remote;
  }

  /** The master connection changed: forwards are opened again on demand. */
  reset() {
    this.ports.clear();
    this.reverses.clear();
  }

  private async openReverse(local: number) {
    const answer = await this.control([
      "-O",
      "forward",
      "-R",
      `127.0.0.1:0:127.0.0.1:${local}`,
    ]);
    const port = Number(answer.trim());
    if (!Number.isInteger(port) || port <= 0 || port > 65535)
      throw new Error(`SSH did not say which port it forwards: ${answer}`);
    return port;
  }

  private async open(remote: number | string) {
    const local = await freeLoopbackPort();
    await this.control([
      "-O",
      "forward",
      "-L",
      typeof remote === "number"
        ? `127.0.0.1:${local}:127.0.0.1:${remote}`
        : `127.0.0.1:${local}:${remote}`,
    ]);
    return local;
  }

  private control(args: string[]) {
    return new Promise<string>((resolve, reject) => {
      const child = spawn(
        this.target.ssh ?? "ssh",
        [...sshOptions(this.target), ...args, this.target.host],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "";
      let stderr = "";
      child.stdout!.on("data", (chunk) => (stdout += String(chunk)));
      child.stderr!.on("data", (chunk) => (stderr += String(chunk)));
      child.once("error", reject);
      child.once("close", (code) =>
        code === 0
          ? resolve(stdout)
          : reject(
              new Error(
                `SSH could not forward a port: ${stderr.trim() || `exit ${code}`}`,
              ),
            ),
      );
    });
  }
}

function freeLoopbackPort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}
