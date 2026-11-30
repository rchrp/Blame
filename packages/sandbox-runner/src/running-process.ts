import { readFile } from "node:fs/promises";

/**
 * Whether a PID kept in a file is still the process it was written for, as
 * its arguments say. A sandbox woken from its snapshot keeps its files, not
 * its processes: by then the PID may be another's, which must neither be
 * taken for it nor be stopped.
 */
export async function isRunning(
  pid: number,
  itsArguments: (args: string[]) => boolean,
  commandLine: (pid: number) => Promise<string> = (id) =>
    readFile(`/proc/${id}/cmdline`, "utf8"),
) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  const line = await commandLine(pid).catch(() => "");
  return Boolean(line) && itsArguments(line.split("\0"));
}
