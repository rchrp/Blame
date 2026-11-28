// Checks a Local Container preview on a Blame server on another computer,
// through the same calls and SSH forward the app uses: the campaign's
// Express fixture is sent to the server, a story's worktree is made there,
// its preview starts on the server's own Docker, its page answers through a
// port forwarded over SSH (as the app's preview browser reaches it), and the
// preview stops and the worktree goes.
//
//   node scripts/server-preview-check.mjs <host> [--ssh-config file]
//
// It leaves the server's other worktrees and previews alone.

import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtures, writeFixture } from "./preview-campaign/fixtures.mjs";

const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const args = process.argv.slice(2);
const host = args.find(
  (arg, index) => !arg.startsWith("--") && args[index - 1] !== "--ssh-config",
);
const configAt = args.indexOf("--ssh-config");
const config = configAt >= 0 ? args[configAt + 1] : undefined;
if (!host) {
  console.error(
    "usage: node scripts/server-preview-check.mjs <host> [--ssh-config file]",
  );
  process.exit(2);
}

const checks = [];
const check = (what, ok, detail = "") => {
  checks.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${what}${detail ? `: ${detail}` : ""}`);
  if (!ok) process.exitCode = 1;
};

function ssh(command, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "ssh",
      [
        ...(config ? ["-F", config] : []),
        "-o",
        "BatchMode=yes",
        "-T",
        host,
        command,
      ],
      {
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (data) => (out += data));
    child.stderr.on("data", (data) => (err += data));
    if (input) input.pipe(child.stdin);
    else child.stdin.end();
    child.once("exit", (code) =>
      code === 0 ? resolve(out.trim()) : reject(new Error(err || out)),
    );
  });
}

const { BlameServerClient } = await import("../src/server/server-client.ts");
const { sshDial, SshForwards } = await import("../src/server/server-dial.ts");
const target = { host, configFile: config, controlPath: "/tmp/bssh-check-%C" };
const server = new BlameServerClient({
  dial: sshDial(target),
  client: { name: "preview check", version: "1" },
  callWaitMs: 20_000,
}).start();
const forwards = new SshForwards(target);
const call = (method, input) => server.request(method, input);
const local = await mkdtemp(join(tmpdir(), "blame-preview-check-"));
let worktree;
let project;
try {
  const status = await call("server.status");
  check(
    "the server answers through SSH",
    Boolean(status.version),
    status.version,
  );

  // The fixture, made here with its lockfile, then sent to the server.
  const fixture = fixtures["express-api"];
  const made = await writeFixture(local, "express-api");
  const home = await ssh("echo $HOME");
  project = `${home}/blame-preview-check/express-api`;
  await ssh(`rm -rf ${project} && mkdir -p ${project}`);
  const tar = spawn("tar", ["-czf", "-", "-C", made, "."], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  await ssh(`tar -xzf - -C ${project}`, tar.stdout);

  const created = await call("workspace:create-worktree", {
    repositoryRoot: project,
    runtimeProfile: "local-container",
    storyId: `00000000-0000-4000-8000-${String(Date.now()).slice(-12)}`,
    storyReference: "CHK-1",
    title: "Preview check",
  });
  worktree = created.worktree;
  check(
    "a story's worktree is made on the server",
    Boolean(worktree),
    worktree,
  );
  const configurationId = fixture.runConfigurations[0].id;
  await call("workspace:prepare-project-preview", {
    worktree,
    previewManifest: fixture.manifest,
    runConfigurations: fixture.runConfigurations,
    runConfigurationId: configurationId,
    hostDependenciesChecked: true,
    runtimeProfile: "local-container",
    databaseMode: null,
  });
  const startedAt = Date.now();
  void call("workspace:control-project-preview", {
    action: "start",
    configurationId,
    worktree,
  }).catch((error) => console.log(`start: ${error.message}`));
  let state;
  while (Date.now() - startedAt < 600_000) {
    state = await call("workspace:project-preview-runtime-state", {
      worktree,
      workspaceMode: "local-container",
      visible: true,
    });
    if (
      state.lifecycle?.status === "ready" ||
      state.lifecycle?.status === "error"
    )
      break;
    await delay(2_000);
  }
  check(
    "the preview starts on the server's Docker",
    state?.lifecycle?.status === "ready",
    `${((Date.now() - startedAt) / 1000).toFixed(0)} s, ${JSON.stringify(state?.lifecycle?.failure ?? state?.lifecycle?.phase)}`,
  );

  // What the app's preview browser does: the grant's routes, through SSH.
  const grant = await call("workspace.localPreviewBridgeGrant", { worktree });
  const route =
    grant.routes.find((item) => item.routeId === grant.primaryRouteId) ??
    grant.routes[0];
  const remote = new URL(route.providerUrl);
  const port = await forwards.forward(Number(remote.port));
  const response = await fetch(
    new URL(fixture.page.path, `http://127.0.0.1:${port}`),
  );
  const body = await response.text();
  check(
    "its page answers through an SSH forward",
    response.status === 200 && body.includes(fixture.page.includes),
    `localhost:${route.logicalPort} on the server → 127.0.0.1:${port} here, ${response.status}`,
  );

  const stopped = await call("workspace:control-project-preview", {
    action: "stop",
    worktree,
  });
  check(
    "the preview stops",
    stopped.desiredStatus === "stopped",
    stopped.lifecycle?.phase,
  );
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (worktree)
    await call("workspace:remove-worktree", {
      repositoryRoot: project,
      worktree,
      workspaceMode: "local-container",
    })
      .then((removed) =>
        check("the worktree and its containers go", removed === true),
      )
      .catch((error) =>
        check("the worktree and its containers go", false, error.message),
      );
  await ssh("rm -rf ~/blame-preview-check").catch(() => undefined);
  server.close();
  await rm(local, { recursive: true, force: true });
  console.log(`checks: ${checks.filter(Boolean).length}/${checks.length}`);
  process.exit(process.exitCode ?? 0);
}
