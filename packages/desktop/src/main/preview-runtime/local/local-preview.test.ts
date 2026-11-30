import assert from "node:assert/strict";
import { once } from "node:events";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ProjectRunConfiguration } from "@blame/agent-runtime";
import { parsePreviewManifest } from "@blame/agent-runtime/preview-manifest";
import { compilePreviewManifest } from "@blame/preview-runtime";
import type { CommandResult, DockerHost } from "@blame/preview-runtime/compose";
import { parse as parseYaml } from "yaml";
import { allocatePreviewHostPorts } from "./local-preview-ports.ts";
import { renderLocalPreview } from "./local-preview-render.ts";
import { onLocalPreviewChange } from "./local-preview-changes.ts";
import {
  localPreviewPaths,
  readLocalPreviewManifest,
  readLocalRunConfigurations,
  readLocalRuntimeState,
  writeLocalPreviewInitialization,
  writeLocalRuntimeState,
} from "./local-preview-files.ts";
import {
  inspectLocalPreview,
  localPreviewUrl,
  removeLocalPreview,
  startLocalPreview,
  useLocalDockerHost,
} from "./local-preview-runner.ts";

const manifest = {
  confidence: "high",
  project: { detectedStack: ["node"] },
  setup: [
    {
      id: "install",
      container: { image: "node:22-bookworm-slim" },
      command: "npm install",
    },
  ],
  services: [
    {
      id: "web",
      kind: "preview",
      container: { image: "node:22-bookworm-slim" },
      command: "npm run dev",
      endpoints: [
        {
          id: "http",
          protocol: "http",
          port: 3000,
          healthcheck: { type: "http", path: "/", timeoutMs: 10_000 },
        },
      ],
      bindings: [
        {
          target: { type: "environment", key: "PUBLIC_API_URL" },
          source: { service: "api", endpoint: "http" },
          exposure: "browser",
        },
      ],
    },
    {
      id: "api",
      kind: "preview",
      container: { image: "node:22-bookworm-slim" },
      workingDir: "/workspace/apps/api",
      command: "npm start",
      endpoints: [
        {
          id: "http",
          protocol: "http",
          port: 4000,
          healthcheck: { type: "http", path: "/", timeoutMs: 10_000 },
        },
      ],
    },
  ],
  caches: [],
  risks: [],
  probes: [],
};

const runConfigurations: ProjectRunConfiguration[] = [
  {
    id: "web",
    name: "Web",
    command: "npm run dev",
    cwd: ".",
    category: "web",
    default: true,
    previewService: "web",
    services: ["web"],
    scopes: ["web"],
  },
];

test("tells the app once the desktop wrote a preview's state", async (t) => {
  const worktree = await worktreeFixture(t);
  const changes: string[] = [];
  t.after(onLocalPreviewChange((changed) => changes.push(changed)));
  await mkdir(join(worktree, ".blame/initialization"), { recursive: true });
  await writeLocalRuntimeState(worktree, { desiredStatus: "running" });
  assert.deepEqual(changes, [worktree]);
  assert.deepEqual(await readLocalRuntimeState(worktree), {
    desiredStatus: "running",
  });
});

for (const partial of [false, true]) {
  test(`prepares native story preview files ${partial ? "after a failed attempt left only logs" : "in a fresh worktree"}`, async (t) => {
    const worktree = await worktreeFixture(t);
    const paths = localPreviewPaths(worktree);
    if (partial) {
      await mkdir(join(worktree, ".blame/logs"), { recursive: true });
      await writeFile(paths.setupLog, "Previous attempt failed");
    }
    await assert.rejects(stat(join(worktree, ".blame/initialization")), {
      code: "ENOENT",
    });

    const parsed = parsePreviewManifest(manifest);
    await writeLocalPreviewInitialization(
      worktree,
      parsed,
      runConfigurations,
      "web",
    );

    assert.deepEqual(await readLocalPreviewManifest(worktree), parsed);
    assert.deepEqual(
      await readLocalRunConfigurations(worktree),
      runConfigurations,
    );
    assert.deepEqual(await readLocalRuntimeState(worktree), {
      desiredStatus: "running",
      selectedConfigurationId: "web",
    });
    assert.equal(await readFile(paths.setupLog, "utf8"), "");
    assert.ok(
      compilePreviewManifest((await readLocalPreviewManifest(worktree))!),
    );

    // Re-preparing an existing worktree replaces the manifest and resets selection.
    const updated = {
      ...parsed,
      project: { ...parsed.project, detectedStack: ["node", "typescript"] },
    };
    await writeLocalPreviewInitialization(worktree, updated, runConfigurations);
    assert.deepEqual(await readLocalPreviewManifest(worktree), updated);
    assert.deepEqual(await readLocalRuntimeState(worktree), {
      desiredStatus: "stopped",
      selectedConfigurationId: "web",
    });
  });
}

