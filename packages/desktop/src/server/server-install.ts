// Installs or updates the Blame server on a Linux computer over SSH
// (~/Documents/Blame-server/DESIGN.md, "Installation sur un VPS"), for
// `scripts/install-server.mjs` and for the app's "Add a server" window:
//
// 1. checks the server: Linux, Node 24+ (on the PATH or a version
//    manager's: nvm, fnm, Volta, asdf, mise), npm, git, systemd for the
//    user; Docker and Compose are noted (Local Container previews need
//    them), and so are lingering and a Chrome for the agent's DevTools;
//    what is missing comes with its commands, which `setupServer` runs
//    there with sudo when sudo asks for no password;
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
import { posix } from "node:path";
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
  | "distro"
  | "node"
  | "nodePath"
  | "nodeError"
  | "npm"
  | "git"
  | "systemd"
  | "linger"
  | "docker"
  | "dockerCli"
  | "compose"
  | "chrome"
  | "installed"
  | "sudo"
  | "pm",
  string
>;

export type ServerFixId = "node" | "git" | "docker" | "linger" | "chrome";

/** Something missing on the server, and the commands that set it up there. */
export type ServerFix = { id: ServerFixId; label: string; command: string };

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
  /** What can be set up there, in order. */
  fixes: ServerFix[];
  /** Whether `setupServer` can run them: root, or sudo with no password. */
  canFix: boolean;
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

// What the server has, as one line per check. Node is the newest that
// starts among the PATH's and the version managers': a non-interactive SSH
// command and a systemd service see no nvm.
const preflight = `set +e
echo "arch=$(uname -m)"
echo "os=$(uname -s)"
echo "distro=$(. /etc/os-release 2>/dev/null && echo "$ID")"
best=""; bestMajor=0; bestVersion=""; broken=""
for candidate in "$(command -v node 2>/dev/null)" /usr/bin/node /usr/local/bin/node \
  "$HOME"/.nvm/versions/node/*/bin/node \
  "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node \
  "$HOME"/.fnm/node-versions/*/installation/bin/node \
  "$HOME"/.volta/tools/image/node/*/bin/node \
  "$HOME"/.asdf/installs/nodejs/*/bin/node \
  "$HOME"/.local/share/mise/installs/node/*/bin/node; do
  [ -n "$candidate" ] && [ -x "$candidate" ] || continue
  out=$("$candidate" -p process.versions.node 2>&1)
  case "$out" in
    [0-9]*.*.*)
      major=\${out%%.*}
      if [ "$major" -gt "$bestMajor" ]; then best="$candidate"; bestMajor="$major"; bestVersion="$out"; fi ;;
    *) [ -n "$broken" ] || broken=$(printf '%s' "$out" | head -1) ;;
  esac
done
echo "node=$bestVersion"
echo "nodePath=$best"
echo "nodeError=$broken"
echo "npm=$([ -n "$best" ] && PATH="$(dirname "$best"):$PATH" npm --version 2>/dev/null)"
echo "git=$(git --version 2>/dev/null)"
echo "systemd=$(systemctl --user is-system-running 2>/dev/null)"
echo "linger=$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)"
echo "docker=$(docker version --format '{{.Server.Version}}' 2>/dev/null)"
echo "dockerCli=$(command -v docker 2>/dev/null)"
echo "compose=$(docker compose version --short 2>/dev/null)"
echo "chrome=$(command -v chromium chromium-browser google-chrome google-chrome-stable 2>/dev/null | head -1)"
echo "installed=$(cat ~/.local/lib/blame-server/current/version 2>/dev/null)"
if [ "$(id -u)" = 0 ]; then echo "sudo=root"
elif sudo -n true 2>/dev/null; then echo "sudo=yes"
elif command -v sudo >/dev/null 2>&1; then echo "sudo=password"
else echo "sudo=none"; fi
if command -v apt-get >/dev/null 2>&1; then echo "pm=apt"
elif command -v dnf >/dev/null 2>&1; then echo "pm=dnf"
else echo "pm="; fi`;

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
  return readCheck(await ssh(target, preflight));
}

