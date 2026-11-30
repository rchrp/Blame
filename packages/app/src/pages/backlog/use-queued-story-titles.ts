import * as React from "react"

import type {
  UserStory,
  UserStoryUpdate,
} from "@/components/backlog/data/backlog-data"
import {
  storyQueueEntry,
  subscribeStoryQueue,
} from "@/components/backlog/data/story-queue-store"
import { storyPlace } from "@/components/backlog/lifecycle/story-place"
import { reportModelLimit } from "@/components/model/model-limit-notice"
import type { useModelSelection } from "@/components/model/model-selection"
import { useProjectInitialization } from "@/components/project-initialization/use-project-initialization"
import { useCloudAuth } from "@/context/cloud-auth"
import { usePlatform } from "@/context/platform"
import { useProjects } from "@/context/projects"
import {
  engineModelChoice,
  generateAgentTitleSelection,
} from "@/lib/agent-title-generation"
import { readStoryRunMode } from "@/lib/runtime-preference"
import { useLatestCallback } from "@/lib/use-latest-callback"
import {
  lateTitleUpdate,
  queuedStoryNeedsTitle,
  startWasTried,
  titleStillNames,
  type GeneratedStoryTitle,
} from "./queued-story-title"

type LateTitle = {
  configurations: readonly { id: string }[]
  generated?: GeneratedStoryTitle
  saving: boolean
  tried: boolean
}

// Shown as being written for this long at most, whether its model is slow
// or its story's start holds it back: it then shows once it is saved.
const writingShownMs = 15_000

/**
 * Writes the title of a queued story that has none, next to its start: the
 * story is already in the queue. A title that could not be written leaves
 * the story as it is, and one that comes while a start may still name its
 * worktree after it is kept until then (queued-story-title.ts).
 */
export function useQueuedStoryTitles({
  selection,
  stories,
  update,
}: {
  selection: Pick<
    ReturnType<typeof useModelSelection>,
    "currentModel" | "currentVariant"
  >
  stories: readonly UserStory[]
  /** Writes what the update gives of the story as it is by then. */
  update(
    story: UserStory,
    next: (latest: UserStory) => UserStoryUpdate | undefined
  ): Promise<UserStory>
}) {
  const auth = useCloudAuth()
  const platform = usePlatform()
  const projectPath = useProjects().activeProject?.path
  const runConfigurations =
    useProjectInitialization()?.initialization?.runConfigurations
  const titles = React.useRef(new Map<string, LateTitle>())
  const [writing, setWriting] = React.useState(() => new Set<string>())
  const show = React.useCallback((storyId: string, shown: boolean) => {
    setWriting((current) => {
      if (current.has(storyId) === shown) return current
      const next = new Set(current)
      if (shown) next.add(storyId)
      else next.delete(storyId)
      return next
    })
  }, [])

  const settle = useLatestCallback(() => {
    for (const [storyId, late] of titles.current) {
      const story = stories.find(({ id }) => id === storyId)
      // Another project is open: it waits there for its story.
      if (!story) continue
      const queue = storyQueueEntry(storyId)
      late.tried ||= startWasTried(queue)
      const { configurations, generated } = late
      if (!generated || late.saving) continue
      if (
        titleStillNames({
          place: storyPlace(story, readStoryRunMode()),
          queue,
          story,
          tried: late.tried,
        })
      )
        continue
      late.saving = true
      void update(story, (latest) =>
        lateTitleUpdate(latest, generated, configurations)
      ).then(
        () => {
          titles.current.delete(storyId)
          show(storyId, false)
        },
        // Kept for the next change; its story works without it.
        () => {
          late.saving = false
          show(storyId, false)
        }
      )
    }
  })
  React.useEffect(() => settle(), [settle, stories])
  React.useEffect(() => subscribeStoryQueue(settle), [settle])

  const write = useLatestCallback((story: UserStory) => {
    const engine = platform.engine
    const model = engineModelChoice(selection)
    const configurations = runConfigurations ?? []
    if (
      titles.current.has(story.id) ||
      !queuedStoryNeedsTitle(story, configurations) ||
      !story.summary.trim() ||
      !projectPath ||
      !engine ||
      !model ||
      auth.status !== "authenticated"
    )
      return
    const late: LateTitle = { configurations, saving: false, tried: false }
    titles.current.set(story.id, late)
    show(story.id, true)
    window.setTimeout(() => {
      if (titles.current.get(story.id) === late) show(story.id, false)
    }, writingShownMs)
    void generateAgentTitleSelection(engine, {
      context: "user-story",
      model,
      projectId: story.projectId,
      prompt: story.summary,
      runConfigurations: configurations,
      workspace: projectPath,
    }).then(
      (generated) => {
        late.generated = generated
        settle()
      },
      (error: unknown) => {
        titles.current.delete(story.id)
        show(story.id, false)
        reportModelLimit("Title generation", error)
      }
    )
  })

  const isWriting = React.useCallback(
    (story: Pick<UserStory, "id">) => writing.has(story.id),
    [writing]
  )
  return { isWriting, write }
}
