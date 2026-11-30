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
import { keptStoryTitles, type KeptStoryTitle } from "./kept-story-titles"
import {
  lateTitleUpdate,
  missingUserStoryTitle,
  nextTitleStep,
  queuedStoryNeedsTitle,
  requestMark,
  startWasTried,
} from "./queued-story-title"

// Shown as being written for this long at most, whether its model is slow
// or its story's start holds it back: it then shows once it is saved.
const writingShownMs = 15_000

/**
 * Writes the title of a queued story that has none, and picks its run
 * configuration, next to its start: the story is already in the queue. What
 * could not be written leaves the story as it is. Until they are saved they
 * are kept (kept-story-titles.ts), and what to do with them is worked out
 * again whenever something changes (nextTitleStep).
 */
export function useQueuedStoryTitles({
  backlog,
  selection,
}: {
  backlog: {
    error?: string
    loading: boolean
    projectId?: string
    stories: readonly UserStory[]
    /** Writes what the update gives of the story as it is by then. */
    update(
      story: UserStory,
      next: (latest: UserStory) => UserStoryUpdate | undefined
    ): Promise<UserStory>
  }
  selection: Pick<
    ReturnType<typeof useModelSelection>,
    "currentModel" | "currentVariant"
  >
}) {
  const auth = useCloudAuth()
  const platform = usePlatform()
  const projectPath = useProjects().activeProject?.path
  const environment = useProjectInitialization()
  const runConfigurations = environment?.initialization?.runConfigurations
  // The request this window waits an answer for, and what it is saving.
  const asking = React.useRef(new Map<string, string>())
  const saving = React.useRef(new Set<string>())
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
  const { error, loading, projectId, stories } = backlog
  // What there is to choose from is known, or that there is nothing.
  const choosable = environment?.projectId === projectId

  const settle = useLatestCallback(() => {
    const now = Date.now()
    let again: number | undefined
    for (const [storyId, kept] of keptStoryTitles.entries()) {
      const queue = storyQueueEntry(storyId)
      const tried = kept.tried || startWasTried(queue)
      if (tried && !kept.tried) keptStoryTitles.update(storyId, { tried })
      // Another project is open, or this one's stories are not read: it
      // waits for its story.
      if (kept.projectId !== projectId || loading || error) continue
      const story = stories.find(({ id }) => id === storyId)
      const step = nextTitleStep({
        asking: asking.current.get(storyId) === kept.request,
        kept: { ...kept, tried },
        now,
        place: story ? storyPlace(story, readStoryRunMode()) : "local",
        queue,
        story,
      })
      if (step.do === "forget") forget(storyId)
      // As the story is now, with the run configurations there are now.
      if (step.do === "ask" && story && choosable) write(story)
      if (step.do === "save" && story) save(story, kept, step.named)
      if (step.do === "wait" && step.until !== undefined)
        again = Math.min(again ?? step.until, step.until)
    }
    return again === undefined ? undefined : Math.max(1_000, again - now)
  })
  React.useEffect(() => {
    let timer: number | undefined
    const run = () => {
      const delay = settle()
      timer = delay === undefined ? undefined : window.setTimeout(run, delay)
    }
    run()
    return () => window.clearTimeout(timer)
  }, [choosable, error, loading, projectId, settle, stories])
  React.useEffect(() => subscribeStoryQueue(settle), [settle])

  function forget(storyId: string) {
    keptStoryTitles.forget(storyId)
    show(storyId, false)
  }

  function save(story: UserStory, kept: KeptStoryTitle, named: boolean) {
    const { id } = story
    if (saving.current.has(id)) return
    saving.current.add(id)
    let rewritten = false
    void backlog
      .update(story, (latest) => {
        rewritten = requestMark(latest.summary) !== kept.request
        return lateTitleUpdate(latest, kept, named)
      })
      .then(
        () => {
          saving.current.delete(id)
          // Another request replaced it meanwhile: what it kept is its own.
          if (keptStoryTitles.get(id)?.request !== kept.request) return
          if (rewritten || !named) forget(id)
          else keptStoryTitles.update(id, { configured: true })
          settle()
        },
        // Kept for the next change; its story works without it.
        () => {
          saving.current.delete(id)
          if (!named) show(id, false)
        }
      )
  }

  function ask(story: UserStory, asked: KeptStoryTitle) {
    const engine = platform.engine
    const model = engineModelChoice(selection)
    if (
      !projectPath ||
      !engine ||
      !model ||
      auth.status !== "authenticated" ||
      !story.summary.trim()
    )
      return
    const { id } = story
    const { request } = asked
    // Answered for the request it was asked for, or not at all.
    const current = () => {
      if (asking.current.get(id) === request) asking.current.delete(id)
      return keptStoryTitles.get(id)?.request === request
    }
    asking.current.set(id, request)
    keptStoryTitles.set(id, asked)
    show(id, true)
    window.setTimeout(() => {
      if (asked.request === keptStoryTitles.get(id)?.request) show(id, false)
    }, writingShownMs)
    void generateAgentTitleSelection(engine, {
      context: "user-story",
      model,
      projectId: story.projectId,
      prompt: story.summary,
      runConfigurations: runConfigurations ?? [],
      workspace: projectPath,
    }).then(
      (generated) => {
        if (!current()) return
        keptStoryTitles.update(id, { generated })
        settle()
      },
      (cause: unknown) => {
        if (!current()) return
        forget(id)
        reportModelLimit("Title generation", cause)
      }
    )
  }

  /** A story joined the queue: what it lacks is asked for, once a request. */
  const write = useLatestCallback((story: UserStory) => {
    const configurations = runConfigurations ?? []
    const request = requestMark(story.summary)
    const kept = keptStoryTitles.get(story.id)
    if (
      kept?.request === request &&
      (kept.generated || asking.current.get(story.id) === request)
    ) {
      settle()
      return
    }
    // What was kept is for another request, or the person gave it since.
    if (!queuedStoryNeedsTitle(story, configurations)) return forget(story.id)
    ask(story, {
      askedAt: Date.now(),
      configurations: configurations.map(({ id }) => id),
      projectId: story.projectId,
      request,
      // Its worktree, made before, keeps its name whatever is asked now.
      ...(kept?.tried ? { tried: true } : {}),
    })
  })

  // A title the person gave stays in sight while only its run configuration
  // is chosen.
  const isWriting = React.useCallback(
    (story: Pick<UserStory, "id" | "title">) =>
      writing.has(story.id) && missingUserStoryTitle(story.title),
    [writing]
  )
  return { isWriting, write }
}
