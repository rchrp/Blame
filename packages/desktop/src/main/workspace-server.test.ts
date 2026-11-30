import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";

// The workspace server runs in plain Node, as a headless Blame server runs
// it: loading Electron or one of its packages fails here at once, and its
// log and its clients' events go where this process says.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "electron" || specifier.startsWith("electron-"))
      throw new Error(`The workspace server loaded ${specifier}`);
    try {
      return next(specifier, context);
    } catch (error) {
      // Main process sources import without extensions, as Vite resolves them.
      if (!specifier.startsWith(".")) throw error;
      for (const candidate of [`${specifier}.ts`, `${specifier}/index.ts`])
        try {
          return next(candidate, context);
        } catch {}
      throw error;
    }
  },
});

// Nothing here may reach a real runtime VM.
const scratch = await realpath(
  await mkdtemp(join(tmpdir(), "blame-workspace-server-")),
);
process.env.LIMA_HOME = join(scratch, "lima");
const server = await import("./workspace-server.ts");
const events: Array<{ channel: string; payload: unknown }> = [];
const lines: unknown[][] = [];
server.setClientEventSink((channel, payload) =>
  events.push({ channel, payload }),
);
server.setServerLogger({
  info: (...values) => lines.push(values),
  warn: (...values) => lines.push(values),
  error: (...values) => lines.push(values),
});

test.after(async () => {
  await server.shutdownWorkspaceProcesses();
  await rm(scratch, { recursive: true, force: true });
});

