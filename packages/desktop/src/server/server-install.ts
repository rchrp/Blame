// Installs or updates the Blame server on a Linux computer over SSH
// (~/Documents/Blame-server/DESIGN.md, "Installation sur un VPS"), for
// `scripts/install-server.mjs` and for the app's "Add a server" window:
//
// 1. checks the server: Linux, Node 24+, npm, git, systemd for the user;
//    Docker and Compose are noted (Local Container previews need them);
// 2. sends the package for its architecture through SSH's stdin and
//    installs its npm packages there;
// 3. points ~/.local/lib/blame-server/current at it, ~/.local/bin/
//    blame-server at its launcher, and runs it as the systemd user service
//    blame-server;
// 4. checks that `ssh host blame-server attach` answers with that version.
//
// The person's own SSH and keys are used; nothing is asked on the server.
// An update waits for no agent turn to run unless forced: the server's
// turns would end as interrupted when it restarts. The previous version is
// kept.

import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import type { Readable } from "node:stream";
import { BlameServerClient } from "./server-client.ts";
import { sshDial } from "./server-dial.ts";

export type InstallTarget = {
  /** A host as the person's SSH config names it. */
  host: string;
  /** An `ssh -F` config file (a throwaway VM's, in tests). */
  configFile?: string;
};

export type ServerFacts = Record<
  | "arch"
  | "os"
  | "node"
  | "npm"
  | "git"
  | "systemd"
  | "linger"
  | "docker"
  | "compose"
  | "chrome"
  | "installed",
  string
>;

export type ServerCheck = {
  facts: ServerFacts;
  /** The package's architecture, when the server has one Blame builds. */
  arch: "arm64" | "x64" | undefined;
  /** What stops the Blame server from running there, each with its fix. */
  problems: string[];
  /** What it runs without, less well. */
  notes: string[];
  /** The version installed there, if any. */
  installed: string | undefined;
};

