// Where an epic's stories run, and what the person must allow first: a
// story on their own computer always, and the rest when the epic asks
// before launching (docs/orchestrator.md, "Approvals").

import { arch, cpus, platform, totalmem } from "node:os";

/**
 * The engine's approval request for `create_stories`, `update_story` or
 * `approve_story`: allowed at once, or the person's (`undefined`).
 */
export function launchApproval(
  tool: string,
  input: Record<string, unknown>,
  askBeforeLaunch: boolean,
): "approved" | undefined {
  // A story on the person's computer is always theirs to allow.
  if (tool === "create_stories" && placesOnHost(input)) return undefined;
  if (!askBeforeLaunch) return "approved";
  if (tool === "create_stories") {
    const stories = Array.isArray(input.stories) ? input.stories : [];
    if (
      stories.length &&
      stories.every((story) => (story as { hold?: unknown })?.hold === true)
    )
      return "approved";
  }
  if (tool === "update_story" && input.queue !== true) return "approved";
  return undefined;
}

function placesOnHost(input: Record<string, unknown>) {
  const stories = Array.isArray(input.stories) ? input.stories : [];
  return stories.some(
    (story) => (story as { placement?: unknown })?.placement === "host",
  );
}

/** Where a story can run, as `epic_board` tells the orchestrator. */
export function storyEnvironments() {
  const os = { darwin: "macOS", win32: "Windows", linux: "Linux" }[
    platform() as "darwin" | "win32" | "linux"
  ];
  const cpu = cpus()[0]?.model.trim();
  const memory = Math.round(totalmem() / 2 ** 30);
  const gpu =
    platform() === "darwin" && arch() === "arm64"
      ? "Apple Silicon GPU (Metal)"
      : "its own GPU, if it has one";
  return {
    isolated:
      "a worktree in Blame Runtime's Linux VM: no GPU, software rendering only, no system packages; the default",
    host: `a worktree on the person's computer itself: ${os ?? platform()} ${arch()}${cpu ? `, ${cpu}` : ""}, ${memory} GB, ${gpu}; only with placement host, a reason and their approval, one story at a time, no managed preview`,
  };
}
