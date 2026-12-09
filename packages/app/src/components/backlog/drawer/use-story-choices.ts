import * as React from "react"

import type {
  UserStory,
  UserStoryUpdate,
} from "@/components/backlog/data/backlog-data"
import type { Ambition } from "@/lib/personalization"
import { reportError } from "@/lib/report-error"
import type { StoryRunMode } from "@/lib/runtime-preference"

/**
 * The choices made in a story's composer: where it runs, the branch it
 * starts from, the stories it starts after and how far its agent goes. A
 * story's own are saved at once; one that could not be goes back to what the
 * story has, and says why. A new story's wait for its creation.
 */
export function useStoryChoices({
  initialStartsAfter,
  onUpdate,
  story,
}: {
  initialStartsAfter?: string[] | null
  onUpdate: (story: UserStory, input: UserStoryUpdate) => Promise<UserStory>
  /** None for a new story. */
  story: UserStory | undefined
}) {
  // A host story's place is the orchestrator's, never a choice here.
  const [runMode, setRunMode] = React.useState<StoryRunMode | null>(
    personChoice(story?.runMode)
  )
  const [runner, setRunner] = React.useState<string | null>(
    story?.runnerId ?? null
  )
  const [targetBranch, setTargetBranch] = React.useState<string | null>(
    story?.targetBranch ?? null
  )
  const [newStartsAfter, setNewStartsAfter] = React.useState<string[]>(
    initialStartsAfter ?? []
  )
  const [ambition, setAmbition] = React.useState<Ambition | null>(
    story?.ambition ?? null
  )

  function save(choice: UserStoryUpdate, restore: (story: UserStory) => void) {
    if (!story) return
    void onUpdate(story, choice).catch((error: unknown) => {
      restore(story)
      reportError("Couldn't save this choice", error)
    })
  }

  return {
    ambition,
    newStartsAfter,
    runMode,
    runner,
    targetBranch,
    // Kept with the story, and told to its agent from the next turn on.
    changeAmbition(next: Ambition | null) {
      setAmbition(next)
      save({ ambition: next }, ({ ambition }) => setAmbition(ambition ?? null))
    },
    changeRunMode(next: StoryRunMode, nextRunner: string | null) {
      setRunMode(next)
      setRunner(nextRunner)
      save({ runMode: next, runnerId: nextRunner }, (story) => {
        setRunMode(personChoice(story.runMode))
        setRunner(story.runnerId ?? null)
      })
    },
    // The first run locks it with the story's worktree.
    changeTargetBranch(next: string) {
      setTargetBranch(next)
      save({ targetBranch: next }, ({ targetBranch }) =>
        setTargetBranch(targetBranch ?? null)
      )
    },
    // The API's refusal reaches its field.
    async changeStartsAfter(next: string[]) {
      if (story) await onUpdate(story, { startsAfter: next })
      else setNewStartsAfter(next)
    },
  }
}

function personChoice(mode: UserStory["runMode"] | undefined) {
  return mode === "host" ? null : (mode ?? null)
}
