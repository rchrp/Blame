import assert from "node:assert/strict";
import test from "node:test";
import {
  answerAsleep,
  cloudActive,
  cloudQueue,
  movesQueue,
  type CloudStoryState,
} from "./cloud-story-use.ts";

const story = (state: Partial<CloudStoryState>): CloudStoryState => ({
  storyId: "story-1",
  projectId: "project-1",
  title: "Greeting",
  ...state,
});
const working = { id: "story-0", status: "in-progress", title: "First" };

test("a sandbox is awake for its agent's work only, never for a story that waits or rests", () => {
  assert.equal(cloudActive(story({ status: "ready" })), true);
  assert.equal(
    cloudActive(story({ status: "in-progress", agentStatus: "Running" })),
    true,
  );
  // It cannot start yet: no sandbox runs until the other story is done.
  assert.equal(
    cloudActive(story({ status: "ready", waitsFor: [working] })),
    false,
  );
  assert.equal(
    cloudActive(story({ status: "in-progress", agentStatus: "Paused" })),
    false,
  );
  for (const status of ["backlog", "in-review", "done", "discarded"])
    assert.equal(cloudActive(story({ status })), false);
});

test("a queued story's card says its sandbox starts, why it cannot, or what it starts after", () => {
  const reason = (state: Partial<CloudStoryState>, failure?: string) =>
    cloudQueue(story({ status: "ready", ...state }), { failure }).waiting[0]
      ?.reason;
  assert.deepEqual(reason({}), { kind: "cloud-sandbox" });
  assert.deepEqual(reason({}, "Preview engine is not prepared."), {
    kind: "error",
    message: "Preview engine is not prepared.",
  });
  assert.deepEqual(reason({ waitsFor: [working] }), {
    kind: "dependencies",
    storyIds: ["story-0"],
    stories: [working],
  });
  assert.deepEqual(reason({ waitsFor: [working, { id: "deleted" }] }), {
    kind: "dependency-dropped",
    storyIds: ["deleted"],
    stories: [{ id: "deleted" }],
  });
  // Out of the queue, its card says nothing of it.
  assert.deepEqual(reason({ status: "backlog" }, "failed"), undefined);
});

test("a queued story's card says what its start does, and why its last try failed meanwhile", () => {
  const queue = (
    state: Partial<CloudStoryState>,
    told: Parameters<typeof cloudQueue>[1],
  ) => {
    const { waiting, starting, steps } = cloudQueue(
      story({ status: "ready", ...state }),
      told,
    );
    return [waiting.map(({ reason }) => reason.kind), starting, steps];
  };
  assert.deepEqual(queue({}, { step: "machine" }), [
    [],
    ["story-1"],
    { "story-1": "machine" },
  ]);
  assert.deepEqual(queue({}, { step: "workspace", failure: "No quota." }), [
    ["error"],
    ["story-1"],
    { "story-1": "workspace" },
  ]);
  // It waits for another story, or left the queue: nothing starts.
  assert.deepEqual(queue({ waitsFor: [working] }, { step: "machine" }), [
    ["dependencies"],
    [],
    {},
  ]);
  assert.deepEqual(queue({ status: "in-progress" }, { step: "machine" }), [
    [],
    [],
    {},
  ]);
});

test("a sleeping sandbox is not woken for a card, nor for a move of the queue", () => {
  assert.deepEqual(answerAsleep("status"), { answer: [] });
  assert.equal(answerAsleep("storySend"), undefined);
  assert.equal(answerAsleep("follow"), undefined);
  for (const move of [
    "storyEnqueue",
    "storyToBacklog",
    "storyDiscard",
    "storyDelete",
  ])
    assert.equal(movesQueue(move), true);
  assert.equal(movesQueue("storyApprove"), false);
});
