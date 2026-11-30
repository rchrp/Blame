import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parse } from "yaml";
import type { PreviewExecutionPlan } from "../domain/execution-plan.js";
import { renderCompose, setupProfile } from "./compose-renderer.js";
import type {
  LocalComposeTarget,
  SandboxComposeTarget,
} from "./compose-target.js";

type Compose = {
  name: string;
  services: Record<string, Record<string, unknown>>;
  volumes?: Record<string, Record<string, unknown>>;
};

const sandbox: SandboxComposeTarget = {
  kind: "sandbox",
  projectUser: "1234:1234",
  proxyCertificatePath: "/etc/proxy-ca.pem",
  browserBindingUrls: { "backend:api": "https://backend.preview.example" },
};

const local: LocalComposeTarget = {
  kind: "local",
  projectName: "blame_abc123",
  workspacePath: "/home/blame/worktrees/story",
  projectUser: "1001:1001",
  hostPorts: { "frontend:web": 51000, "backend:api": 51001, "db:sql": 51002 },
  dependencyKey: "a1b2c3d4e5f6",
  fileMounts: [{ source: "/home/blame/env/story/.env", target: ".env" }],
};

test("only project code changes user where Docker maps container users", () => {
  const named = plan({});
  for (const service of named.services)
    service.user = service.id === "db" ? "postgres" : "node";
  // Kept with regular Docker and in the sandbox, as before.
  for (const target of [local, sandbox]) {
    const { services } = render(named, target);
    assert.equal(services.frontend!.user, "node");
    assert.equal(services.db!.user, "postgres");
  }
  const rootless = {
    ...local,
    projectUser: "0:0",
    dependencyUser: "1001:1001",
  };
  const { services } = render(named, rootless);
  assert.equal(services.frontend!.user, "0:0");
  assert.equal(services.backend!.user, "0:0");
  assert.equal(services.db!.user, "postgres");
  for (const [id, service] of Object.entries(services))
    if (id.startsWith("setup-")) assert.equal(service.user, "0:0", id);
  // Dependencies are as with regular Docker, a command or not: some refuse
  // root, and a changed user would recreate them and rerun their setup.
  const search: PreviewExecutionPlan["services"][number] = {
    id: "search",
    kind: "dependency",
    container: { image: "elasticsearch:8.15.0" },
    workingDir: "/workspace",
    command: "elasticsearch -E discovery.type=single-node",
    environment: {},
    dependsOn: [],
    endpoints: [],
    bindings: [],
  };
  for (const user of [undefined, "elasticsearch"]) {
    const withSearch = {
      ...plan({}),
      services: [...plan({}).services, { ...search, user }],
    };
    const regular = render(withSearch, local).services;
    const mapped = render(withSearch, rootless).services;
    assert.equal(regular.search!.user, user ?? "1001:1001");
    assert.deepEqual(mapped.search!.user, regular.search!.user);
    assert.deepEqual(mapped.db, regular.db);
  }
});

test("gives shared volumes to the containers' root and the story's own to who they had", () => {
  const withData = plan({});
  withData.caches = [
    { name: "blame_pnpm_store", target: "/pnpm/store" },
    { name: "search_data", target: "/usr/share/elasticsearch/data" },
  ];
  const volumes = (target: LocalComposeTarget) =>
    renderCompose(withData, target).volumes.map(
      ({ name, user, reclaimed }) => ({ name, user, reclaimed }),
    );
  const data = "blame_abc123_cache-search_data";
  assert.deepEqual(volumes(local), [
    { name: "blame_pnpm_store", user: undefined, reclaimed: undefined },
    { name: data, user: undefined, reclaimed: undefined },
  ]);
  assert.deepEqual(
    volumes({ ...local, projectUser: "0:0", dependencyUser: "1001:1001" }),
    [
      { name: "blame_pnpm_store", user: undefined, reclaimed: true },
      { name: data, user: "1001:1001", reclaimed: undefined },
    ],
  );
});