// Meant to run, preview recovery would start it, whatever the person chose.
test("a preview that is only prepared has its configuration and waits for a start", async (t) => {
  const worktree = await worktreeFixture(t);
  const prepare = () =>
    writeLocalPreviewInitialization(
      worktree,
      parsePreviewManifest(manifest),
      runConfigurations,
      "web",
      undefined,
      { selectOnly: true },
    );
  const selected = { selectedConfigurationId: "web" };
  await prepare();
  assert.deepEqual(await readLocalRuntimeState(worktree), {
    desiredStatus: "stopped",
    ...selected,
  });

  // Left as meant to run by an older Blame that never started it.
  await writeLocalRuntimeState(worktree, {
    desiredStatus: "running",
    ...selected,
  });
  await prepare();
  assert.deepEqual(await readLocalRuntimeState(worktree), {
    desiredStatus: "stopped",
    ...selected,
  });

  // One that was started stays as it is, however often it is prepared.
  const started = {
    desiredStatus: "running",
    lifecycle: {
      phase: "ready",
      since: "2026-11-30T00:00:00.000Z",
      status: "ready",
    },
    ...selected,
  } as const;
  await writeLocalRuntimeState(worktree, started);
  await prepare();
  await prepare();
  assert.deepEqual(await readLocalRuntimeState(worktree), started);
});

test("keeps the ports of the previous start while they are free or ours", async (t) => {
  const worktree = await worktreeFixture(t);
  const plan = compilePreviewManifest(parsePreviewManifest(manifest));
  const first = await allocatePreviewHostPorts(worktree, plan);
  assert.deepEqual(Object.keys(first).sort(), ["api:http", "web:http"]);
  assert.deepEqual(await allocatePreviewHostPorts(worktree, plan), first);
  const busy = await listen(first["web:http"]!, t);
  void busy;
  const moved = await allocatePreviewHostPorts(worktree, plan);
  assert.notEqual(moved["web:http"], first["web:http"]);
  await writeFile(
    join(worktree, ".blame/initialization/preview-ports.json"),
    JSON.stringify({ "web:3000": first["web:http"] }),
  );
  const kept = await allocatePreviewHostPorts(
    worktree,
    plan,
    new Set([first["web:http"]!]),
  );
  assert.equal(kept["web:http"], first["web:http"], "legacy key, own port");
});

test("renders the worktree with its env files bound to the published ports", async (t) => {
  const worktree = await worktreeFixture(t);
  await writeFile(
    join(worktree, ".env"),
    "NEXTAUTH_URL=http://localhost:3000\nPUBLIC_API_URL=http://localhost:4000\n",
  );
  const plan = compilePreviewManifest(parsePreviewManifest(manifest));
  const local = await renderLocalPreview({ worktree, plan });
  const compose = parseYaml(local.rendered.yaml) as {
    services: Record<string, { volumes?: string[]; user?: string }>;
  };
  const webPort = local.hostPorts["web:http"];
  const apiPort = local.hostPorts["api:http"];
  const override = join(worktree, ".blame/env-overrides/.env");
  assert.equal(
    await readFile(override, "utf8"),
    `NEXTAUTH_URL=http://localhost:${webPort}\nPUBLIC_API_URL=http://localhost:${apiPort}\nHOST=0.0.0.0\nPORT=3000\nNEXT_PUBLIC_APP_URL=http://localhost:${webPort}\n`,
  );
  assert.ok(
    compose.services.web!.volumes!.includes(`${override}:/workspace/.env:ro`),
  );
  const owner = await stat(worktree);
  assert.equal(compose.services.web!.user, `${owner.uid}:${owner.gid}`);
  assert.equal(local.previewOrigin, `http://localhost:${webPort}`);
  assert.ok((await stat(join(worktree, "node_modules"))).isDirectory());
  assert.ok(
    (await stat(join(worktree, "apps/api/node_modules"))).isDirectory(),
  );
});

