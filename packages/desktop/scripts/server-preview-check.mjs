// Checks a Local Container preview on a Blame server on another computer,
// through the same calls and SSH forward the app uses: the campaign's
// Express fixture is sent to the server, a story's worktree is made there,
// its preview starts on the server's own Docker, its page answers through a
// port forwarded over SSH (as the app's preview browser reaches it), and the
// preview stops and the worktree goes.
//
//   node scripts/server-preview-check.mjs <host> [--ssh-config file]
//     [--ingress [--hold seconds --link-file path]]
//
// --ingress also turns the server's ingress on for the check (in its
// config, then restarts it, and restores both at the end) and loads the
// story's page at its own address, `<service>--<story>--<project>.localhost`,
// through the ingress's socket forwarded over SSH: refused without its
// capability, opened once by its link, then by the cookie it gives. With
// --hold, a fresh link for a browser is written to --link-file and the
// preview stays up that long.
//
// It leaves the server's other worktrees and previews alone.

import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fixtures, writeFixture } from "./preview-campaign/fixtures.mjs";

const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const args = process.argv.slice(2);
const valued = ["--ssh-config", "--hold", "--link-file"];
const host = args.find(
  (arg, index) => !arg.startsWith("--") && !valued.includes(args[index - 1]),
);
const option = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const config = option("--ssh-config");
const ingressMode = args.includes("--ingress");
const holdSeconds = Number(option("--hold") ?? 0);
const linkFile = option("--link-file");
if (!host) {
  console.error(
    "usage: node scripts/server-preview-check.mjs <host> [--ssh-config file] [--ingress [--hold seconds --link-file path]]",
  );
  process.exit(2);
}

const streamOf = (text) => Readable.from([text]);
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

// A request to the ingress for one of its hostnames, through a forward.
function atHostname(port, hostname, path, options = {}) {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: options.method ?? "GET",
        headers: { host: `${hostname}:${port}`, ...options.headers },
      },
      (answer) => {
        let body = "";
        answer.on("data", (chunk) => (body += chunk));
        answer.on("end", () =>
          resolve({ status: answer.statusCode, headers: answer.headers, body }),
        );
      },
    );
    outgoing.once("error", reject);
    outgoing.end(options.body);
  });
}

// The ingress on for the check: in the server's config, which is put back.
const serverConfig = "~/.config/blame-server/config.json";
let savedConfig;
if (ingressMode) {
  savedConfig = await ssh(`cat ${serverConfig} 2>/dev/null || echo __none__`);
  const current = savedConfig === "__none__" ? {} : JSON.parse(savedConfig);
  await ssh(
    `mkdir -p ~/.config/blame-server && cat > ${serverConfig} && systemctl --user restart blame-server`,
    streamOf(JSON.stringify({ ...current, ingress: { enabled: true } })),
  );
}

const { BlameServerClient } = await import("../src/server/server-client.ts");
const { sshDial, SshForwards } = await import("../src/server/server-dial.ts");
const { ingressOpenUrl } =
  await import("../src/server/ingress/ingress-proxy.ts");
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
    startsNext: true,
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

  if (ingressMode) {
    const access = await call("server.ingressAccess", { worktree });
    const entry =
      access.routes.find((item) => item.primary) ?? access.routes[0];
    check(
      "the ingress gives the story's page an address of its own",
      /^[a-z0-9-]+--chk-1-preview-check--express-api\.localhost$/.test(
        entry?.hostname ?? "",
      ),
      entry?.hostname,
    );
    const ingressPort = await forwards.forward(access.socket);
    const stranger = await atHostname(
      ingressPort,
      entry.hostname,
      fixture.page.path,
    );
    check(
      "without its capability, that address is refused",
      stranger.status === 401,
      `${stranger.status} ${stranger.headers["x-blame-ingress-error"]}`,
    );
    const opened = await atHostname(
      ingressPort,
      entry.hostname,
      "/__blame/open",
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          ticket: entry.token,
          next: fixture.page.path,
        }).toString(),
      },
    );
    const cookie = String(opened.headers["set-cookie"]?.[0] ?? "").split(
      ";",
    )[0];
    const reused = await atHostname(
      ingressPort,
      entry.hostname,
      "/__blame/open",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticket: entry.token }),
      },
    );
    check(
      "its link opens it once, and gives the browser its cookie",
      opened.status === 303 &&
        opened.headers.location === fixture.page.path &&
        cookie.startsWith("blame_ingress=") &&
        reused.status === 401,
      `${opened.status} → ${opened.headers.location}, again ${reused.status}`,
    );
    const page = await atHostname(
      ingressPort,
      entry.hostname,
      fixture.page.path,
      {
        headers: { cookie },
      },
    );
    check(
      "its page answers at that address, through the ingress over SSH",
      page.status === 200 && page.body.includes(fixture.page.includes),
      `http://${entry.hostname}:${ingressPort}${fixture.page.path} → ${page.status}`,
    );
    if (holdSeconds > 0 && linkFile) {
      const fresh = await call("server.ingressAccess", { worktree });
      const link = fresh.routes.find((item) => item.routeId === entry.routeId);
      await writeFile(
        linkFile,
        `${ingressOpenUrl({ scheme: "http", hostname: link.hostname, port: ingressPort, token: link.token, next: fixture.page.path })}\n`,
      );
      console.log(`HOLD ${holdSeconds} s: a link is in ${linkFile}`);
      await delay(holdSeconds * 1000);
    }
  }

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
  if (ingressMode)
    await ssh(
      savedConfig === "__none__"
        ? `rm -f ${serverConfig} && systemctl --user restart blame-server`
        : `cat > ${serverConfig} && systemctl --user restart blame-server`,
      savedConfig === "__none__" ? undefined : streamOf(savedConfig),
    ).catch((error) =>
      console.log(`could not put the config back: ${error.message}`),
    );
  await rm(local, { recursive: true, force: true });
  console.log(`checks: ${checks.filter(Boolean).length}/${checks.length}`);
  process.exit(process.exitCode ?? 0);
}
