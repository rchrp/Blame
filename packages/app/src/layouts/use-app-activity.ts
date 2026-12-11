import * as React from "react"

import { selectBacklogStory } from "@/components/backlog/data/backlog-navigation"
import { useBacklogSelector } from "@/components/backlog/data/backlog-store"
import { quickChatSelectedEvent } from "@/components/chat/data/quick-chat-data"
import { useQuickChatStore } from "@/components/chat/data/quick-chat-store"
import { navigate } from "@/components/navigation/navigation"
import { notifiedEpicId } from "@/components/orchestrator/data/epic-attention"
import { useEpicStore } from "@/components/orchestrator/data/epic-store"
import { useEpicNotifications } from "@/components/orchestrator/data/use-epic-notifications"
import { usePlatform, type NotificationTarget } from "@/context/platform"
import { useKeepAwake } from "@/lib/keep-awake"

// Keeps Blame's presence outside its window in step with the agents: a live
// window title, a dock/taskbar badge while agents work, an attention request
// when one finishes in the background, notifications that open the right
// story, chat or epic when clicked (an epic tells when it starts waiting for
// the person), and, when the person asked for it, a computer
// that does not go to sleep while agents work.
export function useAppActivity() {
  const platform = usePlatform()
  const runningStories = useBacklogSelector((backlog) =>
    runningAgents(backlog.stories)
  )
  const quickChats = useQuickChatStore()
  const running = runningStories + quickChats.runningCount
  const [keepAwake] = useKeepAwake()
  const previousRunning = React.useRef(running)
  const setActiveChat = quickChats.setActiveId
  const setActiveEpic = useEpicStore().setActiveId
  useEpicNotifications()

  React.useEffect(() => {
    const previous = previousRunning.current
    previousRunning.current = running
    document.title = running ? `● Blame — ${agentsLabel(running)}` : "Blame"
    void platform.appStatus
      ?.setActivity({ running, keepAwake })
      .catch(() => undefined)
    if (running < previous && !document.hasFocus()) {
      void platform.appStatus?.requestAttention().catch(() => undefined)
    }
  }, [keepAwake, platform.appStatus, running])

  React.useEffect(() => {
    return platform.systemNotifications?.onClick?.((target) =>
      openNotificationTarget(target, setActiveChat, setActiveEpic)
    )
  }, [platform.systemNotifications, setActiveChat, setActiveEpic])
}

// Quick chats report theirs live from the engine (useQuickChatStore).
export function runningAgents(
  stories: readonly { agentStatus?: string | null }[]
) {
  return stories.filter((story) => story.agentStatus === "Running").length
}

function agentsLabel(count: number) {
  return count === 1 ? "1 agent working" : `${count} agents working`
}

function openNotificationTarget(
  target: NotificationTarget,
  setActiveChat: (id: string | undefined) => void,
  setActiveEpic: (id: string | undefined) => void
) {
  navigate(target.pathname)
  const epicId = notifiedEpicId(target)
  if (epicId) setActiveEpic(epicId)
  if (target.storyId) {
    // Wait for the backlog page to mount before asking it to open the drawer.
    const storyId = target.storyId
    window.setTimeout(
      () => selectBacklogStory(storyId, target.tab === "diff" ? "View Diff" : undefined),
      0
    )
  }
  if (target.chatId) {
    setActiveChat(target.chatId)
    window.dispatchEvent(new Event(quickChatSelectedEvent))
  }
}
