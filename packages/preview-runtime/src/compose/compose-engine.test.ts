import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import type { PreviewExecutionPlan } from "../domain/execution-plan.js";
import { ComposeEngine } from "./compose-engine.js";
import { renderCompose } from "./compose-renderer.js";
import type { LocalComposeTarget } from "./compose-target.js";
import type { CommandResult, DockerHost } from "./docker-host.js";

// A Docker host that records commands and keeps files in memory. Volumes
// live in one shared map, like the volumes of one Docker daemon.
class FakeHost implements DockerHost {
  readonly commands: string[][] = [];
  readonly files = new Map<string, string>();
  readonly volumes = new Map<string, string>();
  databaseContainer = "db-1";
  /** The images this host already has. */
  readonly images = new Set<string>();
  // One running row per service, as Docker reports it once `up` returned.
  containers: string[] = [
    "web\tFalse\trunning\t0\t",
    "db\tFalse\trunning\t0\t",
  ];

  async run(command: string, args: string[]): Promise<CommandResult> {
    this.commands.push([command, ...args]);
    if (command === "sh" && args[1]!.includes("docker inspect")) {
      return ok(this.containers.join("\n"));
    }
    if (command === "sh") {
      const names = [
        ...new Set(
          [...args[1]!.matchAll(/docker volume create .* '([^']+)'/g)].map(
            (match) => match[1]!,
          ),
        ),
      ];
      return ok(
        names
          .map((name) => {
            if (!this.volumes.has(name))
              this.volumes.set(name, `created-${this.volumes.size}`);
            return `${name}\t${this.volumes.get(name)}\n`;
          })
          .join(""),
      );
    }
    if (args[0] === "image") {
      const ids = args.slice(args.indexOf("{{.Id}}") + 1);
      const found = ids.filter((image) => this.images.has(image));
      const stdout = found.map((image) => `sha256:${image}\n`).join("");
      return found.length === ids.length
        ? ok(stdout)
        : { exitCode: 1, stdout, stderr: "No such image" };
    }
    if (args.includes("ps") && args.includes("--quiet")) {
      return ok(`${this.databaseContainer}\n`);
    }
    return ok("");
  }

  async readFile(path: string) {
    return this.files.get(path);
  }

  async writeFile(path: string, content: string) {
    this.files.set(path, content);
  }

  composeRuns() {
    return this.commands
      .filter((command) => command.includes("run"))
      .map((command) => command.at(-1));
  }
}

