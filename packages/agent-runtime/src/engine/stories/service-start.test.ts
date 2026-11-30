import assert from "node:assert/strict";
import test from "node:test";

import type { StoryQueueState } from "../story-protocol.js";
import {
  fakeApi,
  fakeHost,
  pause,
  preferences,
  row,
  service,
  settle,
  sync,
} from "./stories-fakes.test.js";

type Fake = ReturnType<typeof fakeHost>;
type FirstTurn = { projectInitialization?: { runConfigurationId?: string } };

/** The project has a preview environment, until the API's `restore`. */
function withInitialization(runConfigurations: unknown[]) {
  const answer = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) =>
    /\/initialization$/.test(String(url))
      ? new Response(
          JSON.stringify({
            data: {
              initialization: {
                status: "done",
                previewManifest: { services: [] },
                runConfigurations,
                createdAt: "2026-11-30T00:00:00.000Z",
                updatedAt: null,
              },
              practices: [],
            },
          }),
        )
      : answer(url, init)) as typeof fetch;
}

/** What the windows were told a story's start did, each change once. */
function told(fake: Fake, storyId: string) {
  const queues = fake.events.flatMap((event) =>
    event.type === "story-queue" ? [event.queue as StoryQueueState] : [],
  );
  const steps = queues.map((queue) => queue.steps?.[storyId]);
  for (const queue of queues)
    assert.deepEqual(Object.keys(queue.steps ?? {}), queue.starting);
  return steps.filter((step, index) => step !== steps[index - 1]);
}

// The same steps wherever a story runs: in the project's folder, in a local
// container, on the person's server, or in its cloud sandbox, whose machine
// is ready once its own host runs.
for (const [mode, runner, runMode, steps] of [
  ["Direct", undefined, "direct", ["machine", "workspace", "agent"]],
  [
    "a Local Container",
    undefined,
    "local-container",
    ["machine", "workspace", "agent"],
  ],
  [
    "the person's server",
    "server:vps",
    "local-container",
    ["machine", "workspace", "agent"],
  ],
  [
    "its Cloud Sandbox",
    "cloud:story",
    "vercel-compose",
    ["workspace", "agent"],
  ],
] as const)
  test(`a story that starts in ${mode} tells its steps, each once`, async () => {
    const api = fakeApi([
      row("story", "a", {
        runMode,
        ...(runner?.startsWith("server:") ? { runnerId: runner } : {}),
      }),
    ]);
    withInitialization([]);
    const fake = fakeHost();
    const { service: stories, close } = await service(
      Object.assign(fake.host, runner ? { runner } : {}),
    );
    try {
      await sync(stories, [{ id: "a", path: "/a" }], "window", {
        ...preferences,
        runMode,
        premium: true,
      });
      await settle(() => fake.calls.some(({ method }) => method === "send"));
      await settle(() => !stories.queueState().starting.length);
      assert.deepEqual(told(fake, "story").filter(Boolean), steps);
      // Once it started, no step is told.
      assert.deepEqual(stories.queueState().steps, {});
    } finally {
      await close();
      api.restore();
    }
  });

