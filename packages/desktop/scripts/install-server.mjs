// Installs or updates the Blame server on a Linux computer over SSH, from
// this checkout (docs: ~/Documents/Blame-server/DESIGN.md, "Installation
// sur un VPS"):
//
//   node scripts/install-server.mjs <host> [--ssh-config file] [--force]
//
// 1. checks the server: Linux, Node 24+, npm, git, systemd for the user;
//    Docker and Compose are reported (Local Container previews need them);
// 2. builds the package for its architecture (server-package.mjs), sends it
//    through SSH's stdin, installs its npm packages there;
// 3. points ~/.local/lib/blame-server/current at it, ~/.local/bin/blame-server
//    at its launcher, and runs it as the systemd user service blame-server;
// 4. checks that `ssh host blame-server attach` answers with that version.
//
// The user's own SSH and keys are used; nothing is asked on the server. An
// update waits for no agent turn to run unless --force: the server's turns
// would end as interrupted when it restarts. The previous version is kept.

import { fileURLToPath } from "node:url";
import { packageServer } from "./server-package.mjs";

const usage =
  "usage: node scripts/install-server.mjs <host> [--ssh-config file] [--force]";

// The steps are in src/server/server-install.ts, which the app's "Add a
// server" window runs too; this builds the package from this checkout.
async function install(target, { force }) {
  const { checkServer, installServer } = await import(
    "../src/server/server-install.ts"
  );
  console.log(`Checking ${target.host}…`);
  const check = await checkServer(target);
  if (check.problems.length)
    throw new Error(
      `${target.host} cannot run the Blame server: ${check.problems.join(" ")}`,
    );
  const built = await packageServer({ arch: check.arch });
  const result = await installServer(
    target,
    { path: built.archive, version: built.version },
    { force, progress: (text) => process.stdout.write(text) },
  );
  if (!result.installed) console.log(`${target.host} already runs ${built.version}.`);
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const host = args.find(
    (arg, index) => !arg.startsWith("--") && args[index - 1] !== "--ssh-config",
  );
  if (!host) {
    console.error(usage);
    process.exit(2);
  }
  const configAt = args.indexOf("--ssh-config");
  const target = {
    host,
    configFile: configAt >= 0 ? args[configAt + 1] : undefined,
  };
  try {
    const { version, notes } = await install(target, {
      force: args.includes("--force"),
    });
    console.log(`The Blame server ${version} runs on ${host}.`);
    for (const note of notes) console.log(`Note: ${note}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
