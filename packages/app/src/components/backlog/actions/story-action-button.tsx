import * as React from "react"
import {
  useStoryInTransition,
  useStoryTransitionKind,
} from "@/pages/backlog/story-transitions"
import {
  CheckIcon,
  CircleStopIcon,
  ExternalLinkIcon,
  FilePlus2Icon,
  FileTextIcon,
  FolderOpenIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  LoaderCircleIcon,
  MessageSquareReplyIcon,
  PlayIcon,
  RotateCcwIcon,
  SendIcon,
  TerminalIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"

import {
  type BacklogAction,
  type UserStory,
} from "@/components/backlog/data/backlog-data"
import { DiffStats } from "@/components/backlog/development/development-diff-stats"
import type { UserStoryDiffStats } from "@/components/backlog/development/user-story-diff-stats"
import { drawerTargetForAction } from "@/components/backlog/shared/backlog-helpers"
import type { OpenDrawer } from "@/components/backlog/shared/backlog-types"
import { storyActionFailure } from "@/components/backlog/shared/story-action-failure"
import { StopAgentDialog } from "@/components/backlog/actions/story-action-dialogs"
import type { StopAgentChoice } from "@/components/backlog/actions/story-action-dialogs"
import { Button } from "@/components/ui/button"
import { reportError } from "@/lib/report-error"
import { cn } from "@/lib/utils"

export type StoryActionHandler = (
  story: UserStory,
  action: BacklogAction
) => Promise<UserStory | void>

type ActionConfig = {
  icon: React.ComponentType<{ className?: string }>
  variant: React.ComponentProps<typeof Button>["variant"]
  tone?: "primary" | "preview"
  compact?: boolean
  iconOnly?: boolean
}

const actionConfig: Record<BacklogAction, ActionConfig> = {
  "Send to Dev Agent": {
    icon: SendIcon,
    variant: "default",
    tone: "primary",
    compact: true,
  },
  Discard: {
    icon: XIcon,
    variant: "destructive",
    compact: true,
    iconOnly: true,
  },
  Dequeue: {
    icon: RotateCcwIcon,
    variant: "destructive",
    compact: true,
  },
  "Open Worktree": {
    icon: FolderOpenIcon,
    variant: "outline",
  },
  "Open Preview": {
    icon: ExternalLinkIcon,
    variant: "outline",
    tone: "preview",
  },
  "Stop Agent": {
    icon: CircleStopIcon,
    variant: "destructive",
  },
  "Unpause Agent": {
    icon: PlayIcon,
    variant: "default",
    tone: "primary",
  },
  "View Diff": {
    icon: GitMergeIcon,
    variant: "subtle",
  },
  "View Files": {
    icon: FileTextIcon,
    variant: "subtle",
  },
  "View Terminal": {
    icon: TerminalIcon,
    variant: "subtle",
  },
  "Request Changes": {
    icon: MessageSquareReplyIcon,
    variant: "outline",
  },
  Reject: {
    icon: XIcon,
    variant: "destructive",
  },
  "Approve & Merge": {
    icon: CheckIcon,
    variant: "default",
    tone: "primary",
  },
  "Approve, Merge & Push": {
    icon: GitMergeIcon,
    variant: "default",
    tone: "primary",
  },
  "Open PR": {
    icon: GitPullRequestIcon,
    variant: "default",
    tone: "primary",
  },
  "Use Context": {
    icon: FilePlus2Icon,
    variant: "default",
    tone: "primary",
    compact: true,
  },
  Rework: {
    icon: RotateCcwIcon,
    variant: "default",
    tone: "primary",
    compact: true,
  },
  "Delete Permanently": {
    icon: Trash2Icon,
    variant: "destructive",
    compact: true,
  },
}

export function StoryAction({
  action,
  className,
  diffStats,
  icon,
  iconOnly,
  label,
  onAction,
  onOpenDrawer,
  onOpenWorktree,
  onStopAgent,
  onUnpauseAgent,
  story,
}: {
  action: BacklogAction
  className?: string
  diffStats?: UserStoryDiffStats
  icon?: ActionConfig["icon"]
  iconOnly?: boolean
  label?: string
  onAction?: StoryActionHandler
  onOpenDrawer: OpenDrawer
  onOpenWorktree?: (story: UserStory) => Promise<void>
  onStopAgent?: (
    story: UserStory,
    choice: StopAgentChoice
  ) => Promise<UserStory>
  onUnpauseAgent?: (story: UserStory) => Promise<UserStory>
  story: UserStory
}) {
  const [clicked, setClicked] = React.useState(false)
  // Another action (pause, resume, comment, merge) is already running on it.
  const busy = useStoryInTransition(story.id)
  // A merge or a pull request update started from the drawer spins here too,
  // even after navigating.
  const transition = useStoryTransitionKind(story.id)
  const loading =
    clicked ||
    (action === "Approve & Merge" && transition === "merge") ||
    (action === "Open PR" && transition === "pull-request")

  if (action === "Stop Agent") {
    if (!onStopAgent) return null
    return (
      <StopAgentDialog
        onOpenDrawer={onOpenDrawer}
        onStopAgent={onStopAgent}
        story={story}
      />
    )
  }
  if (action === "Unpause Agent") {
    if (!onUnpauseAgent) return null
    const actionStyle = actionConfig[action]
    const Icon = actionStyle.icon
    return (
      <Button
        type="button"
        size="sm"
        variant={actionStyle.variant}
        className={cn(
          "justify-start",
          "bg-emerald-600 text-white hover:bg-emerald-700 dark:bg-emerald-600 dark:hover:bg-emerald-500",
          className
        )}
        disabled={busy}
        onClick={() => void onUnpauseAgent(story)}
      >
        {busy ? <LoaderCircleIcon className="animate-spin" /> : <Icon />}
        {busy ? "Working…" : (label ?? "Resume Agent")}
      </Button>
    )
  }
  if (action === "Open Worktree") {
    const actionStyle = actionConfig[action]
    const Icon = actionStyle.icon
    const buttonLabel = label ?? action
    return (
      <Button
        type="button"
        size={iconOnly ? "icon-sm" : "sm"}
        variant={actionStyle.variant}
        className={cn(!iconOnly && "w-full justify-start", className)}
        aria-label={iconOnly ? buttonLabel : undefined}
        title={iconOnly ? buttonLabel : undefined}
        onClick={() => void onOpenWorktree?.(story)}
      >
        <Icon />
        {!iconOnly && buttonLabel}
      </Button>
    )
  }

  const actionStyle = actionConfig[action]
  const Icon = loading ? LoaderCircleIcon : (icon ?? actionStyle.icon)
  const buttonIconOnly = iconOnly ?? actionStyle.iconOnly
  const showIcon = action !== "View Diff" || !diffStats
  const runAction = directAction(action) && onAction
  const handleClick = async () => {
    if (!runAction) {
      onOpenDrawer(drawerTargetForAction(story, action))
      return
    }
    setClicked(true)
    try {
      await runAction(story, action)
    } catch (error) {
      reportError(storyActionFailure(action, error), error)
    } finally {
      setClicked(false)
    }
  }

  return (
    <Button
      type="button"
      disabled={
        loading || ((action === "Approve & Merge" || action === "Open PR") && busy)
      }
      size={buttonIconOnly ? "icon-sm" : "sm"}
      variant={actionStyle.variant}
      className={cn(
        "justify-start",
        buttonIconOnly && "justify-center",
        !actionStyle.compact && !buttonIconOnly && "w-full",
        actionStyle.tone === "primary" &&
          "bg-emerald-600 text-white hover:bg-emerald-700 dark:bg-emerald-600 dark:hover:bg-emerald-500",
        actionStyle.tone === "preview" &&
          "border-blue-500/40 bg-blue-500/10 text-blue-700 hover:bg-blue-500/20 dark:text-blue-300",
        className
      )}
      onClick={() => void handleClick()}
      aria-label={buttonIconOnly ? (label ?? action) : undefined}
      title={buttonIconOnly ? (label ?? action) : undefined}
    >
      {showIcon && <Icon className={cn(loading && "animate-spin")} />}
      {!buttonIconOnly && (label ?? action)}
      {!buttonIconOnly && action === "View Diff" && diffStats && (
        <DiffStats compact diff={diffStats} />
      )}
    </Button>
  )
}

function directAction(action: BacklogAction) {
  return (
    action === "Send to Dev Agent" ||
    action === "Discard" ||
    action === "Dequeue" ||
    action === "Approve & Merge" ||
    action === "Approve, Merge & Push" ||
    action === "Open PR" ||
    action === "Use Context" ||
    action === "Rework"
  )
}