test("renders hardened sandbox services with a shared loopback", () => {
  const compose = render(plan({ loopback: true }), sandbox);
  const { frontend, backend } = compose.services;
  assert.equal(compose.name, "blame-preview");
  assert.equal(backend!.network_mode, "service:frontend");
  assert.equal(backend!.ports, undefined);
  assert.deepEqual(frontend!.ports, [
    "127.0.0.1:44000:3000",
    "127.0.0.1:44001:3333",
  ]);
  assert.deepEqual(frontend!.cap_drop, ["ALL"]);
  assert.equal(frontend!.user, "1234:1234");
  assert.equal(frontend!.init, true);
  assert.deepEqual(backend!.build, {
    context: "/workspace/apps/api",
    dockerfile: "Dockerfile",
    target: "development",
  });
  const environment = frontend!.environment as Record<string, string>;
  assert.equal(environment.HOME, "/tmp/blame-home");
  assert.equal(environment.NODE_EXTRA_CA_CERTS, "/etc/proxy-ca.pem");
  assert.equal(environment.API_URL, "http://localhost:3333");
  assert.equal(environment.PUBLIC_API, "https://backend.preview.example/v1");
  assert.equal(environment.TOKEN, "price-$$5");
  assert.deepEqual(frontend!.command, [
    "/bin/sh",
    "-c",
    'printf "%s" "$$COREPACK_HOME:$${TOKEN}:$$PATH"',
  ]);
  assert.ok(
    (frontend!.volumes as string[]).includes(
      "/workspace/.git:/workspace/.git:ro",
    ),
  );
  assert.deepEqual(compose.volumes?.["cache-blame_corepack_cache"], {
    name: "blame-preview_cache-blame_corepack_cache",
    external: true,
  });
});

test("renders local services on the worktree with host ports", () => {
  const rendered = renderCompose(plan(), local);
  const compose = parse(rendered.yaml) as Compose;
  const { frontend, backend, db } = compose.services;
  assert.equal(compose.name, "blame_abc123");
  assert.equal(frontend!.cap_drop, undefined);
  assert.equal(frontend!.user, "1001:1001");
  assert.equal(frontend!.restart, "no");
  assert.deepEqual(frontend!.ports, ["127.0.0.1:51000:3000"]);
  assert.deepEqual(db!.ports, ["127.0.0.1:51002:5432"]);
  assert.deepEqual(rendered.targets["backend:api"], {
    host: "127.0.0.1",
    port: 51001,
  });
  const environment = frontend!.environment as Record<string, string>;
  assert.equal(environment.API_URL, "http://backend:3333");
  assert.equal(environment.PUBLIC_API, "http://localhost:51001/v1");
  assert.equal(environment.NODE_EXTRA_CA_CERTS, undefined);
  assert.deepEqual(frontend!.volumes, [
    "/home/blame/worktrees/story:/workspace",
    "cache-blame_corepack_cache:/tmp/corepack-cache",
    "cache-blame_node_modules:/workspace/node_modules",
    // Every service sees every package's dependencies: a workspace app
    // loads its siblings' code.
    "deps-apps-api:/workspace/apps/api/node_modules",
    "/home/blame/env/story/.env:/workspace/.env:ro",
  ]);
  assert.ok(
    (backend!.volumes as string[]).includes(
      "deps-apps-api:/workspace/apps/api/node_modules",
    ),
  );
  assert.deepEqual(backend!.build, {
    context: "/home/blame/worktrees/story/apps/api",
    dockerfile: "Dockerfile",
    target: "development",
  });
  assert.deepEqual(compose.volumes?.["cache-blame_node_modules"], {
    name: "blame_node_modules_a1b2c3d4e5f6",
    external: true,
  });
  assert.deepEqual(compose.volumes?.["deps-apps-api"], {
    name: "blame_node_modules_a1b2c3d4e5f6_apps_api",
    external: true,
  });
  assert.deepEqual(compose.volumes?.["cache-blame_corepack_cache"], {
    name: "blame_corepack_cache",
    external: true,
  });
  assert.ok(rendered.volumes.every(({ owner }) => owner === "project"));
});

test("orders services with Compose health conditions", () => {
  const compose = render(plan(), local);
  const { frontend, db } = compose.services;
  assert.deepEqual(frontend!.depends_on, {
    backend: { condition: "service_healthy" },
    db: { condition: "service_healthy" },
  });
  assert.deepEqual((db!.healthcheck as { test: string[] }).test, [
    "CMD-SHELL",
    'pg_isready -h 127.0.0.1 -q -U "$${POSTGRES_USER:-postgres}" -d "$${POSTGRES_DB:-$${POSTGRES_USER:-postgres}}"',
  ]);
  assert.equal(db!.working_dir, undefined);
  assert.equal(db!.user, undefined);
  assert.deepEqual(db!.volumes, [
    "cache-blame_corepack_cache:/tmp/corepack-cache",
    "cache-blame_node_modules:/workspace/node_modules",
  ]);
  const backendCheck = compose.services.backend!.healthcheck as {
    test: string[];
    start_interval: string;
  };
  assert.equal(backendCheck.test[1], "node");
  assert.match(
    backendCheck.test[3] ?? "",
    /http:\/\/127\.0\.0\.1:3333\/health/,
  );
  assert.equal(backendCheck.start_interval, "1s");
});