test("writes the Compose file once and prepares owned volumes", async () => {
  const host = new FakeHost();
  const engine = engineFor(host, "story-a");
  const rendered = renderCompose(plan(), target("story-a"));
  assert.deepEqual(await engine.prepare(rendered, owner), { changed: true });
  assert.deepEqual(await engine.prepare(rendered, owner), { changed: false });
  const volumeScript = host.commands.find(([command]) => command === "sh")!;
  assert.match(volumeScript[2]!, /chown 1001:1001 "\$\(docker volume inspect/);
  assert.match(volumeScript[2]!, /blame_node_modules_abc123/);
  assert.equal(host.files.get("/state/story-a/compose.yaml"), rendered.yaml);
});

// The script that prepares the volumes, run by a real shell against stand-ins
// of `docker`, `stat` and `id`: a host whose user is 1000, outside root.
test(
  "gives back, once, the shared caches another user filled, and never a story's own volume",
  { skip: process.platform === "win32" && "needs a POSIX shell" },
  async () => {
    const script = async (
      options: { projectUser: string; dependencyUser?: string },
      owner: { uid: number; gid: number },
    ) => {
      const host = new FakeHost();
      const rendered = renderCompose(plan(), {
        ...target("story-a"),
        ...options,
      });
      await engineFor(host, "story-a").prepare(rendered, owner);
      return host.commands.find(([command]) => command === "sh")![2]!;
    };
    const root = { uid: 0, gid: 0 };
    const rootless = await script(
      { projectUser: "0:0", dependencyUser: "1000:1000" },
      root,
    );
    const chowns = ["blame_node_modules_abc123"].map(
      (name) =>
        `run --rm --network none --user 0:0 -v ${name}:/v busybox:1.37.0 chown -R 0:0 /v`,
    );
    const filled = runVolumeScript(rootless, { owner: "100999" });
    assert.equal(filled.status, 0, filled.stderr);
    assert.deepEqual(filled.runs, chowns, "not the database's volume");
    // Given back, it belongs to the host's user: nothing more to do.
    assert.deepEqual(runVolumeScript(rootless, { owner: "1000" }).runs, []);
    // Nothing is known of its owner, or it cannot be given back.
    assert.deepEqual(runVolumeScript(rootless, { owner: "" }).runs, []);
    const refused = runVolumeScript(rootless, { owner: "100999", fail: true });
    assert.equal(refused.status, 0, "its root reads it as it is");
    assert.match(refused.stdout, /^blame_node_modules_abc123\t2026$/m);
    // A new shared volume belongs to the containers' root already; the
    // story's own goes to who it always had, such as a database's user.
    assert.deepEqual(
      runVolumeScript(rootless, { owner: "100999", missing: true }).runs,
      [
        "run --rm --network none --user 0:0 -v blame_storya_cache-postgres_data:/v busybox:1.37.0 chown 1000:1000 /v",
      ],
    );
    // Regular Docker leaves existing volumes as they are, root's included.
    for (const [options, owner] of [
      [{ projectUser: "1001:1001" }, { uid: 1001, gid: 1001 }],
      [{ projectUser: "0:0" }, root],
    ] as const)
      assert.deepEqual(
        runVolumeScript(await script(options, owner), { owner: "100999" }).runs,
        [],
      );
  },
);

test("reruns the install when its node_modules volume is recreated", async () => {
  const host = new FakeHost();
  const engine = engineFor(host, "story-a");
  const rendered = renderCompose(plan(), target("story-a"));
  await engine.prepare(rendered, owner);
  await engine.start(plan(), ["web", "db"], fingerprints);
  host.volumes.set("blame_node_modules_abc123", "recreated");
  await engine.prepare(rendered, owner);
  host.commands.length = 0;
  await engine.start(plan(), ["web", "db"], fingerprints);
  assert.deepEqual(host.composeRuns(), ["setup-install", "setup-migrate"]);
});

test("starts services with Compose ordering them by health, then waits itself", async () => {
  const host = new FakeHost();
  const engine = engineFor(host, "story-a");
  await engine.prepare(renderCompose(plan(), target("story-a")), owner);
  await engine.start(plan(), ["web", "db"], fingerprints);
  const up = [...host.commands]
    .reverse()
    .find((command) => command.includes("up"))!;
  assert.deepEqual(up.slice(up.indexOf("up")), [
    "up",
    "--detach",
    "--remove-orphans",
    "--no-build",
    "web",
    "db",
  ]);
  assert.deepEqual(host.composeRuns(), ["setup-install", "setup-migrate"]);
});

test("reruns a setup task when its dependency is recreated", async () => {
  const host = new FakeHost();
  const engine = engineFor(host, "story-a");
  await engine.prepare(renderCompose(plan(), target("story-a")), owner);
  await engine.start(plan(), ["web", "db"], fingerprints);
  host.commands.length = 0;
  await engine.start(plan(), ["web", "db"], fingerprints);
  assert.deepEqual(host.composeRuns(), []);
  host.databaseContainer = "db-2";
  await engine.start(plan(), ["web", "db"], fingerprints);
  assert.deepEqual(host.composeRuns(), ["setup-migrate"]);
});

test("prefetch pulls a start's images and installs without starting a service", async () => {
  const host = new FakeHost();
  const engine = engineFor(host, "story-a");
  await engine.prepare(renderCompose(plan(), target("story-a")), owner);
  await engine.prefetch(plan(), ["web", "db"], fingerprints);
  const pull = host.commands.find((command) => command.includes("pull"))!;
  assert.deepEqual(pull.slice(pull.indexOf("--ignore-buildable") + 1).sort(), [
    "db",
    "setup-install",
    "setup-migrate",
    "web",
  ]);
  assert.deepEqual(host.composeRuns(), ["setup-install"]);
  assert.ok(!host.commands.some((command) => command.includes("up")));
  host.commands.length = 0;
  await engine.start(plan(), ["web", "db"], fingerprints);
  assert.deepEqual(host.composeRuns(), ["setup-migrate"], "install is done");
});

test("prefetch has what its services depend on, and leaves the others", async () => {
  const prefetched = async (serviceIds: string[]) => {
    const host = new FakeHost();
    const engine = engineFor(host, "story-a");
    await engine.prepare(renderCompose(plan(), target("story-a")), owner);
    host.commands.length = 0;
    await engine.prefetch(plan(), serviceIds, fingerprints);
    const pull = host.commands.find((command) => command.includes("pull"));
    return pull?.slice(pull.indexOf("--ignore-buildable") + 1).sort();
  };
  // Compose starts the database with the app, listed or not, as it does a
  // display's own container. Its task is the start's only when it is listed.
  assert.deepEqual(await prefetched(["web"]), ["db", "setup-install", "web"]);
  assert.deepEqual(await prefetched(["db"]), [
    "db",
    "setup-install",
    "setup-migrate",
  ]);
  assert.equal(await prefetched([]), undefined);
});

test("the host's user owns the shared volumes only as the containers' root of a remapped Docker", async () => {
  const owned = async (
    options: Partial<LocalComposeTarget>,
    identity: { uid: number; gid: number },
  ) => {
    const host = new FakeHost();
    await engineFor(host, "story-a").prepare(
      renderCompose(plan(), { ...target("story-a"), ...options }),
      identity,
    );
    const project = JSON.parse(host.files.get("/state/story-a/project.json")!);
    return (project as { userOwnsVolumes?: boolean }).userOwnsVolumes;
  };
  const root = { uid: 0, gid: 0 };
  assert.equal(
    await owned({ projectUser: "0:0", dependencyUser: "1000:1000" }, root),
    true,
  );
  // userns-remap over another id, and regular Docker, root included.
  assert.equal(
    await owned(
      { projectUser: "24:24", dependencyUser: "1000:1000" },
      { uid: 24, gid: 24 },
    ),
    undefined,
  );
  assert.equal(await owned({}, owner), undefined);
  assert.equal(await owned({ projectUser: "0:0" }, root), undefined);
});

test("pulls only when Docker lacks an image the services need", async () => {
  const pulls = async (images: string[]) => {
    const host = new FakeHost();
    for (const image of images) host.images.add(image);
    const engine = engineFor(host, "story-a");
    await engine.prepare(renderCompose(plan(), target("story-a")), owner);
    await engine.start(plan(), ["web", "db"], fingerprints);
    return host.commands.filter((command) => command.includes("pull")).length;
  };
  assert.equal(await pulls(["node:24", "postgres:17"]), 0);
  // One is missing: Compose pulls for whatever needs it, as before.
  assert.ok((await pulls(["node:24"])) > 0);
  assert.ok((await pulls([])) > 0);
});

test("leaves to Compose the images it pulls again at each start", async () => {
  const pulls = async (image: string) => {
    const host = new FakeHost();
    host.images.add(image).add("node:24");
    const engine = engineFor(host, "story-a");
    const withImage = plan();
    for (const service of withImage.services)
      if (service.id === "db") service.container = { image };
    await engine.prepare(renderCompose(withImage, target("story-a")), owner);
    await engine.start(withImage, ["db"], fingerprints);
    return host.commands.filter((command) => command.includes("pull")).length;
  };
  for (const image of [
    "postgres:17",
    "localhost:5000/team/postgres:17",
    "postgres@sha256:0123",
    "postgres:latest@sha256:0123",
  ])
    assert.equal(await pulls(image), 0, image);
  for (const image of [
    "minio/minio",
    "minio/minio:latest",
    "localhost:5000/minio",
  ])
    assert.equal(await pulls(image), 1, image);
});

test("stops without removing containers unless asked", async () => {
  const host = new FakeHost();
  const engine = engineFor(host, "story-a");
  await engine.stop();
  assert.equal(host.commands.length, 0, "nothing to stop before prepare");
  await engine.prepare(renderCompose(plan(), target("story-a")), owner);
  await engine.stop();
  await engine.stop({ remove: true });
  const [stop, down] = host.commands.slice(-2);
  assert.ok(stop!.includes("stop"));
  assert.ok(down!.includes("down"));
});

function runVolumeScript(
  script: string,
  volumes: { owner: string; missing?: boolean; fail?: boolean },
) {
  const directory = mkdtempSync(join(tmpdir(), "blame-volumes-"));
  const log = join(directory, "runs");
  const executable = (name: string, body: string) =>
    writeFileSync(join(directory, name), `#!/bin/sh\n${body}\n`, {
      mode: 0o755,
    });
  try {
    writeFileSync(log, "");
    executable("id", "echo 1000");
    executable("stat", `echo '${volumes.owner}'`);
    executable(
      "docker",
      `case "$1 $2" in
"volume inspect")
  case "$*" in *Mountpoint*) echo /volume ;; *CreatedAt*) echo 2026 ;; *) exit ${volumes.missing ? 1 : 0} ;; esac ;;
"run --rm") echo "$*" >>"${log}"; exit ${volumes.fail ? 1 : 0} ;;
esac`,
    );
    const result = spawnSync("sh", ["-c", script], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${directory}${delimiter}${process.env.PATH}`,
      },
    });
    const runs = readFileSync(log, "utf8").split("\n").filter(Boolean);
    return { ...result, runs };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const owner = { uid: 1001, gid: 1001 };
const fingerprints = { lockfiles: async () => "lock-1" };

function engineFor(host: DockerHost, story: string) {
  return new ComposeEngine({ host, stateDirectory: `/state/${story}` });
}

function target(story: string): LocalComposeTarget {
  return {
    kind: "local",
    projectName: `blame_${story.replace("-", "")}`,
    workspacePath: `/worktrees/${story}`,
    projectUser: "1001:1001",
    hostPorts: { "web:http": 51000, "db:sql": 51001 },
    dependencyKey: "abc123",
  };
}

function plan(): PreviewExecutionPlan {
  const node = { image: "node:24" };
  return {
    version: 2,
    workspaceRoot: "/workspace",
    setup: [
      {
        id: "install",
        container: node,
        workingDir: "/workspace",
        command: "corepack pnpm install",
        runAs: "host",
        environment: {},
        dependsOn: [],
      },
      {
        id: "migrate",
        container: node,
        workingDir: "/workspace",
        command: "corepack pnpm prisma migrate deploy",
        runAs: "host",
        environment: {},
        dependsOn: ["install", "db"],
      },
    ],
    services: [
      {
        id: "web",
        kind: "preview",
        container: node,
        workingDir: "/workspace",
        command: "corepack pnpm dev",
        environment: {},
        dependsOn: ["db"],
        endpoints: [{ id: "http", protocol: "http", port: 3000 }],
        bindings: [],
      },
      {
        id: "db",
        kind: "dependency",
        container: { image: "postgres:17" },
        workingDir: "/workspace",
        environment: {},
        dependsOn: [],
        endpoints: [{ id: "sql", protocol: "tcp", port: 5432 }],
        bindings: [],
      },
    ],
    caches: [
      { name: "blame_node_modules", target: "/workspace/node_modules" },
      { name: "postgres_data", target: "/var/lib/postgresql/data" },
    ],
    probes: [],
    environmentPlan: { cleanupRequired: true, entries: [] },
    networking: {
      gatewayListeners: [],
      loopbackGroups: [],
      publishedPortCount: 0,
      browserBindingCount: 0,
      requiresSharedLoopback: false,
      requiresWebSockets: false,
      integratedPreviewRequired: false,
      incompatibilityReasons: [],
    },
    detectedCompatibility: [],
  };
}

function ok(stdout: string): CommandResult {
  return { exitCode: 0, stdout, stderr: "" };
}

test("reads service states from the Docker Engine, without one-off containers", async () => {
  const host = new FakeHost();
  const engine = engineFor(host, "story-a");
  await engine.prepare(renderCompose(plan(), target("story-a")), owner);
  host.containers = [
    "web\tFalse\texited\t143\t",
    "web\tFalse\trunning\t0\thealthy",
    "db\tTrue\trunning\t0\t",
    "db\tFalse\texited\t1\tunhealthy",
  ];
  const states = await engine.inspect({
    services: [{ id: "web" }, { id: "db" }, { id: "worker" }],
  } as PreviewExecutionPlan);
  assert.deepEqual(states, [
    {
      id: "web",
      running: true,
      healthy: true,
      health: "healthy",
      state: "running",
      exitCode: 0,
    },
    {
      id: "db",
      running: false,
      healthy: undefined,
      health: undefined,
      state: "exited",
      exitCode: 1,
    },
    {
      id: "worker",
      running: false,
      healthy: undefined,
      health: undefined,
      state: undefined,
      exitCode: undefined,
    },
  ]);
  const query = host.commands.at(-1)!;
  assert.equal(query.at(-1), "blame_storya");
});

// Compose only says "dependency api failed to start: container is
// unhealthy"; the failure names the service and quotes its own error.
class FailingUpHost extends FakeHost {
  override async run(command: string, args: string[]): Promise<CommandResult> {
    if (args.includes("up")) {
      this.commands.push([command, ...args]);
      return {
        exitCode: 1,
        stdout: "",
        stderr:
          "dependency failed to start: container blame_storya-web-1 is unhealthy",
      };
    }
    if (args.includes("logs") && args.includes("web")) {
      this.commands.push([command, ...args]);
      return ok(
        [
          "web-1  | [info] starting HTTP server",
          "web-1  | Error: connect ECONNREFUSED 127.0.0.1:5432",
        ].join("\n"),
      );
    }
    return super.run(command, args);
  }
}

test("a failed start names the unhealthy service and quotes its last error", async () => {
  const host = new FailingUpHost();
  const engine = engineFor(host, "story-a");
  await engine.prepare(renderCompose(plan(), target("story-a")), owner);
  host.containers = [
    "web\tFalse\trunning\t0\tunhealthy",
    "db\tFalse\trunning\t0\thealthy",
  ];
  await assert.rejects(
    engine.start(plan(), ["web"], fingerprints),
    (error: Error & { runnerCode?: string }) =>
      error.runnerCode === "SERVICE_FAILED" &&
      error.message.startsWith(
        "Service web failed its healthcheck. Its last lines: Error: connect ECONNREFUSED 127.0.0.1:5432",
      ) &&
      error.message.includes("container blame_storya-web-1 is unhealthy"),
  );
});

test("a failed start without a failed service keeps Compose's message", async () => {
  const host = new FailingUpHost();
  const engine = engineFor(host, "story-a");
  await engine.prepare(renderCompose(plan(), target("story-a")), owner);
  host.containers = ["web\tFalse\trunning\t0\thealthy"];
  await assert.rejects(
    engine.start(plan(), ["web"], fingerprints),
    /Compose up failed \(exit code 1\): dependency failed to start/,
  );
});

// `up` succeeds, then a container exits or never gets ready: the engine's
// own wait fails the start with the service's last lines, like a failed `up`.
class CrashingHost extends FakeHost {
  override async run(command: string, args: string[]): Promise<CommandResult> {
    if (args.includes("logs") && args.includes("web")) {
      this.commands.push([command, ...args]);
      return ok(
        "web-1  | Error: SESSION_SECRET is required\nweb-1  | at boot (server.js:2)",
      );
    }
    return super.run(command, args);
  }
}

test("a service that exits after `up` fails the start with its last lines", async () => {
  const host = new CrashingHost();
  const engine = engineFor(host, "story-a");
  await engine.prepare(renderCompose(plan(), target("story-a")), owner);
  host.containers = [
    "web\tFalse\texited\t1\t",
    "db\tFalse\trunning\t0\thealthy",
  ];
  await assert.rejects(
    engine.start(plan(), ["web", "db"], fingerprints),
    (error: Error & { runnerCode?: string }) =>
      error.runnerCode === "SERVICE_FAILED" &&
      error.message.startsWith(
        "Service web stopped (exit code 1). Its last lines: Error: SESSION_SECRET is required",
      ),
  );
});

test("a service that is not ready in time fails the start with its last lines", async () => {
  const host = new CrashingHost();
  const engine = new ComposeEngine({
    host,
    stateDirectory: "/state/story-a",
    startTimeoutMs: 600,
  });
  await engine.prepare(renderCompose(plan(), target("story-a")), owner);
  host.containers = [
    "web\tFalse\trunning\t0\tstarting",
    "db\tFalse\trunning\t0\thealthy",
  ];
  await assert.rejects(
    engine.start(plan(), ["web", "db"], fingerprints),
    (error: Error & { runnerCode?: string }) =>
      error.runnerCode === "SERVICE_FAILED" &&
      error.message.startsWith(
        "Service web did not become ready within 1 s. Its last lines: Error: SESSION_SECRET is required",
      ),
  );
});
