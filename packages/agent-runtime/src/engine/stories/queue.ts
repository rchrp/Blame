// Which queued stories start, and why the others wait. Pure: the story
// service applies it to the stories it holds. There is no cap on how many
// agents work at once: every story that can start, starts.

import { usageResetAt } from "@blame/engine-client/usage-reset";
import type { EngineSessionStatus } from "../protocol.js";
import type { ProjectInitialization } from "./api.js";
import { readyForAgent, type HostStory } from "./story.js";
import type { StoryRunMode, StoryWaitReason } from "../story-protocol.js";

/** The queued stories whose agent can start, oldest first. */
export function queuedStories(stories: readonly HostStory[]) {
  return stories
    .filter(readyForAgent)
    .sort(
      (left, right) =>
        new Date(left.createdAt).getTime() -
        new Date(right.createdAt).getTime(),
    );
}

/**
 * Whether the stories a story starts after are done (merged). One that was
 * discarded or no longer exists means it never starts: that dependency
 * will not be done.
 */
export function dependencyWait(
  story: Pick<HostStory, "id" | "startsAfter">,
  projectStories: readonly (Pick<HostStory, "id" | "status"> &
    Partial<Pick<HostStory, "storyNumber" | "title">>)[],
): StoryWaitReason | undefined {
  const ids = [...new Set(story.startsAfter ?? [])].filter(
    (id) => id !== story.id,
  );
  if (!ids.length) return undefined;
  const byId = new Map(projectStories.map((item) => [item.id, item]));
  const dropped = ids.filter((id) => {
    const dependency = byId.get(id);
    return !dependency || dependency.status === "discarded";
  });
  const named = (storyIds: string[]) =>
    storyIds.map((id) => {
      const dependency = byId.get(id);
      return dependency
        ? {
            id,
            storyNumber: dependency.storyNumber,
            title: dependency.title,
            status: dependency.status,
          }
        : { id };
    });
  if (dropped.length)
    return {
      kind: "dependency-dropped",
      storyIds: dropped,
      stories: named(dropped),
    };
  const pending = ids.filter((id) => byId.get(id)?.status !== "done");
  return pending.length
    ? { kind: "dependencies", storyIds: pending, stories: named(pending) }
    : undefined;
}

// A run that stopped reporting (Blame quit, a crash) must not hold stories
// back: after this long without news it counts as stopped.
const staleInitializationMs = 15 * 60_000;

/**
 * What a queued story does with the project's preview environment. Direct
 * stories need none. The others wait while it is prepared, and without
 * one (it failed, never ran, or stopped reporting) they run Direct instead
 * of waiting forever.
 */
export function initializationDecision(
  initialization: ProjectInitialization | null | undefined,
  mode: StoryRunMode,
  now = Date.now(),
  /** A window is preparing it now, whatever the API says yet. */
  runningHere = false,
): "start" | "wait" | "run-direct" {
  // Neither needs the preview environment: Direct runs in the project
  // folder, a host story in a worktree of its own on the person's computer.
  if (mode === "direct" || mode === "host") return "start";
  if (initialization?.status === "done" && initialization.previewManifest)
    return "start";
  if (runningHere) return "wait";
  if (initialization?.status === "running") {
    const reportedAt = Date.parse(
      initialization.updatedAt ?? initialization.createdAt,
    );
    if (
      Number.isFinite(reportedAt) &&
      now - reportedAt <= staleInitializationMs
    )
      return "wait";
  }
  return "run-direct";
}

// Phases of the Blame Runtime during which a new Local Container story waits.
const runtimeBusyPhases = new Set([
  "checking",
  "stopped",
  "starting",
  "update-pending",
  "installing",
  "updating",
  "repairing",
]);

/**
 * Whether a story can start given the Blame Runtime: only Local Container
 * stories need it. A runtime that is starting or updating is waited for; a
 * missing or broken one must be installed or repaired first.
 */
export function runtimeWait(
  mode: StoryRunMode,
  phase: string,
): StoryWaitReason | undefined {
  if (mode !== "local-container") return undefined;
  if (phase === "ready" || phase === "unavailable") return undefined;
  if (runtimeBusyPhases.has(phase)) return { kind: "runtime", phase };
  return { kind: "needs-runtime", phase };
}

/**
 * How long a story waits before the queue looks at it again by itself. Every
 * reason has one, so a queue that cannot start a story never spins on it;
 * a change the service hears of (a sync, a story done) looks sooner.
 */
export function retryDelay(reason: StoryWaitReason): number {
  switch (reason.kind) {
    case "initialization":
    case "runtime":
      return 5_000;
    default:
      return 30_000;
  }
}

/** How long after a plan's stated reset a paused story picks up again. */
export const limitResumeMarginMs = 60_000;

/**
 * When a story paused by a used-up plan picks up again: a minute after the
 * plan resets, as its provider said when the turn failed. None for any
 * other pause, or when the reset was not said.
 */
export function limitResumeAt(
  story: Pick<HostStory, "status" | "agentStatus">,
  status: EngineSessionStatus | undefined,
): number | undefined {
  if (story.status !== "in-progress" || story.agentStatus !== "Paused")
    return undefined;
  const outcome = status?.lastOutcome;
  if (outcome?.status !== "failed" || outcome.error.kind !== "usage_limit")
    return undefined;
  const reset = usageResetAt(
    outcome.error,
    status?.lastEndedAtMs ?? Date.now(),
  );
  return reset ? reset.getTime() + limitResumeMarginMs : undefined;
}

// One story at a time works on the person's computer itself (a host
// story): they would share its GPU, ports and memory, and the person
// follows each one.

/** Whether a host story works now, or starts. */
export function hostStoryWorking(
  projects: Iterable<[string, readonly HostStory[]]>,
  starting: ReadonlyMap<string, unknown>,
) {
  for (const [, stories] of projects)
    for (const story of stories) {
      if (starting.has(story.id) && story.runMode === "host") return true;
      if (
        story.workspaceMode === "host" &&
        story.status === "in-progress" &&
        story.agentStatus === "Running"
      )
        return true;
    }
  return false;
}

/**
 * For one pass of the queue: a host story that may start takes the seat
 * (nothing to wait for), the next one waits for it.
 */
export function hostSeat(
  projects: Iterable<[string, readonly HostStory[]]>,
  starting: ReadonlyMap<string, unknown>,
) {
  let taken = hostStoryWorking(projects, starting);
  return (story: HostStory): StoryWaitReason | undefined => {
    if (story.runMode !== "host") return undefined;
    if (taken) return { kind: "host-busy" };
    taken = true;
    return undefined;
  };
}

// How a write a story must not miss is tried again.
const durableDelays = [1_000, 3_000, 7_000];

/** A write a story must not miss: tried again before it gives up. */
export async function durably<T>(write: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await write();
    } catch (error) {
      const wait = durableDelays[attempt];
      if (wait === undefined) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}
