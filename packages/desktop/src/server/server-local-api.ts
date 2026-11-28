// The Blame API on a Blame server, for use without an account: the same
// SQLite API the app runs on a person's computer (`@blame/api/local`), on
// the server's loopback, with its data in the server's folder. An app on
// another computer reaches it through SSH, and the server's agents write to
// it when no app is attached: projects, stories and provider keys live on
// the server, typed there through the app, never copied from the laptop.

import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { localApiKey } from "../main/local-api/local-api-key.ts";
import type { SecretStorage } from "../main/preview-environment/variables-store.ts";

export type LocalApiSession = { url: string; token: string };

const startupTimeoutMs = 60_000;

export class ServerLocalApi {
  private readonly dataDirectory: string;
  private readonly secrets: SecretStorage;
  private readonly log: (line: string) => void;
  private child: ChildProcess | undefined;
  private starting: Promise<LocalApiSession> | undefined;

  constructor(options: {
    dataDirectory: string;
    secrets: SecretStorage;
    log(line: string): void;
  }) {
    this.dataDirectory = options.dataDirectory;
    this.secrets = options.secrets;
    this.log = options.log;
  }

  /** Started on first use, again after a crash; each start issues a new token. */
  session() {
    this.starting ??= this.start().catch((error: unknown) => {
      this.starting = undefined;
      throw error;
    });
    return this.starting;
  }

  /** The session if the API runs already, without starting it. */
  async current() {
    return this.starting?.catch(() => undefined);
  }

  async close() {
    const child = this.child;
    this.child = undefined;
    this.starting = undefined;
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await Promise.race([
      exited,
      new Promise((resolve) => setTimeout(resolve, 2_000)),
    ]);
  }

  private async start(): Promise<LocalApiSession> {
    const directory = join(this.dataDirectory, "api");
    const key = await localApiKey(directory, this.secrets);
    const entry = createRequire(import.meta.url).resolve("@blame/api/local");
    const child = spawn(process.execPath, [entry], {
      env: {
        ...process.env,
        APP_KEY: key,
        DB_SQLITE_FILE: join(directory, "blame.sqlite"),
        BLAME_LOCAL_STORAGE_DIRECTORY: join(directory, "objects"),
        LOG_LEVEL: "warn",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child = child;
    child.stderr!.on("data", (chunk) =>
      this.log(`[api] ${String(chunk).trim()}`),
    );
    child.once("exit", (code) => {
      if (this.child !== child) return;
      this.log(`the local API exited (${code})`);
      this.child = undefined;
      this.starting = undefined;
    });
    return new Promise<LocalApiSession>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("The server's Blame API did not start in time."));
      }, startupTimeoutMs);
      const onData = (chunk: Buffer) => {
        output += String(chunk);
        const line = output.split("\n").find((item) => item.startsWith("{"));
        if (!line || !output.includes("\n")) return;
        child.stdout!.off("data", onData);
        clearTimeout(timer);
        try {
          const message = JSON.parse(line) as
            | { type: "ready"; url: string; token: string }
            | { type: "error"; message: string };
          if (message.type === "ready")
            resolve({ url: message.url, token: message.token });
          else
            reject(
              new Error(`The server's Blame API failed: ${message.message}`),
            );
        } catch (error) {
          reject(error as Error);
        }
      };
      child.stdout!.on("data", onData);
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`The server's Blame API exited with code ${code}.`));
      });
    });
  }
}