// Compose interpolates `$NAME` in the file the engine reads: a worktree in a
// folder named `cost $HOME app` must still be the one that is mounted.
test("renders a worktree whose path holds a `$` so Compose reads it literally", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "blame-local-preview-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const worktree = join(parent, "cost $HOME app", "story-$$1");
  await mkdir(join(worktree, "apps/$api"), { recursive: true });
  await writeFile(join(worktree, "package.json"), '{"name":"fixture"}');
  await writeFile(
    join(worktree, ".env"),
    "PUBLIC_API_URL=http://localhost:4000\n",
  );
  const withDollar = {
    ...manifest,
    services: manifest.services.map((service) =>
      service.id === "api"
        ? { ...service, workingDir: "/workspace/apps/$api" }
        : service,
    ),
  };
  const plan = compilePreviewManifest(parsePreviewManifest(withDollar));
  const local = await renderLocalPreview({ worktree, plan });
  const compose = parseYaml(local.rendered.yaml) as {
    services: Record<
      string,
      { volumes?: string[]; working_dir?: string; env_file?: unknown }
    >;
  };
  const escaped = worktree.replace(/\$/g, "$$$$");
  const override = join(escaped, ".blame/env-overrides/.env");
  const { web, api } = compose.services;
  assert.equal(web!.volumes![0], `${escaped}:/workspace`);
  assert.ok(web!.volumes!.includes(`${override}:/workspace/.env:ro`));
  assert.equal(api!.working_dir, "/workspace/apps/$$api");
  assert.ok(
    api!.volumes!.includes("deps-apps--api:/workspace/apps/$$api/node_modules"),
  );
  // After Compose reads the file, no `$` is left to a shell or a variable.
  for (const service of Object.values(compose.services)) {
    for (const volume of service.volumes ?? [])
      assert.ok(!volume.replace(/\$\$/g, "").includes("$"), volume);
  }
  // Mount targets are created under their real, unescaped names.
  assert.ok(
    (await stat(join(worktree, "apps/$api/node_modules"))).isDirectory(),
  );
  await assert.rejects(stat(join(worktree, "apps/$$api")), { code: "ENOENT" });
});

test("worktrees with the same dependency manifests share their installs", async (t) => {
  const plan = compilePreviewManifest(parsePreviewManifest(manifest));
  const first = await renderLocalPreview({
    worktree: await worktreeFixture(t),
    plan,
  });
  const second = await renderLocalPreview({
    worktree: await worktreeFixture(t),
    plan,
  });
  assert.equal(first.dependencyKey, second.dependencyKey);
  const changed = await worktreeFixture(t);
  await writeFile(
    join(changed, "package.json"),
    JSON.stringify({ name: "fixture", dependencies: { ms: "2.1.3" } }),
  );
  const third = await renderLocalPreview({ worktree: changed, plan });
  assert.notEqual(third.dependencyKey, first.dependencyKey);
});

test("restarts the selected run configuration and returns its preview URL", async (t) => {
  const { worktree, ports, host } = await restartedPreview(t);
  const steps: string[] = [];
  const url = await startLocalPreview(worktree, {
    step: (step) => steps.push(step),
  });
  assert.equal(url, `http://localhost:${ports["web:http"]}/`);
  const up = host.commands.find((command) => command.includes("up"))!;
  assert.deepEqual(up.slice(-2), ["web", "api"]);
  assert.ok(
    host.commands.some((command) => command.at(-1) === "setup-install"),
  );
  assert.deepEqual(steps, [
    "Downloading container images",
    "Running setup task install",
    "Downloading container images",
    "Starting the app services",
    "Waiting for the app to answer",
  ]);
  assert.equal(await localPreviewUrl(worktree), url);

  // The state poll inspects once and reuses it for the URL.
  const inspection = await inspectLocalPreview(worktree);
  const inspected = host.commands.length;
  assert.equal(await localPreviewUrl(worktree, inspection), url);
  assert.equal(host.commands.length, inspected);
});

test("opens the preview on the page of its run configuration, not on the healthcheck route", async (t) => {
  const health = {
    type: "http",
    path: "/api/health",
    timeoutMs: 10_000,
  };
  const withHealth = {
    ...manifest,
    services: manifest.services.map((service) => ({
      ...service,
      endpoints: service.endpoints.map((endpoint) => ({
        ...endpoint,
        healthcheck: health,
      })),
    })),
  };
  for (const [previewUrl, path] of [
    [undefined, "/"],
    ["http://localhost:3000/dashboard?tab=1", "/dashboard?tab=1"],
  ] as const) {
    const { worktree, ports } = await restartedPreview(t, {
      manifest: withHealth,
      configurations: runConfigurations.map((configuration) => ({
        ...configuration,
        ...(previewUrl ? { previewUrl } : {}),
      })),
    });
    const url = `http://localhost:${ports["web:http"]}${path}`;
    assert.equal(await startLocalPreview(worktree), url);
    assert.equal(await localPreviewUrl(worktree), url);
  }
});