test("renders setup tasks as one-shot services of the setup profile", () => {
  const compose = render(plan(), local);
  const install = compose.services["setup-install"]!;
  const migrate = compose.services["setup-migrate"]!;
  assert.deepEqual(install.profiles, [setupProfile]);
  assert.equal(install.restart, "no");
  assert.equal(install.depends_on, undefined);
  assert.deepEqual(migrate.depends_on, {
    db: { condition: "service_healthy" },
  });
  assert.equal(compose.services["setup-chown"]!.user, "0:0");
  assert.ok(
    (install.volumes as string[]).includes(
      "deps-apps-api:/workspace/apps/api/node_modules",
    ),
  );
});

test("the sandbox lets a database image prepare its own data directory", () => {
  const { frontend, db } = render(plan(), sandbox).services;
  // Postgres gives its data directory to its own user, then switches to it.
  assert.equal(db!.user, undefined);
  assert.deepEqual(db!.cap_drop, ["ALL"]);
  assert.deepEqual(db!.cap_add, [
    "CHOWN",
    "DAC_OVERRIDE",
    "FOWNER",
    "SETGID",
    "SETUID",
  ]);
  assert.deepEqual(db!.security_opt, ["no-new-privileges:true"]);
  // Project code keeps the project user and no capability.
  assert.equal(frontend!.user, "1234:1234");
  assert.equal(frontend!.cap_add, undefined);
});

test("one plan renders the same services and wiring for both targets", () => {
  const cloud = render(plan(), sandbox);
  const vm = render(plan(), local);
  assert.deepEqual(Object.keys(cloud.services), Object.keys(vm.services));
  for (const [id, service] of Object.entries(cloud.services)) {
    const other = vm.services[id]!;
    assert.deepEqual(service.command, other.command, `${id} command`);
    assert.deepEqual(service.depends_on, other.depends_on, `${id} depends_on`);
    assert.deepEqual(service.healthcheck, other.healthcheck, `${id} health`);
  }
});

test("commands run in a plain shell, not a login shell", () => {
  for (const target of [sandbox, local]) {
    const { services } = render(plan(), target);
    for (const id of ["setup-install", "setup-migrate", "frontend"]) {
      const command = services[id]!.command as string[];
      // `-l` makes /etc/profile rebuild PATH and drop what the image's ENV
      // added: go, cargo, java and bundler binaries.
      assert.deepEqual(command.slice(0, 2), ["/bin/sh", "-c"], id);
      assert.equal(command.length, 3, id);
    }
  }
});