const unit = `[Unit]
Description=Blame server
After=network-online.target

[Service]
ExecStart=%h/.local/bin/blame-server serve
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;

// What the server has, as one line per check.
const preflight = `set +e
echo "arch=$(uname -m)"
echo "os=$(uname -s)"
echo "node=$(node -p process.versions.node 2>/dev/null)"
echo "npm=$(npm --version 2>/dev/null)"
echo "git=$(git --version 2>/dev/null)"
echo "systemd=$(systemctl --user is-system-running 2>/dev/null)"
echo "linger=$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)"
echo "docker=$(docker version --format '{{.Server.Version}}' 2>/dev/null)"
echo "compose=$(docker compose version --short 2>/dev/null)"
echo "chrome=$(command -v chromium chromium-browser google-chrome google-chrome-stable 2>/dev/null | head -1)"
echo "installed=$(cat ~/.local/lib/blame-server/current/version 2>/dev/null)"`;

/** One command on the server, through the person's SSH, never asking anything. */
export function ssh(
  target: InstallTarget,
  command: string,
  options: { input?: Readable; onOutput?(text: string): void } = {},
) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(
      "ssh",
      [
        ...(target.configFile ? ["-F", target.configFile] : []),
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=15",
        "-T",
        target.host,
        command,
      ],
      { stdio: [options.input ? "pipe" : "ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout!.on("data", (chunk) => {
      stdout += String(chunk);
      options.onOutput?.(String(chunk));
    });
    child.stderr!.on("data", (chunk) => {
      stderr += String(chunk);
      options.onOutput?.(String(chunk));
    });
    if (options.input) options.input.pipe(child.stdin!);
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0
        ? resolve(stdout)
        : reject(
            new Error(
              `ssh ${target.host} failed (${code}): ${(stderr || stdout).trim().slice(-2000)}`,
            ),
          ),
    );
  });
}

/** What the server has, and what it lacks to run the Blame server. */
export async function checkServer(target: InstallTarget): Promise<ServerCheck> {
  const facts = Object.fromEntries(
    (await ssh(target, preflight))
      .trim()
      .split("\n")
      .map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at), line.slice(at + 1).trim()];
      }),
  ) as ServerFacts;
  const problems: string[] = [];
  if (facts.os !== "Linux")
    problems.push(`It runs ${facts.os || "an unknown system"}, not Linux.`);
  const arch = (
    { aarch64: "arm64", arm64: "arm64", x86_64: "x64" } as const
  )[facts.arch as "aarch64" | "arm64" | "x86_64"];
  if (!arch)
    problems.push(`Its architecture ${facts.arch} has no Blame engine.`);
  if (!facts.node || Number(facts.node.split(".")[0]) < 24)
    problems.push(
      `It needs Node.js 24 or later (found ${facts.node || "none"}): see nodejs.org/en/download.`,
    );
  if (!facts.npm) problems.push("It needs npm, which comes with Node.js.");
  if (!facts.git) problems.push("It needs git: `sudo apt install git`.");
  if (!facts.systemd)
    problems.push("It needs systemd for its user (`systemctl --user`).");
  const notes: string[] = [];
  if (!facts.docker || !facts.compose)
    notes.push(
      "Docker and Docker Compose, reachable by this user, are needed for Local Container previews.",
    );
  if (facts.linger !== "yes")
    notes.push(
      "The server stops when you log out: run `sudo loginctl enable-linger $USER` there once.",
    );
  if (!facts.chrome)
    notes.push(
      "The agent's DevTools need Chromium or Chrome there (or BLAME_HEADLESS_CHROME).",
    );
  return {
    facts,
    arch,
    problems,
    notes,
    installed: facts.installed || undefined,
  };
}

/**
 * Installs the package (a `blame-server-<version>-linux-<arch>.tar.gz`) on
 * the server and starts it, unless that version already runs there.
 */
export async function installServer(
  target: InstallTarget,
  archive: { path: string; version: string },
  options: {
    force?: boolean;
    /** Each step, and npm's output, as it goes. */
    progress?(text: string): void;
  } = {},
) {
  const say = options.progress ?? (() => undefined);
  const check = await checkServer(target);
  if (check.problems.length)
    throw new Error(
      `${target.host} cannot run the Blame server: ${check.problems.join(" ")}`,
    );
  if (check.installed === archive.version && !options.force)
    return { version: archive.version, notes: check.notes, installed: false };
  if (check.installed && !options.force) {
    say("Waiting for the agents that run there…\n");
    await waitForIdleAgents(target);
  }
  const home = "~/.local/lib/blame-server";
  const dir = `${home}/versions/${archive.version}`;
  say(`Sending ${archive.version}…\n`);
  await ssh(
    target,
    `rm -rf ${dir} && mkdir -p ${dir} && tar -xzf - -C ${dir}`,
    { input: createReadStream(archive.path) },
  );
  say("Installing its npm packages on the server…\n");
  await ssh(
    target,
    `cd ${dir}/lib && npm install --omit=dev --legacy-peer-deps --no-audit --no-fund --loglevel=error`,
    { onOutput: say },
  );
  say("Starting it…\n");
  await ssh(
    target,
    `set -e
ln -sfn ${dir} ${home}/current.next && mv -T ${home}/current.next ${home}/current
mkdir -p ~/.local/bin ~/.config/systemd/user
ln -sfn ${home}/current/bin/blame-server ~/.local/bin/blame-server
cat > ~/.config/systemd/user/blame-server.service <<'UNIT'
${unit}UNIT
systemctl --user daemon-reload
systemctl --user enable blame-server >/dev/null 2>&1
systemctl --user restart blame-server`,
  );
  const answered = await answeringVersion(target);
  if (answered !== archive.version)
    throw new Error(
      `The server answers ${answered ?? "nothing"}, not ${archive.version}: see \`journalctl --user -u blame-server\` there.`,
    );
  return { version: archive.version, notes: check.notes, installed: true };
}

// An update restarts the server: running turns would end as interrupted.
async function waitForIdleAgents(target: InstallTarget) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const running = await serverCall<string[]>(target, "engine.call", {
      method: "running",
    }).catch(() => []);
    if (!running?.length) return;
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  throw new Error(
    "Agents still run on the server after 10 minutes: try again later.",
  );
}

async function answeringVersion(target: InstallTarget) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const status = await serverCall<{ version?: string }>(
      target,
      "server.status",
    ).catch(() => undefined);
    if (status?.version) return status.version;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  return undefined;
}

/** One call to the server through `ssh host blame-server attach`. */
async function serverCall<Result>(
  target: InstallTarget,
  method: string,
  input?: unknown,
) {
  const client = new BlameServerClient({
    dial: sshDial({
      host: target.host,
      configFile: target.configFile,
      controlPath: "/tmp/bssh-install-%C",
    }),
    client: { name: "Blame installer", version: "1" },
    callWaitMs: 8_000,
  }).start();
  try {
    return await client.request<Result>(method, input);
  } finally {
    client.close();
  }
}
