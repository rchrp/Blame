// What the apps told this server's engine host, and what it needs again
// once the server restarts with no app attached: the API connection (its
// token sealed with the server's key) and each window's projects and
// settings for the story service, so the stories' queue runs on. A window
// of an app that left is let go once another app's window speaks.

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { EngineHostInput } from "@blame/agent-runtime/engine-protocol";
import type { SecretStorage } from "../main/preview-environment/variables-store.ts";

type Connect = EngineHostInput<"connect">;
type StorySync = EngineHostInput<"storySync">;

type Saved = {
  version: 1;
  /** The connect input, sealed: it holds the account's token. */
  connect?: string;
  windows: Array<{ client: string; sync: StorySync }>;
};

export class ClientState {
  private readonly file: string;
  private readonly secrets: SecretStorage;
  private connect: Connect | undefined;
  private readonly windows = new Map<
    string,
    { client: string; sync: StorySync }
  >();
  private writing: Promise<void> = Promise.resolve();

  constructor(file: string, secrets: SecretStorage) {
    this.file = file;
    this.secrets = secrets;
  }

  /** What to tell a host that starts with no app attached, in order. */
  async load(): Promise<{ connect?: Connect; syncs: StorySync[] }> {
    let saved: Saved | undefined;
    try {
      saved = JSON.parse(await readFile(this.file, "utf8")) as Saved;
    } catch {
      return { syncs: [] };
    }
    if (saved.connect)
      try {
        const sealed = Buffer.from(saved.connect, "base64");
        this.connect = JSON.parse(
          (await this.secrets.decryptStringAsync(sealed)).result,
        ) as Connect;
      } catch {
        this.connect = undefined;
      }
    for (const window of saved.windows ?? [])
      if (window.sync?.window) this.windows.set(window.sync.window, window);
    return {
      ...(this.connect ? { connect: this.connect } : {}),
      syncs: [...this.windows.values()].map(({ sync }) => sync),
    };
  }

  /**
   * Notes a call of an app's; gives the windows of apps no longer attached
   * that a newer window replaces, for the host to let go.
   */
  remember(
    client: string,
    method: string,
    input: unknown,
    attached: ReadonlySet<string>,
  ): string[] {
    if (method === "connect") {
      this.connect = input as Connect;
      if (!this.connect.api) this.windows.clear();
      this.save();
      return [];
    }
    if (method === "storyWindowClosed") {
      this.windows.delete((input as { window: string }).window);
      this.save();
      return [];
    }
    if (method !== "storySync") return [];
    const sync = input as StorySync;
    const stale = [...this.windows]
      .filter(
        ([, window]) =>
          window.client !== client && !attached.has(window.client),
      )
      .map(([id]) => id);
    for (const id of stale) this.windows.delete(id);
    this.windows.set(sync.window, { client, sync });
    this.save();
    return stale;
  }

  private save() {
    const connect = this.connect;
    const windows = [...this.windows.values()];
    this.writing = this.writing
      .then(async () => {
        const saved: Saved = {
          version: 1,
          ...(connect
            ? {
                connect: (
                  await this.secrets.encryptStringAsync(JSON.stringify(connect))
                ).toString("base64"),
              }
            : {}),
          windows,
        };
        mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
        const next = `${this.file}.next`;
        writeFileSync(next, `${JSON.stringify(saved)}\n`, { mode: 0o600 });
        renameSync(next, this.file);
      })
      .catch(() => undefined);
  }

  /** Waits for the last write. */
  flush() {
    return this.writing;
  }
}
