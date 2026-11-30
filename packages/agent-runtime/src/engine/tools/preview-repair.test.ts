import assert from "node:assert/strict";
import { test } from "node:test";
import type { PreviewManifest } from "../../types.js";
import { fakeApi } from "../stories/stories-fakes.test.js";
import type { RepairProjectInitializationTask } from "../task-protocol.js";
import { storyPreviewRepair } from "./preview-repair.js";

const manifest = (root: string) =>
  ({
    confidence: "high",
    project: { root },
    setup: [],
    services: [],
    caches: [],
    risks: [],
    probes: [],
  }) as unknown as PreviewManifest;

const story = {
  model: { providerId: "anthropic", modelId: "claude" },
  projectId: "project",
  initialization: { previewManifest: manifest("."), runConfigurations: [] },
};
const preview = {
  worktree: "/tmp/story",
  storyId: "story-1",
  workspaceMode: "local-container" as const,
};

test("a story's repair runs the task for its worktree, applies it and keeps it", async () => {
  const repairs: RepairProjectInitializationTask[] = [];
  const applied: unknown[] = [];
  const repair = storyPreviewRepair(
    {
      previewDevtools: async () => ({ message: "Port 5432 refused." }) as never,
      repairInitialization: async (input) => {
        repairs.push(input);
        return {
          session: `task-${repairs.length}`,
          classification: "repairable_initialization",
          reason: "A database service was introduced.",
          previewManifest: manifest(`v${repairs.length}`),
          runConfigurations: [],
        };
      },
      applyPreviewInitialization: async (input) => {
        applied.push(input);
        return { status: "applied" };
      },
    },
    story,
  );
  assert.ok(repair);
  assert.deepEqual(await repair(preview), {
    classification: "repairable_initialization",
    reason: "A database service was introduced.",
    status: "applied",
  });
  assert.equal(repairs[0]!.workspace.root, "/tmp/story");
  assert.match(JSON.stringify(repairs[0]!.diagnostics), /Port 5432 refused\./);
  assert.deepEqual(applied[0], {
    databaseMode: "compose",
    previewManifest: manifest("v1"),
    reason: "A database service was introduced.",
    repairSessionId: "task-1",
    runConfigurations: [],
    storyId: "story-1",
    worktree: "/tmp/story",
    workspaceMode: "local-container",
  });
  await repair(preview);
  assert.deepEqual(
    repairs[1]!.previewManifest,
    manifest("v1"),
    "the next repair starts from the applied setup",
  );
});

test("a repair says the run configuration its story has by then", async () => {
  const api = fakeApi([
    {
      id: "story-1",
      projectId: "project",
      title: "Story",
      runConfigurationId: null,
    },
  ]);
  const row = api.stories.get("story-1")!;
  let connection: { url: string } | undefined = { url: api.url };
  const applied: Array<string | undefined> = [];
  // Its tools are listed once: what its session says stays the same.
  const repairOf = (runConfigurationId?: string) =>
    storyPreviewRepair(
      {
        connection: () => connection,
        repairInitialization: async () => {
          // Chosen while the repair was being worked out.
          row.runConfigurationId = chosen;
          return {
            session: "task",
            classification: "repairable_initialization",
            reason: "A database service was introduced.",
            previewManifest: manifest("repaired"),
            runConfigurations: [],
          };
        },
        applyPreviewInitialization: async (input) => {
          applied.push(input.runConfigurationId);
          return { status: "applied" };
        },
      },
      {
        ...story,
        initialization: {
          ...story.initialization,
          ...(runConfigurationId ? { runConfigurationId } : {}),
        },
      },
    )!;
  let chosen: string | null = null;

  // None chosen yet: none, or the one its session has.
  const unnamed = repairOf();
  const named = repairOf("named");
  await unnamed(preview);
  await named(preview);
  assert.deepEqual(applied.splice(0), [undefined, "named"]);

  // The story's own comes first, and is read again at each repair.
  for (const own of ["admin", "web"]) {
    chosen = own;
    await unnamed(preview);
    await named(preview);
    assert.deepEqual(applied.splice(0), [own, own]);
  }

  // The session's serves when the story cannot be read.
  const answered = api.fail(() => true, true);
  await unnamed(preview);
  await named(preview);
  answered();
  connection = undefined;
  await named(preview);
  assert.deepEqual(applied, [undefined, "named", "named"]);
});

test("a repair without a new setup applies nothing", async () => {
  let applied = false;
  const repair = storyPreviewRepair(
    {
      repairInitialization: async () => ({
        session: "task",
        classification: "project_code_failure",
        reason: "The app crashes on start.",
      }),
      applyPreviewInitialization: async () => {
        applied = true;
        return { status: "applied" };
      },
    },
    story,
  );
  assert.equal((await repair!(preview)).status, "not_repairable");
  assert.equal(applied, false);
});

test("no repair is offered without its services or a saved setup", () => {
  const run = async () => ({ status: "applied" as const });
  assert.equal(
    storyPreviewRepair({ applyPreviewInitialization: run }, story),
    undefined,
  );
  assert.equal(
    storyPreviewRepair(
      {
        applyPreviewInitialization: run,
        repairInitialization: async () => ({}) as never,
      },
      undefined,
    ),
    undefined,
  );
});
