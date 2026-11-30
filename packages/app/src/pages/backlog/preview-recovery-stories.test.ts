import assert from "node:assert/strict"
import test from "node:test"

import type { UserStory } from "../../components/backlog/data/backlog-data.ts"
import {
  previewRecoveryStateKey,
  previewRecoveryStories,
  usesBlameRuntime,
} from "./preview-recovery-stories.ts"

function story(fields: Partial<UserStory>) {
  return {
    id: "story",
    previewUrl: "http://localhost:3000",
    runConfigurationId: "web",
    status: "in-review",
    worktree: "/worktrees/story",
    ...fields,
  } as UserStory
}

// Opening Blame, then every 30 seconds: each call about the folder of a
// Cloud Sandbox story goes to its sandbox, which it wakes.
test("recovery asks nothing of a Cloud Sandbox story, whatever is known of it", () => {
  for (const status of ["in-progress", "in-review"] as const)
    for (const agentStatus of ["Running", "Paused", null] as const)
      for (const place of [
        { runMode: "vercel-compose", workspaceMode: "cloud-mirror" },
        // The windows place a story in its sandbox by its run mode alone.
        { runMode: "vercel-compose", workspaceMode: null },
        { runMode: "vercel-compose", workspaceMode: "local-container" },
        { runMode: null, workspaceMode: "cloud-mirror" },
      ] as const) {
        const stories = [story({ ...place, agentStatus, status })]
        for (const hidden of [false, true])
          assert.deepEqual(previewRecoveryStories(stories, hidden), [])
        assert.equal(previewRecoveryStateKey(stories), "")
      }
})

test("recovery keeps up the previews of this computer and of the person's servers", () => {
  const stories = [
    story({ id: "local", workspaceMode: "local-container" }),
    story({
      id: "server",
      runMode: "local-container",
      runnerId: "server:abcdefghijkl",
      workspaceMode: "local-container",
    }),
    story({
      agentStatus: "Running",
      id: "working",
      status: "in-progress",
      workspaceMode: "local-container",
    }),
    story({ id: "cloud", workspaceMode: "cloud-mirror" }),
    story({ id: "done", status: "done", workspaceMode: "local-container" }),
    story({ id: "no-worktree", worktree: null }),
    story({ id: "no-preview", previewUrl: null, runConfigurationId: null }),
  ]
  const recovered = (hidden: boolean) =>
    previewRecoveryStories(stories, hidden).map(({ id }) => id)
  assert.deepEqual(recovered(false), ["local", "server", "working"])
  assert.deepEqual(recovered(true), ["working"])
})

test("only this computer's containers need its Blame Runtime", () => {
  const uses = (
    workspaceMode: UserStory["workspaceMode"],
    runnerId?: string | null
  ) => usesBlameRuntime({ runnerId, workspaceMode })
  assert.equal(uses("local-container"), true)
  assert.equal(uses("local-container", null), true)
  // It would never be prepared without one, or would start one for nothing.
  assert.equal(uses("local-container", "server:abcdefghijkl"), false)
  assert.equal(uses("cloud-mirror"), false)
  assert.equal(uses("direct"), false)
})