test("keeps preview state when Docker removal fails so deletion can be retried", async (t) => {
  const worktree = await worktreeFixture(t);
  const stateDirectory = localPreviewPaths(worktree).engineState;
  await mkdir(stateDirectory, { recursive: true });
  const projectFile = join(stateDirectory, "project.json");
  await writeFile(
    projectFile,
    JSON.stringify({ projectName: "blame_0123456789ab" }),
  );
  let fail = true;
  const host = new FakeDockerHost();
  host.run = async (_command, args) => {
    assert.ok(args.includes("down"));
    return fail
      ? { exitCode: 1, stdout: "", stderr: "container busy" }
      : ok("");
  };
  useLocalDockerHost(host);
  await assert.rejects(removeLocalPreview(worktree), /container busy/);
  assert.ok((await stat(projectFile)).isFile());
  fail = false;
  await removeLocalPreview(worktree);
  await assert.rejects(stat(stateDirectory), { code: "ENOENT" });
  assert.ok((await stat(join(worktree, "package.json"))).isFile());
  await removeLocalPreview(worktree);
});

class FakeDockerHost implements DockerHost {
  readonly commands: string[][] = [];

  async run(command: string, args: string[]): Promise<CommandResult> {
    this.commands.push([command, ...args]);
    if (command === "sh" && args[1]!.includes("docker inspect")) {
      return ok(
        ["web", "api"]
          .map((service) => `${service}\tFalse\trunning\t0\thealthy`)
          .join("\n"),
      );
    }
    if (command === "sh") {
      const names = [
        ...args[1]!.matchAll(/docker volume create .* '([^']+)'/g),
      ].map((match) => match[1]!);
      return ok(names.map((name) => `${name}\tcreated\n`).join(""));
    }
    return ok("");
  }

  async readFile(path: string) {
    return readFile(path, "utf8").catch(() => undefined);
  }

  async writeFile(path: string, content: string) {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, content);
  }
}

// A worktree whose containers already run and publish the ports of the
// selected run configuration, as after an app restart.
async function restartedPreview(
  t: { after: (fn: () => void) => void },
  files: {
    manifest?: unknown;
    configurations?: ProjectRunConfiguration[];
  } = {},
) {
  const worktree = await worktreeFixture(t);
  const plan = compilePreviewManifest(
    parsePreviewManifest(files.manifest ?? manifest),
  );
  const ports = await allocatePreviewHostPorts(worktree, plan);
  const host = new FakeDockerHost();
  useLocalDockerHost(host);
  await listen(ports["web:http"]!, t);
  await listen(ports["api:http"]!, t);
  await writeLocalFiles(
    worktree,
    { desiredStatus: "running", selectedConfigurationId: "web" },
    files,
  );
  await mkdir(join(worktree, ".blame/preview"), { recursive: true });
  await writeFile(
    join(worktree, ".blame/preview/project.json"),
    JSON.stringify({
      projectName: "blame_000000000000",
      targets: Object.fromEntries(
        Object.entries(ports).map(([key, port]) => [
          key,
          { host: "127.0.0.1", port },
        ]),
      ),
      serviceVolumes: {},
      volumeCreatedAt: {},
    }),
  );
  return { worktree, ports, host };
}

async function writeLocalFiles(
  worktree: string,
  state: Record<string, unknown>,
  files: {
    manifest?: unknown;
    configurations?: ProjectRunConfiguration[];
  } = {},
) {
  const directory = join(worktree, ".blame/initialization");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "preview-manifest.json"),
    JSON.stringify(parsePreviewManifest(files.manifest ?? manifest)),
  );
  await writeFile(
    join(directory, "run-configurations.json"),
    JSON.stringify(files.configurations ?? runConfigurations),
  );
  await writeFile(
    join(directory, "preview-runtime-state.json"),
    JSON.stringify(state),
  );
}

async function worktreeFixture(t: {
  after: (fn: () => Promise<void>) => void;
}) {
  const worktree = await mkdtemp(join(tmpdir(), "blame-local-preview-"));
  t.after(() => rm(worktree, { recursive: true, force: true }));
  await mkdir(join(worktree, "apps/api"), { recursive: true });
  await writeFile(
    join(worktree, "package.json"),
    JSON.stringify({ name: "fixture" }),
  );
  return worktree;
}

async function listen(port: number, t: { after: (fn: () => void) => void }) {
  const server: Server = createServer((_request, response) =>
    response.end("ok"),
  );
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return server;
}

function ok(stdout: string): CommandResult {
  return { exitCode: 0, stdout, stderr: "" };
}
