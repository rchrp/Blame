// Stories paused because the model's plan ran out pick up again a minute
// after it resets, once: unless the person or its epic did something with
// the story meanwhile (it no longer waits paused with that error). And what
// the service tells of a story's ended turn.

import type { EngineSessionStatus } from "../protocol.js";
import type { StoryTurnEnded } from "../story-protocol.js";
import { limitResumeAt } from "./queue.js";
import type { HostStory } from "./story.js";

type Resume = (storyId: string, still: () => boolean) => Promise<unknown>;

export class LimitResumes {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly resume: Resume,
    private readonly current: (storyId: string) => HostStory | undefined,
  ) {}

  /** After a story's settling: its resume set, kept, or dropped. */
  note(story: HostStory, status: EngineSessionStatus | undefined) {
    const at = limitResumeAt(story, status);
    if (at === undefined) {
      this.drop(story.id);
      return;
    }
    if (this.timers.has(story.id)) return;
    const error = story.agentLastError;
    const timer = setTimeout(
      () => {
        this.timers.delete(story.id);
        void this.resume(story.id, () => {
          const now = this.current(story.id);
          return (
            now?.agentStatus === "Paused" &&
            now.status === "in-progress" &&
            now.agentLastError === error
          );
        }).catch((cause: unknown) =>
          console.error(
            "Stories:",
            cause instanceof Error ? cause.message : String(cause),
          ),
        );
      },
      Math.max(0, at - Date.now()),
    );
    timer.unref?.();
    this.timers.set(story.id, timer);
  }

  stop() {
    for (const id of [...this.timers.keys()]) this.drop(id);
  }

  private drop(storyId: string) {
    const timer = this.timers.get(storyId);
    if (timer) clearTimeout(timer);
    this.timers.delete(storyId);
  }
}

/** A story's ended turn as its listeners hear it (the orchestrator, the windows). */
export function turnEndedEvent(
  story: HostStory,
  payload: StoryTurnEnded["story"],
  status: EngineSessionStatus,
  ended: NonNullable<EngineSessionStatus["endedTurns"]>[number],
): StoryTurnEnded {
  return {
    storyId: story.id,
    projectId: story.projectId,
    session: status.session,
    turn: ended.turn,
    story: payload,
    outcome: ended.outcome,
    ...(ended.reply ? { lastReply: ended.reply } : {}),
    ...(ended.filesChanged === undefined
      ? {}
      : { filesChanged: ended.filesChanged }),
    spentMicroUsd: status.spentMicroUsd,
    unpricedRequests: status.unpricedRequests,
  };
}
