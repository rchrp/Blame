import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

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