test("a project folder works as a Direct story's workspace, with no Electron loaded", async () => {
  const folder = join(scratch, "project");
  try {
    execFileSync("git", ["init", "-q", "-b", "main", folder]);
    await writeFile(join(folder, "README.md"), "# Project\n");
    const workspace = await server.createWorktree({
      direct: true,
      repositoryRoot: folder,
      runtimeProfile: "local-container",
      storyId: "story-1",
      storyReference: "S-1",
      title: "Read the project",
    });
    assert.equal(workspace.workspaceMode, "direct");
    assert.equal(workspace.worktree, folder);
    assert.deepEqual(await server.listDirectory({ root: folder }), [
      { name: "README.md", path: "README.md", type: "file" },
    ]);
    assert.equal(
      await server.readWorkspaceFile({ root: folder, path: "README.md" }),
      "# Project\n",
    );
    await assert.rejects(
      server.readWorkspaceFile({ root: folder, path: "../outside" }),
      /Path escapes workspace/,
    );
    // No managed preview runs in Direct mode.
    const state = await server.projectPreviewRuntimeState(folder, "direct");
    assert.equal(state.desiredStatus, "stopped");
    assert.equal(
      await server.ensureProjectPreviewUrl({
        worktree: folder,
        workspaceMode: "direct",
      }),
      null,
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

/** Stories' previews, on a Docker that refuses everything: what it is asked counts. */
async function storyPreviews(t: TestContext) {
  const asked: string[] = [];
  const { localDockerHost, useLocalDockerHost } =
    await import("./preview-runtime/local/local-preview-runner.ts");
  const host = localDockerHost();
  t.after(() => useLocalDockerHost(host));
  useLocalDockerHost({
    run: async (command: string, args: string[]) => {
      asked.push([command, ...args].join(" "));
      return { exitCode: 1, stdout: "", stderr: "refused" };
    },
    readFile: (path: string) => readFile(path, "utf8").catch(() => undefined),
    writeFile: async (path: string, content: string) => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
    },
  } as never);
  const ids = ["web", "admin"];
  const setup = {
    previewManifest: {
      confidence: "high",
      project: { detectedStack: ["node"] },
      setup: [],
      services: ids.map((id, index) => ({
        id,
        kind: "preview",
        container: { image: "node:22-bookworm-slim" },
        command: "npm run dev",
        endpoints: [
          {
            id: "http",
            protocol: "http",
            port: 3000 + index,
            healthcheck: { type: "http", path: "/", timeoutMs: 10_000 },
          },
        ],
      })),
      caches: [],
      risks: [],
      probes: [],
    } as never,
    runConfigurations: [
      ...ids.map((id) => ({
        id,
        name: id,
        command: "npm run dev",
        cwd: ".",
        category: "web",
        default: id === "web",
        previewService: id,
        services: [id],
        scopes: [id],
      })),
      {
        id: "cli",
        name: "cli",
        command: "npm start",
        cwd: ".",
        category: "terminal",
        default: false,
        services: [],
        scopes: ["cli"],
      },
    ] as never,
  };
  const repository = async (name: string) => {
    const worktree = join(scratch, name);
    execFileSync("git", ["init", "-q", "-b", "main", worktree]);
    await writeFile(join(worktree, "package.json"), "{}");
    asked.length = 0;
    return worktree;
  };
  const stateFile = (worktree: string) =>
    join(worktree, ".blame/initialization/preview-runtime-state.json");
  const state = async (worktree: string) =>
    JSON.parse(await readFile(stateFile(worktree), "utf8")) as {
      desiredStatus: string;
      lifecycle?: { status: string };
      selectedConfigurationId?: string;
    };
  const repair = (worktree: string, runConfigurationId?: string) =>
    server.applyProjectPreviewInitialization({
      ...setup,
      databaseMode: "compose",
      reason: "A database is missing",
      repairSessionId: "repair",
      storyId: "story",
      worktree,
      ...(runConfigurationId ? { runConfigurationId } : {}),
    } as never);
  const prepare = (
    worktree: string,
    { runConfigurationId = "admin", startsNext = false } = {},
  ) =>
    server.prepareProjectPreview({
      ...setup,
      worktree,
      runConfigurationId,
      hostDependenciesChecked: true,
      runtimeProfile: "local-container",
      ...(startsNext ? { startsNext } : {}),
    });
  return { asked, prepare, repair, repository, state, stateFile };
}

// Stopped by the person on the configuration it ran.
const stopped = {
  desiredStatus: "stopped",
  lifecycle: {
    phase: "idle",
    since: "2026-11-30T10:00:00.000Z",
    status: "idle",
  },
  selectedConfigurationId: "admin",
};

test("a preview is prepared, and its setup repaired, as its story needs it", async (t) => {
  const { asked, prepare, repair, repository, state, stateFile } =
    await storyPreviews(t);
  const story = async (
    name: string,
    options?: Parameters<typeof prepare>[1],
  ) => {
    const worktree = await repository(name);
    await prepare(worktree, options);
    return worktree;
  };

  // A start follows: it prepares what it needs itself, and recovery would
  // make it if it were lost.
  const followed = await story("followed", { startsNext: true });
  assert.deepEqual(await state(followed), {
    desiredStatus: "running",
    selectedConfigurationId: "admin",
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(asked, []);

  // None follows: nothing asks for it to run, and what its start needs is
  // still prepared.
  const prepared = await story("prepared");
  assert.deepEqual(await state(prepared), {
    desiredStatus: "stopped",
    selectedConfigurationId: "admin",
  });
  await waitFor(() => asked.length > 0);

  // Never started, its repair is checked by its first start, which fails
  // here, on the story's own configuration.
  await assert.rejects(repair(prepared));
  const repaired = await state(prepared);
  assert.equal(repaired.selectedConfigurationId, "admin");
  assert.equal(repaired.desiredStatus, "running");
  assert.equal(repaired.lifecycle?.status, "error");

  // Stopped by the person, it stays so, and keeps its configuration.
  await writeFile(stateFile(followed), JSON.stringify(stopped));
  asked.length = 0;
  await repair(followed);
  assert.deepEqual(await state(followed), stopped);
  assert.deepEqual(asked, []);

  // One that runs on the person's computer only has nothing to start.
  const hostOnly = await story("host-only", {
    runConfigurationId: "cli",
    startsNext: true,
  });
  const selected = {
    desiredStatus: "stopped",
    selectedConfigurationId: "cli",
  };
  await writeFile(stateFile(hostOnly), JSON.stringify(selected));
  await repair(hostOnly);
  assert.deepEqual(await state(hostOnly), selected);
  assert.deepEqual(asked, []);
});

test("a preview repaired before it is prepared is on its story's configuration", async (t) => {
  const { asked, prepare, repair, repository, state, stateFile } =
    await storyPreviews(t);
  const selected = {
    desiredStatus: "stopped",
    selectedConfigurationId: "admin",
  };
  // Started, which Docker refuses, on its story's configuration.
  const failed = async (worktree: string) => {
    const { desiredStatus, lifecycle, selectedConfigurationId } =
      await state(worktree);
    assert.deepEqual(
      [desiredStatus, lifecycle?.status, selectedConfigurationId],
      ["running", "error", "admin"],
    );
  };

  // Nothing starts at first. Then its next repair, or its agent, starts the
  // story's own, not the default one.
  const twice = await repository("repaired-twice");
  await repair(twice, "admin");
  assert.deepEqual(await state(twice), selected);
  assert.deepEqual(asked, []);
  await assert.rejects(repair(twice, "admin"));
  await failed(twice);
  const started = await repository("repaired-started");
  await repair(started, "admin");
  assert.deepEqual(await state(started), selected);
  assert.deepEqual(asked, []);
  // As `waitFor=ready` does.
  await assert.rejects(
    server.controlProjectPreview({ action: "start", worktree: started }),
  );
  await failed(started);

  // With none chosen yet, or one its setup does not have, none is selected,
  // however many repairs (an older Blame's say none): the one chosen later is.
  const late: string[] = [];
  for (const unknown of [undefined, "gone"]) {
    const worktree = await repository(`late-${unknown}`);
    await repair(worktree, unknown);
    await repair(worktree, unknown);
    assert.deepEqual(await state(worktree), { desiredStatus: "stopped" });
    late.push(worktree);
  }
  const [chosen, unprepared] = late as [string, string];
  await repair(chosen, "admin");
  assert.deepEqual(await state(chosen), selected);
  assert.deepEqual(asked, []);
  await assert.rejects(repair(chosen, "admin"));
  await failed(chosen);

  // What it has is kept, whatever the repair says: prepared, running (even
  // if that failed), stopped by the person or asleep.
  const kept = await repository("kept");
  await repair(kept, "admin");
  for (let run = 0; run < 2; run += 1) {
    await assert.rejects(repair(kept, "web"));
    await failed(kept);
  }
  asked.length = 0;
  for (const phase of ["idle", "suspended"]) {
    const used = { ...stopped, lifecycle: { ...stopped.lifecycle, phase } };
    await writeFile(stateFile(kept), JSON.stringify(used));
    await repair(kept, "web");
    assert.deepEqual(await state(kept), used);
  }
  assert.deepEqual(asked, []);

  // Prepared afterwards, each is on its story's configuration.
  for (const worktree of [twice, started, chosen, unprepared]) {
    await prepare(worktree);
    assert.equal((await state(worktree)).selectedConfigurationId, "admin");
  }
  assert.deepEqual(await state(unprepared), selected);
});

test("a service's log reaches the clients through the event sink", async () => {
  // No container runs: the setup log's lines of that service stand in.
  const worktree = join(scratch, "story");
  await mkdir(join(worktree, ".blame", "logs"), { recursive: true });
  await writeFile(
    join(worktree, ".blame", "logs", "setup.log"),
    "api-1  | listening\nweb-1  | ready in 2 s\nweb is starting\n",
  );
  const { streamId } = await server.startProjectServiceLogs({
    service: "web",
    worktree,
  });
  const channel = `workspace:project-service-log:${streamId}`;
  const stream = () =>
    events
      .filter((event) => event.channel === channel)
      .map(({ payload }) => payload);
  await waitFor(() => stream().length === 2);
  assert.deepEqual(stream(), [
    { streamId, type: "stdout", data: "web-1  | ready in 2 s\n" },
    { streamId, type: "exit", data: "" },
  ]);
  assert.equal(await server.stopProjectServiceLogs(streamId), false);
});

async function waitFor(condition: () => boolean, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
