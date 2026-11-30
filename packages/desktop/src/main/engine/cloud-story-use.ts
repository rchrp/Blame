// When a Cloud Sandbox story's sandbox is awake, and what is said or done
// without it. It costs while it is awake: it is woken for its agent's work
// and for what a person does with the story, never for what a card reads or
// for a story that only leaves the queue.

import type {
  EngineHostEvent,
  StoryDependency,
  StoryStartStep,
} from "@blame/agent-runtime/engine-protocol";
import type { CloudStory } from "./cloud-story-sandbox.ts";

type QueueState = Extract<EngineHostEvent, { type: "story-queue" }>["queue"];

/** A Cloud Sandbox story, as the windows know it. */
export type CloudStoryState = CloudStory & {
  status?: string;
  agentStatus?: string | null;
  /** Stories it starts after that are not done: none has no sandbox yet. */
  waitsFor?: StoryDependency[];
};

/** Its agent works, or may start: its sandbox is woken, and again if it sleeps. */
export function cloudActive(story: CloudStoryState) {
  if (story.status === "in-progress") return story.agentStatus === "Running";
  return story.status === "ready" && !story.waitsFor?.length;
}

/**
 * What its card says until its sandbox's server tells its own queue: the
 * step its start is at, why it waits, or why it last failed, which stays
 * while it is tried again.
 */
export function cloudQueue(
  story: CloudStoryState,
  { failure, step }: { failure?: string; step?: StoryStartStep } = {},
): QueueState {
  const at =
    story.status === "ready" && !story.waitsFor?.length ? step : undefined;
  const reason = waitReason(story, failure, at);
  return {
    waiting: reason
      ? [
          {
            storyId: story.storyId,
            projectId: story.projectId,
            title: story.title,
            reason,
          },
        ]
      : [],
    starting: at ? [story.storyId] : [],
    steps: at ? { [story.storyId]: at } : {},
    localRunning: 0,
  };
}

function waitReason(
  story: CloudStoryState,
  failure: string | undefined,
  step: StoryStartStep | undefined,
): QueueState["waiting"][number]["reason"] | undefined {
  if (story.status !== "ready") return undefined;
  const stories = story.waitsFor ?? [];
  if (stories.length) {
    const dropped = stories.filter(
      ({ status }) => !status || status === "discarded",
    );
    const named = dropped.length ? dropped : stories;
    return {
      kind: dropped.length ? "dependency-dropped" : "dependencies",
      storyIds: named.map(({ id }) => id),
      stories: named,
    };
  }
  if (failure) return { kind: "error", message: failure };
  return step ? undefined : { kind: "cloud-sandbox" };
}

// What a card reads of a session: a sleeping sandbox runs no turn.
const answers = new Map<string, unknown>([
  ["status", []],
  ["unfollow", null],
]);

/** A sleeping sandbox's answer to a call not worth waking it for. */
export function answerAsleep(method: string) {
  return answers.has(method) ? { answer: answers.get(method) } : undefined;
}

const queueMoves = new Set([
  "storyEnqueue",
  "storyToBacklog",
  "storyDiscard",
  "storyDelete",
]);

/** A story's move in or out of the queue: the account keeps it, with or without its sandbox. */
export function movesQueue(method: string) {
  return queueMoves.has(method);
}
