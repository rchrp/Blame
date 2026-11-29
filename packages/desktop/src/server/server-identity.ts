// The name a Blame server gives itself once: the stories an app places on
// it name it (`runnerId` = `server:<id>`), and only its engine host starts
// them. Kept in its data folder, so it outlives updates and restarts.

import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const idPattern = /^[a-z0-9]{12}$/;

export function serverIdentity(dataDirectory: string) {
  const file = join(dataDirectory, "server-id");
  try {
    const id = readFileSync(file, "utf8").trim();
    if (idPattern.test(id)) return id;
  } catch {}
  const id = [...randomBytes(12)]
    .map((byte) => "abcdefghijklmnopqrstuvwxyz0123456789"[byte % 36])
    .join("");
  writeFileSync(file, `${id}\n`, { mode: 0o600 });
  return id;
}

/** The runner a story names for this server. */
export function serverRunner(id: string) {
  return `server:${id}`;
}
