// Terminals on a cloud sandbox's server, for the app's terminal panel: a
// login shell in the story's folder, with a pseudo-terminal from util-linux
// `script` (no native module), its output sent to the apps attached and
// its input written by them. Only in the story's own folder.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

export type TerminalEvent = {
  id: string;
  kind: "stdout" | "exit";
  data: string;
};

export type SpawnShell = (input: {
  cwd: string;
  cols: number;
  rows: number;
}) => ChildProcessWithoutNullStreams;

export class ServerTerminals {
  private readonly sessions = new Map<string, ChildProcessWithoutNullStreams>();
  private readonly root: string;
  private readonly emit: (event: TerminalEvent) => void;
  private readonly spawnShell: SpawnShell;

  constructor(options: {
    /** The folder terminals may open in, or below. */
    root: string;
    emit(event: TerminalEvent): void;
    spawnShell?: SpawnShell;
  }) {
    this.root = resolve(options.root);
    this.emit = options.emit;
    this.spawnShell = options.spawnShell ?? scriptShell;
  }

  start(input: { cwd?: unknown; cols?: unknown; rows?: unknown }) {
    const cwd = resolve(String(input.cwd ?? this.root));
    if (cwd !== this.root && !cwd.startsWith(`${this.root}/`))
      throw new Error("A terminal opens in the story's folder only.");
    const size = (value: unknown, fallback: number, maximum: number) =>
      Number.isInteger(value) && (value as number) >= 2
        ? Math.min(value as number, maximum)
        : fallback;
    const id = randomUUID();
    const child = this.spawnShell({
      cwd,
      cols: size(input.cols, 120, 500),
      rows: size(input.rows, 32, 200),
    });
    this.sessions.set(id, child);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    const out = (data: string) => this.emit({ id, kind: "stdout", data });
    child.stdout.on("data", out);
    child.stderr.on("data", out);
    child.once("exit", (code) => {
      this.sessions.delete(id);
      this.emit({ id, kind: "exit", data: String(code ?? "") });
    });
    child.once("error", () => this.sessions.delete(id));
    return { id, cwd };
  }

  write(input: { id?: unknown; data?: unknown }) {
    const child = this.sessions.get(String(input.id));
    if (!child || child.stdin.destroyed || typeof input.data !== "string")
      return false;
    child.stdin.write(input.data);
    return true;
  }

  stop(input: { id?: unknown }) {
    const child = this.sessions.get(String(input.id));
    if (!child) return false;
    this.sessions.delete(String(input.id));
    child.kill("SIGHUP");
    return true;
  }

  stopAll() {
    for (const child of this.sessions.values()) child.kill("SIGHUP");
    this.sessions.clear();
  }
}

// A login shell in a pseudo-terminal of `script`, at the window's size.
function scriptShell(input: { cwd: string; cols: number; rows: number }) {
  return spawn(
    "script",
    [
      "--quiet",
      "--flush",
      "--return",
      "--command",
      `stty cols ${input.cols} rows ${input.rows}; exec "\${SHELL:-/bin/bash}" -l`,
      "/dev/null",
    ],
    {
      cwd: input.cwd,
      env: { ...process.env, TERM: "xterm-256color" },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
}
