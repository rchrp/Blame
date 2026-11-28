// Where a Blame server keeps its socket and its data on its computer. The
// socket's folder is the user's own (0700) and the socket 0600: only the
// user who runs the server connects, as on SSH. Its path stays short, since
// a Unix socket path is limited to about a hundred bytes.

import { homedir } from "node:os";
import { join } from "node:path";

export type ServerPaths = {
  /** The folder of the socket and the server's lock. */
  stateDirectory: string;
  socket: string;
  /** The engine's sessions, the stories' ledger, the server's log and secrets. */
  dataDirectory: string;
  log: string;
  /** What the person sets: the ingress, for now (ingress/ingress-config.ts). */
  configFile: string;
};

export function serverPaths(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): ServerPaths {
  const stateDirectory =
    env.BLAME_SERVER_STATE_DIR?.trim() ||
    join(
      env.XDG_STATE_HOME?.trim() || join(home, ".local", "state"),
      "blame-server",
    );
  const dataDirectory =
    env.BLAME_SERVER_DATA_DIR?.trim() ||
    join(
      env.XDG_DATA_HOME?.trim() || join(home, ".local", "share"),
      "blame-server",
    );
  return {
    stateDirectory,
    socket:
      env.BLAME_SERVER_SOCKET?.trim() || join(stateDirectory, "server.sock"),
    dataDirectory,
    log: join(dataDirectory, "server.log"),
    configFile:
      env.BLAME_SERVER_CONFIG?.trim() ||
      join(
        env.XDG_CONFIG_HOME?.trim() || join(home, ".config"),
        "blame-server",
        "config.json",
      ),
  };
}
