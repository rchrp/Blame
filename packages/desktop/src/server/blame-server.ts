// `blame-server`: the Blame server, without a screen.
//
//   blame-server serve    listens on its socket (BLAME_SERVER_SOCKET, or
//                         ~/.local/state/blame-server/server.sock) and
//                         serves the clients that attach to it
//   blame-server attach   joins stdin and stdout to that socket: what a
//                         client runs through `ssh host blame-server attach`

import { attach, serve } from "./server-daemon.ts";

const command = process.argv[2] ?? "serve";
if (command === "serve")
  serve().catch((error: unknown) => {
    process.stderr.write(
      `blame-server: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  });
else if (command === "attach") attach();
else {
  process.stderr.write("usage: blame-server serve | attach\n");
  process.exit(2);
}