test(
  "a command finds the binaries of the PATH the image sets",
  { skip: process.platform === "win32" },
  () => {
    const directory = mkdtempSync(join(tmpdir(), "blame-image-path-"));
    try {
      const tool = join(directory, "image-only-tool");
      writeFileSync(tool, "#!/bin/sh\nprintf 'tool ran'\n");
      chmodSync(tool, 0o755);
      const value = plan();
      value.services[0]!.command = "image-only-tool";
      const command = render(value, local).services.frontend!
        .command as string[];
      // The container's initial PATH holds an entry no profile knows. A
      // Debian login shell loses it (exit 127); macOS's keeps it, so the
      // argv test above is what fails everywhere.
      const result = spawnSync(command[0]!, command.slice(1), {
        encoding: "utf8",
        env: { PATH: `${directory}:/usr/bin:/bin` },
      });
      assert.equal(result.stdout, "tool ran");
      assert.equal(result.status, 0, result.stderr);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test("rejects build contexts that leave the workspace", () => {
  const escaping = plan();
  escaping.services[1]!.container = {
    build: { context: "../outside", dockerfile: "Dockerfile" },
  };
  assert.throws(
    () => renderCompose(escaping, local),
    (error: Error & { runnerCode?: string }) =>
      error.runnerCode === "INVALID_BUILD_CONTEXT",
  );
});

test("a local endpoint needs a host port", () => {
  assert.throws(
    () => renderCompose(plan(), { ...local, hostPorts: {} }),
    (error: Error & { runnerCode?: string }) =>
      error.runnerCode === "HOST_PORT_MISSING",
  );
});

function render(
  value: PreviewExecutionPlan,
  target: SandboxComposeTarget | LocalComposeTarget,
) {
  return parse(renderCompose(value, target).yaml) as Compose;
}

function plan(options: { loopback?: boolean } = {}): PreviewExecutionPlan {
  const node = { image: "node:24" };
  return {
    version: 2,
    workspaceRoot: "/workspace",
    setup: [
      task("install", "corepack pnpm install", []),
      task("migrate", "corepack pnpm prisma migrate deploy", ["install", "db"]),
      { ...task("chown", "chown -R 1001 /workspace/.next", []), runAs: "root" },
    ],
    services: [
      {
        id: "frontend",
        kind: "preview",
        container: node,
        workingDir: "/workspace",
        command: 'printf "%s" "$COREPACK_HOME:${TOKEN}:$$PATH"',
        environment: { TOKEN: "price-$5" },
        dependsOn: options.loopback ? [] : ["backend", "db"],
        endpoints: [{ id: "web", protocol: "http", port: 3000 }],
        bindings: [
          binding("API_URL", "server", ""),
          binding("PUBLIC_API", "browser", "/v1"),
        ],
      },
      {
        id: "backend",
        kind: "preview",
        container: {
          build: {
            context: "apps/api",
            dockerfile: "Dockerfile",
            target: "development",
          },
        },
        workingDir: "/workspace/apps/api",
        command: "node backend.js",
        environment: {},
        dependsOn: [],
        endpoints: [
          {
            id: "api",
            protocol: "http",
            port: 3333,
            healthcheck: { type: "http", path: "/health", timeoutMs: 30_000 },
          },
        ],
        bindings: [],
      },
      ...(options.loopback
        ? []
        : [
            {
              id: "db",
              kind: "dependency" as const,
              container: { image: "postgres:17-alpine" },
              workingDir: "/workspace",
              environment: { POSTGRES_PASSWORD: "blame" },
              dependsOn: [],
              endpoints: [{ id: "sql", protocol: "tcp" as const, port: 5432 }],
              bindings: [],
            },
          ]),
    ],
    caches: [
      { name: "blame_corepack_cache", target: "/tmp/corepack-cache" },
      { name: "blame_node_modules", target: "/workspace/node_modules" },
    ],
    probes: [],
    environmentPlan: { cleanupRequired: true, entries: [] },
    networking: {
      gatewayListeners: [],
      loopbackGroups: options.loopback
        ? [
            {
              id: "app",
              serviceIds: ["frontend", "backend"],
              logicalPorts: [3000, 3333],
            },
          ]
        : [],
      publishedPortCount: 0,
      browserBindingCount: 1,
      requiresSharedLoopback: Boolean(options.loopback),
      requiresWebSockets: false,
      integratedPreviewRequired: false,
      incompatibilityReasons: [],
    },
    detectedCompatibility: [{ type: "container-engine" }],
  };

  function task(id: string, command: string, dependsOn: string[]) {
    return {
      id,
      container: node,
      workingDir: "/workspace",
      command,
      runAs: "host" as const,
      environment: {},
      dependsOn,
    };
  }

  function binding(
    targetKey: string,
    exposure: "server" | "browser",
    path: string,
  ) {
    return {
      targetKey,
      sourceServiceId: "backend",
      sourceEndpointId: "api",
      exposure,
      format: "url" as const,
      path,
    };
  }
}

// Compose interpolates `$NAME` in every string of its file, paths included:
// a project folder named `cost $HOME app` would mount the wrong directory.
test("keeps a `$` in host and workspace paths literal", () => {
  const workspacePath = "/home/blame/worktrees/cost $HOME app/story-$$x";
  const toolsPath = "/home/dev/$TOOLS/tools";
  const fileMounts = [
    { source: `${workspacePath}/../env/.env`, target: "apps/$lib/.env" },
  ];
  const source = plan();
  source.services[0]!.surface = {
    type: "terminal",
    columns: 80,
    rows: 24,
    endpointId: "terminal",
  };
  source.services[0]!.workingDir = "/workspace/apps/$web";
  source.services[1]!.container = {
    build: { context: "apps/$api", dockerfile: "docker/$env/Dockerfile" },
  };
  source.setup[0]!.workingDir = "/workspace/apps/$web";
  source.caches.push({ name: "next", target: "/workspace/apps/$web/.next" });
  const rendered = renderCompose(source, {
    ...local,
    workspacePath,
    toolsPath,
    fileMounts,
  });
  const compose = parse(rendered.yaml) as Compose;
  assertNoInterpolation(compose);
  const { frontend, backend } = compose.services;
  assert.deepEqual(frontend!.volumes, [
    "/home/blame/worktrees/cost $$HOME app/story-$$$$x:/workspace",
    "cache-blame_corepack_cache:/tmp/corepack-cache",
    "cache-blame_node_modules:/workspace/node_modules",
    "cache-next:/workspace/apps/$$web/.next",
    "deps-apps--web:/workspace/apps/$$web/node_modules",
    "deps-apps-api:/workspace/apps/api/node_modules",
    "/home/blame/worktrees/cost $$HOME app/story-$$$$x/../env/.env:/workspace/apps/$$lib/.env:ro",
    "/home/dev/$$TOOLS/tools:/opt/blame/tools:ro",
  ]);
  assert.equal(frontend!.working_dir, "/workspace/apps/$$web");
  assert.deepEqual(backend!.build, {
    context: "/home/blame/worktrees/cost $$HOME app/story-$$$$x/apps/$$api",
    dockerfile: "docker/$$env/Dockerfile",
  });
  const install = compose.services["setup-install"]!;
  assert.equal(install.working_dir, "/workspace/apps/$$web");
});

test("keeps a `$` in the paths of a sandbox literal", () => {
  const compose = render(plan(), {
    ...sandbox,
    proxyCertificatePath: "/etc/$ca/proxy.pem",
    environmentFiles: { backend: "/run/blame/$env/backend.env" },
    fileMounts: [{ source: "/run/blame/$env/.env", target: "apps/$web/.env" }],
  });
  assertNoInterpolation(compose);
  const backend = compose.services.backend!;
  assert.deepEqual(backend.env_file, [
    { path: "/run/blame/$$env/backend.env", format: "raw" },
  ]);
  assert.deepEqual(
    (backend.volumes as string[]).filter((volume) => volume.includes("$$")),
    [
      "/etc/$$ca/proxy.pem:/etc/$$ca/proxy.pem:ro",
      "/run/blame/$$env/.env:/workspace/apps/$$web/.env:ro",
    ],
  );
});

test("renders a plain workspace path unchanged", () => {
  const compose = render(plan(), local);
  assert.equal(
    (compose.services.frontend!.volumes as string[])[0],
    "/home/blame/worktrees/story:/workspace",
  );
});

// What Compose does with a string: `$$` becomes `$`, any other `$` starts a
// variable.
function assertNoInterpolation(value: unknown, where = "compose") {
  if (typeof value === "string") {
    assert.ok(
      !value.replace(/\$\$/g, "").includes("$"),
      `${where} would be interpolated: ${value}`,
    );
  } else if (Array.isArray(value)) {
    value.forEach((item, index) =>
      assertNoInterpolation(item, `${where}[${index}]`),
    );
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value))
      assertNoInterpolation(item, `${where}.${key}`);
  }
}

test("maps the developer's computer into every local container but loopback members", () => {
  const extraHosts = { "host.docker.internal": "192.168.5.2" };
  const shared = render(plan({ loopback: true }), { ...local, extraHosts });
  assert.deepEqual(shared.services.frontend!.extra_hosts, [
    "host.docker.internal:192.168.5.2",
  ]);
  // A service in another's network shares its hosts file; Docker refuses both.
  assert.equal(shared.services.backend!.extra_hosts, undefined);
  const separate = render(plan(), { ...local, extraHosts });
  for (const service of Object.values(separate.services))
    assert.deepEqual(service.extra_hosts, ["host.docker.internal:192.168.5.2"]);
  assert.equal(
    render(plan(), sandbox).services.frontend!.extra_hosts,
    undefined,
  );
  assert.equal(render(plan(), local).services.frontend!.extra_hosts, undefined);
});

test("gives a sandbox service its resolved environment from a file outside the Compose file", () => {
  const compose = render(plan(), {
    ...sandbox,
    environmentFiles: { backend: "/run/blame/environment/backend.env" },
    fileMounts: [
      { source: "/run/blame/environment/files/.env", target: ".env" },
    ],
  });
  const backend = compose.services.backend!;
  assert.deepEqual(backend.env_file, [
    { path: "/run/blame/environment/backend.env", format: "raw" },
  ]);
  const environment = backend.environment as Record<string, string>;
  // The plan's literals give way to the file; Blame's own values stay.
  assert.equal(environment.HOME, "/tmp/blame-home");
  assert.equal(environment.NODE_EXTRA_CA_CERTS, "/etc/proxy-ca.pem");
  assert.ok(
    (backend.volumes as string[]).includes(
      "/run/blame/environment/files/.env:/workspace/.env:ro",
    ),
  );
  assert.equal(compose.services.frontend!.env_file, undefined);
  assert.ok(
    Object.keys(compose.services.frontend!.environment as object).length > 2,
  );
});
