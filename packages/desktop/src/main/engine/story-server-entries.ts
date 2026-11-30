// The Blame servers the person added, as the app keeps them (`servers.json`
// in its data).

import { readFileSync, writeFileSync } from "node:fs";
import type { CloudStoryState } from "./cloud-story-use.ts";

/** A server as the person added it (`servers.json` in the app's data). */
export type StoryServerEntry = {
  /** A host as their SSH config names it (`user@host`, an alias). */
  host: string;
  /** An `ssh -F` config file (a throwaway VM's, in tests). */
  sshConfig?: string;
  /** What the menus call it; the host by default. */
  name?: string;
  /** The name the server gave itself, learned at its first connection. */
  id?: string;
  /** For tests: what runs there instead of the installed launcher. */
  command?: string;
  /** A Cloud Sandbox story's own sandbox (never saved: one per story). */
  cloud?: CloudStoryState;
};

/** Writes the servers, without the cloud sandboxes: one per story, never saved. */
export function writeEntries(
  file: string,
  entries: StoryServerEntry[],
  log: (line: string) => void,
) {
  try {
    writeFileSync(
      file,
      `${JSON.stringify({ servers: entries.filter(({ cloud }) => !cloud) }, null, 2)}\n`,
      { mode: 0o600 },
    );
  } catch (error) {
    log(`could not save the servers: ${String(error)}`);
  }
}

export function readEntries(file: string): StoryServerEntry[] {
  try {
    const { servers } = JSON.parse(readFileSync(file, "utf8")) as {
      servers?: unknown;
    };
    if (!Array.isArray(servers)) return [];
    return servers.flatMap((value) => {
      const entry = value as Partial<StoryServerEntry> | null;
      if (!entry || typeof entry.host !== "string" || !entry.host.trim())
        return [];
      return [
        {
          host: entry.host.trim(),
          ...(typeof entry.sshConfig === "string"
            ? { sshConfig: entry.sshConfig }
            : {}),
          ...(typeof entry.name === "string" ? { name: entry.name } : {}),
          ...(typeof entry.id === "string" && /^[a-z0-9]{12}$/.test(entry.id)
            ? { id: entry.id }
            : {}),
          ...(typeof entry.command === "string"
            ? { command: entry.command }
            : {}),
        },
      ];
    });
  } catch {
    return [];
  }
}