// Chosen next to the start, a story's run configuration may come during it,
// or after: its preview tools are listed once, for its first turn.
for (const [when, saved, expected] of [
  ["saved during the start is its first turn's", "web", "web"],
  ["still to come leaves what the request names", null, "desktop"],
] as const)
  test(`a run configuration ${when}`, async () => {
    const api = fakeApi([
      row("story", "a", {
        runConfigurationId: null,
        summary: "The Desktop app crashes",
      }),
    ]);
    withInitialization([
      { id: "web", name: "Web app", default: true, cwd: ".", scopes: ["web"] },
      { id: "desktop", name: "Desktop app", cwd: ".", scopes: ["desktop"] },
    ]);
    const fake = fakeHost();
    // The last thing it asks before the story is in progress.
    fake.host.desktop.gitIdentity = async () => {
      if (saved) api.stories.get("story")!.runConfigurationId = saved;
      return { available: true, configured: true };
    };
    const { service: stories, close } = await service(fake.host);
    try {
      await sync(stories, [{ id: "a", path: "/a" }]);
      await settle(() => fake.calls.some(({ method }) => method === "send"));
      const turns = fake.calls.flatMap(({ input, method }) =>
        method === "createSession" || method === "send"
          ? [input as { settings: FirstTurn | { settings: FirstTurn } }]
          : [],
      );
      assert.deepEqual(
        turns.map(({ settings }) => {
          const turn = "settings" in settings ? settings.settings : settings;
          return turn.projectInitialization?.runConfigurationId;
        }),
        [expected, expected],
      );
      // It only says what the first turn has: the story keeps its own.
      assert.equal(api.stories.get("story")!.runConfigurationId, saved);
    } finally {
      await close();
      api.restore();
    }
  });

test("a start reads its story and its project's setup at the same time", async () => {
  const api = fakeApi([row("story", "a")]);
  const isStory = ({ method, path }: { method: string; path: string }) =>
    method === "GET" && path === "/projects/user-stories/story";
  const release = api.hold(isStory);
  const fake = fakeHost();
  const { service: stories, close } = await service(fake.host);
  try {
    await sync(stories, [{ id: "a", path: "/a" }]);
    await settle(() =>
      api.requests.some(({ path }) => path === "/projects/a/initialization"),
    );
    assert.equal(api.requests.filter(isStory).length, 1);
    release();
    await settle(() => api.stories.get("story")!.agentStatus === "Running");
    assert.equal(
      api.requests.filter(({ path }) => path === "/projects/a/initialization")
        .length,
      1,
    );
  } finally {
    release();
    await close();
    api.restore();
  }
});

// On the person's server, asking who commits has the app send the project.
test("nothing of a story that cannot start is prepared, whatever was read ahead", async () => {
  const api = fakeApi([row("left", "a"), row("no-setup", "a")]);
  // One left the queue since it was listed; the other's setup is not read.
  const release = api.hold(({ path }) => path.endsWith("/left"));
  api.fail(({ path }) => path.endsWith("/initialization"), true);
  const fake = fakeHost();
  let identities = 0;
  fake.host.desktop.gitIdentity = async () => {
    identities += 1;
    return { available: true, configured: true };
  };
  const unhandled: unknown[] = [];
  const onUnhandled = (error: unknown) => unhandled.push(error);
  process.on("unhandledRejection", onUnhandled);
  const { service: stories, close } = await service(fake.host);
  try {
    await sync(stories, [{ id: "a", path: "/a" }]);
    Object.assign(api.stories.get("left")!, { status: "backlog" });
    release();
    await settle(() => !stories.queueState().starting.length);
    await pause(20);
    assert.deepEqual(
      stories
        .queueState()
        .waiting.map(({ storyId, reason }) => [storyId, reason.kind]),
      [["no-setup", "error"]],
    );
    assert.equal(identities, 0);
    assert.deepEqual(fake.order, []);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    await close();
    api.restore();
  }
});

test("a message's files are read while its session is made, and its turn waits for both", async () => {
  const api = fakeApi([
    row("story", "a", {
      fileAttachments: [
        {
          id: "file-1",
          name: "notes.txt",
          mediaType: "text/plain",
          size: 3,
        },
      ],
    }),
  ]);
  const release = api.hold(({ path }) => path === "/attachments/file-1");
  const fake = fakeHost();
  const { service: stories, close } = await service(fake.host);
  try {
    await sync(stories, [{ id: "a", path: "/a" }]);
    await settle(() =>
      fake.calls.some(({ method }) => method === "createSession"),
    );
    await settle(() => api.stories.get("story")!.agentStatus === "Running");
    assert.ok(api.requests.some(({ path }) => path === "/attachments/file-1"));
    assert.ok(!fake.calls.some(({ method }) => method === "send"));
    release();
    await settle(() => !stories.queueState().starting.length);
    // The fake API has no such file: the story goes back to the queue.
    assert.equal(api.stories.get("story")!.status, "ready");
    assert.ok(!fake.calls.some(({ method }) => method === "send"));
  } finally {
    release();
    await close();
    api.restore();
  }
});

