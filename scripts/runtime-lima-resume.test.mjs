import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const script = resolve("packages/desktop/resources/runtime/macos/scripts/blame-lima-runtime.sh");
const supported = process.platform !== "win32";

// An instance whose create was cut off: Lima lists it, stopped, with no disk.
// `start` downloads the image (here: writes the disk) and boots it.
const fakeLimactl = String.raw`#!/bin/sh
state="$LIMA_HOME/BlameRuntime"
printf '%s\n' "$*" >>"$LIMA_HOME/calls"
case "$1" in
  --version) echo "limactl version 2.2.1" ;;
  list)
    [ -d "$state" ] || exit 0
    if [ -f "$state/running" ]; then
      printf '{"name":"BlameRuntime","status":"Running"}\n'
    else
      printf '{"name":"BlameRuntime","status":"Stopped"}\n'
    fi
    ;;
  start)
    touch "$state/disk" "$state/running"
    ;;
  shell) exit 0 ;;
esac
`;

async function fixture({ disk }) {
  const root = await mkdtemp(join(tmpdir(), "blame-lima-resume-"));
  const bin = join(root, "bin");
  const lima = join(root, "lima");
  await mkdir(bin);
  await mkdir(join(lima, "BlameRuntime"), { recursive: true });
  if (disk) await writeFile(join(lima, "BlameRuntime", "disk"), "");
  for (const [name, body] of [
    ["limactl", fakeLimactl],
    // No network in tests: the download size is unknown.
    ["curl", "#!/bin/sh\nexit 7\n"],
    // shlock is macOS-only; the lock itself is not under test.
    ["shlock", "#!/bin/sh\nexit 0\n"],
  ]) {
    await writeFile(join(bin, name), body);
    await chmod(join(bin, name), 0o755);
  }
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    LIMA_HOME: lima,
    BLAME_LIMA_BIN: join(bin, "limactl"),
  };
  return { root, lima, env };
}

function runScript(env, command) {
  const child = spawn("sh", [script, command], { env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
  return new Promise((done) =>
    child.once("exit", (status) => {
      clearTimeout(timer);
      done({ status, stdout, stderr });
    }),
  );
}

async function calls(lima) {
  return (await readFile(join(lima, "calls"), "utf8")).trim().split("\n");
}

test("an instance left without a disk by an interrupted install reads as not installed", { skip: !supported }, async () => {
  const runtime = await fixture({ disk: false });
  try {
    const result = await runScript(runtime.env, "status");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).status, "missing");
  } finally {
    await rm(runtime.root, { recursive: true, force: true });
  }
});

test("a stopped instance with its disk reads as installed and stopped", { skip: !supported }, async () => {
  const runtime = await fixture({ disk: true });
  try {
    const result = await runScript(runtime.env, "status");
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, "repairable");
    assert.ok(report.checks.some((check) => check.name === "vm" && check.status === "unavailable"));
  } finally {
    await rm(runtime.root, { recursive: true, force: true });
  }
});

test("ensure resumes an interrupted install with a start that downloads, never a second create", { skip: !supported }, async () => {
  const runtime = await fixture({ disk: false });
  try {
    // It stops later on the payload this checkout does not hold.
    const result = await runScript(runtime.env, "ensure");
    const made = await calls(runtime.lima);
    assert.ok(!made.some((call) => call.startsWith("create")), made.join("\n"));
    assert.ok(made.includes("start --tty=false BlameRuntime"), made.join("\n"));
    assert.match(result.stdout, /BLAME_RUNTIME_PROGRESS \{"phase":"downloading"/);
  } finally {
    await rm(runtime.root, { recursive: true, force: true });
  }
});
