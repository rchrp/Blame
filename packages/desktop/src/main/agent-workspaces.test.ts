import assert from "node:assert/strict";
import test from "node:test";
import {
  agentWorksInRuntime,
  watchAgentWorkspaces,
} from "./agent-workspaces.ts";

const inVm = (workspace: string) => workspace.startsWith("/vm/");

test("an engine turn running in the runtime VM counts as its use", () => {
  let running: string[] = [];
  watchAgentWorkspaces(() => running);
  assert.equal(agentWorksInRuntime(inVm), false);
  running = ["/Users/me/project/.worktrees/story"];
  assert.equal(agentWorksInRuntime(inVm), false);
  running = ["/vm/worktrees/DSX/story-US-006"];
  assert.equal(agentWorksInRuntime(inVm), true);
  running = [];
  assert.equal(agentWorksInRuntime(inVm), false);
});
