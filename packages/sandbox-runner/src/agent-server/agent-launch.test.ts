import assert from "node:assert/strict";
import test from "node:test";
import { launchAgent } from "./agent-launch.js";

const there = {
  storyId: "story-1",
  branch: "blame/story-1",
  targetBranch: "main",
  head: "abc",
};
const project = {
  downloadUrl: "https://s3.example.test/project",
  targetBranch: "main",
  branch: "blame/story-1",
};

function steps(state: typeof there | null = null) {
  const calls: string[] = [];
  return {
    calls,
    projectState: async () => state,
    importProject: async (given: { storyId: string }) => {
      calls.push(`import ${given.storyId}`);
      return { ...there, imported: true };
    },
    startServer: async () => {
      calls.push("start");
      return {
        running: true,
        started: true,
        generation: 0,
        sandboxPort: 43_901,
        sessionId: "session",
      };
    },
  };
}

test("a new sandbox gets its story's project, then its agent", async () => {
  const fresh = steps();
  const launched = await launchAgent({ storyId: "story-1", project }, fresh);
  assert.deepEqual(fresh.calls, ["import story-1", "start"]);
  assert.equal(launched.launched, true);
  assert.equal(launched.project?.storyId, "story-1");
});

test("a sandbox with its story's work keeps it, whatever comes with the request", async () => {
  for (const given of [undefined, project]) {
    const kept = steps(there);
    const launched = await launchAgent(
      { storyId: "story-1", project: given },
      kept,
    );
    assert.deepEqual(kept.calls, ["start"]);
    assert.deepEqual(launched.project, { ...there, imported: false });
  }
});

test("no agent starts with no project, or on another branch than the account's", async () => {
  const empty = steps();
  assert.deepEqual(await launchAgent({ storyId: "story-1" }, empty), {
    launched: false,
    project: null,
  });
  const other = steps(there);
  assert.deepEqual(
    await launchAgent(
      { storyId: "story-1", project: { ...project, targetBranch: "next" } },
      other,
    ),
    { launched: false, project: there },
  );
  assert.deepEqual([...empty.calls, ...other.calls], []);
});

test("another story's sandbox is refused", async () => {
  const other = steps(there);
  await assert.rejects(
    launchAgent({ storyId: "story-2", project }, other),
    { runnerCode: "AGENT_PROJECT_OTHER_STORY" },
  );
  assert.deepEqual(other.calls, []);
});
