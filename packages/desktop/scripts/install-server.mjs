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

import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { fileURLToPath } from "node:url";
import { packageServer } from "./server-package.mjs";

const usage =
  "usage: node scripts/install-server.mjs <host> [--ssh-config file] [--force]";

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

function ssh(target, command, { input, inherit = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "ssh",
      [
        ...(target.config ? ["-F", target.config] : []),
        "-o",
        "BatchMode=yes",
        "-T",
        target.host,
        command,
      ],
      {
        stdio: [
          input ? "pipe" : "ignore",
          inherit ? "inherit" : "pipe",
          inherit ? "inherit" : "pipe",
        ],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => (stdout += chunk));
    child.stderr?.on("data", (chunk) => (stderr += chunk));
    if (input) input.pipe(child.stdin);
    child.once("error", reject);
    child.once("exit", (code) =>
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

async function install(target, { force }) {
  console.log(`Checking ${target.host}…`);
  const facts = Object.fromEntries(
    (await ssh(target, preflight))
      .trim()
      .split("\n")
      .map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at), line.slice(at + 1).trim()];
      }),
  );
  const problems = [];
  if (facts.os !== "Linux")
    problems.push(`it runs ${facts.os || "an unknown system"}, not Linux`);
  const arch = { aarch64: "arm64", arm64: "arm64", x86_64: "x64" }[facts.arch];
  if (!arch)
    problems.push(`its architecture ${facts.arch} has no Blame engine`);
  if (!facts.node || Number(facts.node.split(".")[0]) < 24)
    problems.push(
      `it needs Node.js 24 or later (found ${facts.node || "none"})`,
    );
  if (!facts.npm) problems.push("it needs npm");
  if (!facts.git) problems.push("it needs git");
  if (!facts.systemd)
    problems.push("it needs systemd for its user (systemctl --user)");
  if (problems.length)
    throw new Error(
      `${target.host} cannot run the Blame server: ${problems.join("; ")}.`,
    );
  const notes = [];
  if (!facts.docker || !facts.compose)
    notes.push(
      "Docker and Docker Compose, reachable by this user, are needed for Local Container previews",
    );
  if (facts.linger !== "yes")
    notes.push(
      `the server stops when you log out: run \`sudo loginctl enable-linger $USER\` there once`,
    );
  if (!facts.chrome)
    notes.push(
      "the agent's DevTools need Chromium or Chrome there (or BLAME_HEADLESS_CHROME)",
    );

  const built = await packageServer({ arch });
  if (facts.installed === built.version && !force) {
    console.log(`${target.host} already runs ${built.version}.`);
    return { version: built.version, notes };
  }
  if (facts.installed && !force) await waitForIdleAgents(target);

  const home = "~/.local/lib/blame-server";
  const dir = `${home}/versions/${built.version}`;
  console.log(`Sending ${built.version}…`);
  await ssh(
    target,
    `rm -rf ${dir} && mkdir -p ${dir} && tar -xzf - -C ${dir}`,
    {
      input: createReadStream(built.archive),
    },
  );
  console.log("Installing its npm packages on the server…");
  await ssh(
    target,
    `cd ${dir}/lib && npm install --omit=dev --legacy-peer-deps --no-audit --no-fund --loglevel=error`,
    {
      inherit: true,
    },
  );
  console.log("Starting it…");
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
  if (answered !== built.version)
    throw new Error(
      `The server answers ${answered ?? "nothing"}, not ${built.version}: see \`journalctl --user -u blame-server\` there.`,
    );
  return { version: built.version, notes };
}

// An update restarts the server: running turns would end as interrupted.
async function waitForIdleAgents(target) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const running = await serverCall(target, "engine.call", {
      method: "running",
    }).catch(() => []);
    if (!running?.length) return;
    if (attempt === 0)
      console.log(
        `Waiting for ${running.length} running agent turn(s) to end (or use --force)…`,
      );
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  throw new Error(
    "Agents still run on the server after 10 minutes: try again later, or use --force.",
  );
}

async function answeringVersion(target) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const status = await serverCall(target, "server.status").catch(
      () => undefined,
    );
    if (status?.version) return status.version;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  return undefined;
}

// One call to the server through `ssh host blame-server attach`.
async function serverCall(target, method, input) {
  const { BlameServerClient } = await import("../src/server/server-client.ts");
  const { sshDial } = await import("../src/server/server-dial.ts");
  const client = new BlameServerClient({
    dial: sshDial({
      host: target.host,
      configFile: target.config,
      controlPath: "/tmp/bssh-install-%C",
    }),
    client: { name: "Blame installer", version: "1" },
    callWaitMs: 8_000,
  }).start();
  try {
    return await client.request(method, input);
  } finally {
    client.close();
  }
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
    config: configAt >= 0 ? args[configAt + 1] : undefined,
  };
  try {
    const { version, notes } = await install(target, {
      force: args.includes("--force"),
    });
    console.log(`The Blame server ${version} runs on ${host}.`);
    for (const note of notes) console.log(`Note: ${note}.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