// Its worktree is named by the first try: the next ones are told which it is,
// wherever the story runs, and whatever its title is by then.
for (const [where, runner] of [
  ["this computer", undefined],
  ["the person's server", "server:vps"],
] as const)
  test(`a start tried again on ${where} is given the branch and worktree of the first`, async () => {
    const api = fakeApi([
      row("story", "a", {
        runMode: "local-container",
        title: "Add login",
        ...(runner ? { runnerId: runner } : {}),
      }),
    ]);
    withInitialization([]);
    const fake = fakeHost();
    const asked: Array<Record<string, unknown>> = [];
    const first = {
      branch: "blame/story-US-001-add-login",
      worktree: "/worktrees/story-US-001-add-login",
    };
    Object.assign(fake.host.desktop, {
      createStoryWorktree: async (input: Record<string, unknown>) => {
        asked.push(input);
        return {
          ...first,
          targetBranch: "main",
          workspaceMode: "local-container",
        };
      },
    });
    let failures = 1;
    fake.host.desktop.prepareStoryTurn = async () => {
      if (failures-- > 0) throw new Error("the preview could not be synced");
      return null;
    };
    const { service: stories, close } = await service(
      Object.assign(fake.host, runner ? { runner } : {}),
    );
    try {
      await sync(stories, [{ id: "a", path: "/a" }], "window", {
        ...preferences,
        runMode: "local-container",
      });
      await settle(() =>
        stories
          .queueState()
          .waiting.some(({ reason }) => reason.kind === "error"),
      );
      assert.equal(api.stories.get("story")!.status, "ready");
      api.stories.get("story")!.title = "Sign in with a passkey";
      stories.retry("story");
      await settle(() => fake.calls.some(({ method }) => method === "send"));
      assert.deepEqual(
        asked.map(({ branch, title, worktree }) => ({
          branch: branch ?? null,
          title,
          worktree: worktree ?? null,
        })),
        [
          { branch: null, title: "Add login", worktree: null },
          { ...first, title: "Sign in with a passkey" },
        ],
      );
    } finally {
      await close();
      api.restore();
    }
  });

test("a story sent back or discarded is given no branch or worktree of before", async () => {
  for (const leave of ["toBacklog", "discard"] as const) {
    const api = fakeApi([
      row("story", "a", {
        ...{ agentStatus: null, engineSessionId: null, status: "in-review" },
        branch: "blame/story-US-001-story",
        workspaceMode: "local-container",
        worktree: "/worktrees/story-US-001-story",
      }),
    ]);
    const fake = fakeHost();
    const asked: Array<Record<string, unknown>> = [];
    const create = fake.host.desktop.createStoryWorktree!;
    fake.host.desktop.createStoryWorktree = async (input) => {
      asked.push({ ...input });
      return create(input);
    };
    const { service: stories, close } = await service(fake.host);
    try {
      await sync(stories, [{ id: "a", path: "/a" }]);
      if (leave === "discard")
        await stories.discard("story", "No longer needed");
      else await stories.toBacklog("story");
      await stories.enqueue("story");
      await settle(() => fake.calls.some(({ method }) => method === "send"));
      assert.deepEqual(fake.order, [
        "remove /worktrees/story-US-001-story",
        "create story",
      ]);
      assert.deepEqual(
        asked.map(({ branch, worktree }) => [branch, worktree]),
        [[null, null]],
      );
    } finally {
      await close();
      api.restore();
    }
  }
});