/** The check, from the preflight's lines. */
export function readCheck(output: string): ServerCheck {
  const facts = Object.fromEntries(
    output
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
  const node = Number(facts.node?.split(".")[0] ?? 0) >= 24;
  if (!node)
    problems.push(
      facts.node
        ? `It needs Node.js 24 or later (found ${facts.node}).`
        : facts.nodeError
          ? `Its Node.js does not start: ${facts.nodeError}`
          : "It needs Node.js 24 or later.",
    );
  else if (!facts.npm) problems.push("It needs npm, which comes with Node.js.");
  if (!facts.git) problems.push("It needs git.");
  if (!facts.systemd)
    problems.push("It needs systemd for its user (`systemctl --user`).");
  const notes: string[] = [];
  const docker = Boolean(facts.docker && facts.compose);
  if (!docker)
    notes.push(
      facts.dockerCli && !facts.docker
        ? "Docker is there, but this user cannot reach it: it needs the docker group."
        : "Docker and Docker Compose are needed for Local Container previews.",
    );
  const linger = facts.linger === "yes";
  if (!linger) notes.push("The server stops when you log out of it.");
  if (!facts.chrome)
    notes.push("The agent's DevTools need Chromium or Chrome there.");
  const fixes = fixesFor(facts, arch, {
    node: !node || !facts.npm,
    git: !facts.git,
    docker: !docker,
    linger: !linger,
    chrome: !facts.chrome,
  });
  return {
    facts,
    arch,
    problems,
    notes,
    installed: facts.installed || undefined,
    fixes,
    canFix: facts.sudo === "root" || facts.sudo === "yes",
  };
}

// The commands that set up what is missing, for apt (Debian, Ubuntu) or
// dnf (Fedora, RHEL); Docker's own script and lingering work on either.
function fixesFor(
  facts: ServerFacts,
  arch: "arm64" | "x64" | undefined,
  missing: Record<ServerFixId, boolean>,
): ServerFix[] {
  if (facts.os !== "Linux" || !arch) return [];
  const sudo = facts.sudo === "root" ? "" : "sudo ";
  const install = (packages: string) =>
    facts.pm === "apt"
      ? `${sudo}env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 install -y -q ${packages}`
      : `${sudo}dnf install -y -q ${packages}`;
  const fixes: ServerFix[] = [];
  const pm = facts.pm === "apt" || facts.pm === "dnf";
  if (missing.node && pm)
    fixes.push({
      id: "node",
      label: "Node.js 24, from NodeSource",
      command:
        facts.pm === "apt"
          ? [
              install("ca-certificates curl"),
              `curl -fsSL https://deb.nodesource.com/setup_24.x | ${sudo}bash -`,
              install("nodejs libatomic1"),
            ].join("\n")
          : [
              `curl -fsSL https://rpm.nodesource.com/setup_24.x | ${sudo}bash -`,
              install("nodejs"),
            ].join("\n"),
    });
  if (missing.git && pm)
    fixes.push({ id: "git", label: "git", command: install("git") });
  if (missing.docker)
    fixes.push({
      id: "docker",
      label: "Docker, with this user in its group",
      command: [
        `command -v docker >/dev/null || curl -fsSL https://get.docker.com | ${sudo}sh`,
        ...(facts.sudo === "root"
          ? []
          : [
              `${sudo}usermod -aG docker "$(id -un)"`,
              // The user's services keep the groups of their start.
              `${sudo}systemctl restart "user@$(id -u).service"`,
            ]),
      ].join("\n"),
    });
  if (missing.linger)
    fixes.push({
      id: "linger",
      label: "Keep it running after you log out",
      command: `${sudo}loginctl enable-linger "$(id -un)"`,
    });
  const chrome =
    arch === "x64"
      ? facts.pm === "apt"
        ? [
            "curl -fsSLo /tmp/blame-google-chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb",
            install("/tmp/blame-google-chrome.deb"),
            "rm -f /tmp/blame-google-chrome.deb",
          ].join("\n")
        : facts.pm === "dnf"
          ? install(
              "https://dl.google.com/linux/direct/google-chrome-stable_current_x86_64.rpm",
            )
          : undefined
      : // Ubuntu's Chromium is a snap, which a service cannot run.
        facts.distro === "debian" || facts.pm === "dnf"
        ? install("chromium")
        : undefined;
  if (missing.chrome && chrome)
    fixes.push({
      id: "chrome",
      label: arch === "x64" ? "Google Chrome" : "Chromium",
      command: chrome,
    });
  return fixes;
}

/** The commands of the fixes, as one script. */
export function setupScript(check: ServerCheck, only?: ServerFixId[]) {
  const fixes = check.fixes.filter((fix) => !only || only.includes(fix.id));
  const sudo = check.facts.sudo === "root" ? "" : "sudo ";
  return [
    "set -e",
    ...(check.facts.pm === "apt" && fixes.some((fix) => fix.id !== "linger")
      ? [`${sudo}apt-get -o DPkg::Lock::Timeout=300 update -q`]
      : []),
    ...fixes.flatMap((fix) => [`echo "==> ${fix.label}"`, fix.command]),
  ].join("\n");
}

/**
 * Sets up what the server lacks (`only` those), with sudo, and checks it
 * again. Throws when sudo asks for a password: the person runs
 * `setupScript` there.
 */
export async function setupServer(
  target: InstallTarget,
  options: { only?: ServerFixId[]; progress?(text: string): void } = {},
) {
  const check = await checkServer(target);
  const script = setupScript(check, options.only);
  if (!check.fixes.length) return check;
  if (!check.canFix)
    throw new Error(
      `sudo asks for a password on ${target.host}: run these commands there yourself, then check again.\n${script}`,
    );
  await ssh(target, script, { onOutput: options.progress });
  return checkServer(target);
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
  // The Node.js the check found, a version manager's included.
  const nodePath = check.facts.nodePath;
  const withNode = nodePath
    ? `export PATH=${quote(posix.dirname(nodePath))}:"$PATH"; `
    : "";
  say("Installing its npm packages on the server…\n");
  await ssh(
    target,
    `${withNode}cd ${dir}/lib && npm install --omit=dev --legacy-peer-deps --no-audit --no-fund --loglevel=error`,
    { onOutput: say },
  );
  say("Starting it…\n");
  await ssh(
    target,
    `set -e
${nodePath ? `printf '%s\\n' ${quote(nodePath)} > ${home}/node` : `rm -f ${home}/node`}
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

/** A word for the shell, as is. */
function quote(value: string) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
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
