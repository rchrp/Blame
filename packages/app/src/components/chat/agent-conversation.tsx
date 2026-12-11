import {
  AlertCircleIcon,
  CheckIcon,
  ArrowUpIcon,
  ClockIcon,
  CopyIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  RotateCcwIcon,
  SquareIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  Trash2Icon,
  WorkflowIcon,
} from "lucide-react"
import * as React from "react"
import { toast } from "sonner"

import { ApprovalDecision } from "@/components/chat/engine/engine-approvals"
import { ToolScreenshotStrip } from "./screenshots/screenshot-tool-call"
import type {
  MessageAuthor,
  UserStoryAgentActivity,
  UserStoryAgentRunKind,
  UserStoryAgentRunStatus,
  UserStoryAgentUsage,
  UserStoryCodeSelectionAttachment,
  UserStoryFileAttachment,
} from "@/components/backlog/data/backlog-data"
import type { VcsFileDiff } from "@/components/backlog/development/development-workspace"
import { readableReasoning } from "@/components/chat/reasoning-text"
import {
  AgentTurnTab,
  turnTabNotchClass,
} from "@/components/chat/agent-turn-tab"
import type { SpeechTarget } from "@/components/backlog/drawer/speech-session-store"
import {
  MarkdownEditor,
  MarkdownMessage,
  type PendingFileAttachment,
} from "@/components/backlog/drawer/markdown-editor"
import type { FileAttachmentReplacement } from "@/components/backlog/drawer/user-story-attachment-files"
import { useEngineFileAttachments } from "@/components/chat/screenshots/use-engine-file-attachments"
import type { PendingCodeSelectionAttachment } from "@/components/backlog/shared/comment-attachment-events"
import { messageExcerpt } from "@/components/backlog/shared/excerpt-model"
import {
  nodeElement,
  SelectionExcerptActions,
  type TextSelection,
} from "@/components/backlog/shared/selection-excerpt-actions"
import type { AgentConversationResponseHeader } from "@/components/chat/agent-conversation-header"
import { checkpointRunTargets } from "@/components/chat/agent-run-checkpoints"
import { agentTurnLayout } from "@/components/chat/agent-run-segments"
import {
  AgentTurnEnding,
  AgentTurnLiveStatus,
  AgentTurnNote,
  AgentTurnResumed,
  AgentTurnUnverified,
} from "@/components/chat/agent-turn-notes"
import type {
  TurnEnding,
  TurnLiveStatus,
} from "@/components/chat/engine/turn-notes"
import type { AgentTurnMetrics } from "@/components/chat/agent-turn-metrics"
import { getVariantLabel } from "@/components/model/model-selection"
import { ProviderMark } from "@/components/model/model-selector"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion"
import { CurrentUserAvatar } from "@/components/shared/user-avatar"
import { Button } from "@/components/ui/button"
import {
  chooseModelLabel,
  openConversationModelPicker,
} from "@/components/model/model-limit-notice"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useAnimatedBorderEffect } from "@/hooks/use-animated-border-effect"
import { cn } from "@/lib/utils"
import { UltraMark } from "@/components/model/ultra-mode"
import { HelperAgents } from "./sub-agents/helper-agents"
import { SubAgentsNotice } from "./sub-agents/sub-agents-notice"
import {
  readSubAgentsCall,
  readSubAgentsRefusal,
  runAgentsTool,
} from "./sub-agents/sub-agents-view"
import { ToolCallItem } from "./tool-calls/tool-call-item"
import {
  AgentScreenshotOwnerProvider,
  ScreenshotGroupProvider,
} from "./screenshots/agent-screenshot-context"
import { ResponseImageCarousel } from "./screenshots/response-image-carousel"
import { WebResearchProvider } from "./web-research/web-research-context"
import { ProposalCard } from "./proposals/proposal-card"
import { StoryProposalsProvider } from "./proposals/proposal-context"
import { isProposalActivity } from "./proposals/proposal-tools"
import { SourcesSummary } from "./web-research/web-sources"
import {
  describeReplySpeed,
  formatReplySpeed,
  replySpeed,
  type ReplySpeed,
} from "./reply-speed"
import type { ScreenshotOwner } from "@/lib/agent-screenshot-sync"

// Text selected in one message, the person's or the agent's. A selection
// running past the message keeps its part inside it.
function selectedMessageExcerpt({ range, text }: TextSelection) {
  const start = nodeElement(range.startContainer)
  const message = start?.closest<HTMLElement>("[data-conversation-message]")
  if (!start || !message || start.closest("[contenteditable='true']")) {
    return undefined
  }
  const author =
    message.dataset.conversationMessage === "user" ? "user" : "agent"
  if (message.contains(range.endContainer)) {
    return messageExcerpt({ author, text })
  }
  const withinMessage = range.cloneRange()
  withinMessage.setEnd(message, message.childNodes.length)
  return messageExcerpt({ author, text: withinMessage.toString() })
}

// Where a conversation's screenshots are fetched from, and cached under.
export function screenshotOwnerFor(
  kind: ScreenshotOwner["kind"],
  id: string | undefined
): ScreenshotOwner | undefined {
  if (!id) return undefined
  return {
    id,
    kind,
    scope: `story:${id}`,
  }
}
import { TurnSummary } from "./turn-summary"

export type AgentConversationComment = {
  author: string
  body: string
  codeSelectionAttachments?: UserStoryCodeSelectionAttachment[] | null
  createdAt: string
  fileAttachments?: UserStoryFileAttachment[] | null
  id: string
  updatedAt?: string | null
  // Ultra mode was on when it was sent: the agent could start helper agents.
  ultra?: boolean
  // Not the person's: the orchestrator's message, or Blame's own resume.
  origin?: MessageAuthor
}

export type AgentConversationRun = {
  activities?: UserStoryAgentActivity[] | null
  checkpointRunCount?: number | null
  commentId?: string | null
  completedAt?: string | null
  // The files before the turn and after it (absent: the files now), as
  // checkpointer references the workspace's git can diff.
  diffStartRef?: string | null
  diffEndRef?: string | null
  createdAt: string
  // A turn stopped before it finished: the line that closes it.
  ending?: TurnEnding | null
  // What the running turn waits on now (the model, a retry, a summary).
  liveStatus?: TurnLiveStatus | null
  executionId?: string | null
  finalResponse?: string | null
  id: string
  kind: UserStoryAgentRunKind
  messageId?: string | null
  // The model that answered this turn, when it was recorded.
  modelId?: string | null
  providerId?: string | null
  reasoningEffort?: string | null
  sessionSummary?: string | null
  status: UserStoryAgentRunStatus
  // The work ended, but no check covers it: why, in one line.
  unverified?: string | null
  updatedAt?: string | null
  usage?: UserStoryAgentUsage | null
}

export type AgentConversationUserMessageUndo = {
  checkpointRunCount: number
  comment: AgentConversationComment
  run: AgentConversationRun
}

type AgentConversationVisibleMessage =
  | { type: "activity"; activityId: string; runId: string }
  | { type: "comment"; runId: string }

export function AgentConversationTimeline({
  comments,
  turnContent,
  unsentComments = [],
  loadChangedFileDiffs,
  onChangedFileClick,
  onUserMessageUndo,
  onFileLinkClick,
  onLoadActivityDetail,
  responseHeader,
  responseHeaderForRun,
  queued,
  runs,
  screenshotOwner,
}: {
  comments: AgentConversationComment[]
  turnContent?: ReadonlyMap<
    string,
    { opening?: React.ReactNode; outcome?: React.ReactNode }
  >
  unsentComments?: AgentConversationComment[]
  loadChangedFileDiffs?: (
    from: string,
    to: string | undefined
  ) => Promise<VcsFileDiff[]>
  onChangedFileClick?: (path: string, diffs: VcsFileDiff[]) => void
  onUserMessageUndo?: (
    target: AgentConversationUserMessageUndo
  ) => Promise<void> | void
  onFileLinkClick?: (path: string) => void
  onLoadActivityDetail?: (
    run: AgentConversationRun,
    activity: UserStoryAgentActivity
  ) => Promise<string>
  responseHeader: AgentConversationResponseHeader
  // The header of one turn, when turns can use different models.
  responseHeaderForRun?: (
    run: AgentConversationRun
  ) => AgentConversationResponseHeader | undefined
  // Messages waiting for the agent, shown after the conversation.
  queued?: React.ReactNode
  runs: AgentConversationRun[]
  // The story or chat these turns belong to, to fetch synced screenshots.
  screenshotOwner?: ScreenshotOwner
  topOffset?: "default" | "message-actions"
}) {
  const commentsById = React.useMemo(
    () => new Map(comments.map((comment) => [comment.id, comment])),
    [comments]
  )
  const loadActivityDetail = React.useCallback(
    (run: AgentConversationRun, activity: UserStoryAgentActivity) =>
      onLoadActivityDetail?.(run, activity) ?? Promise.resolve(activity.detail),
    [onLoadActivityDetail]
  )
  const lastVisibleMessage = React.useMemo(
    () => lastAgentConversationVisibleMessage(runs, commentsById),
    [commentsById, runs]
  )
  const highlightedFinalResponseRunId = React.useMemo(
    () => lastFinalResponseRunId(runs),
    [runs]
  )
  const checkpointTargets = React.useMemo(
    () => checkpointRunTargets(runs),
    [runs]
  )
  const timelineRef = React.useRef<HTMLDivElement>(null)
  const screenshotActivities = React.useMemo(
    () => runs.flatMap(agentTimelineActivities),
    [runs]
  )

  if (runs.length === 0 && unsentComments.length === 0 && !queued) return null

  return (
    <AgentScreenshotOwnerProvider owner={screenshotOwner}>
      <ScreenshotGroupProvider activities={screenshotActivities}>
        <WebResearchProvider runs={runs} loadDetail={loadActivityDetail}>
          <StoryProposalsProvider runs={runs}>
            {/* Room for the avatars beside the messages (-left-10 and
              -right-10): whatever holds the thread, they stay inside it. */}
            <div
              ref={timelineRef}
              className="grid gap-10 px-10"
              aria-busy={runs.some((run) => run.status === "running")}
            >
              {runs.map((run, index) => (
                <AgentConversationTurn
                  key={run.id}
                  opening={turnContent?.get(run.id)?.opening}
                  outcome={turnContent?.get(run.id)?.outcome}
                  activityAlwaysVisible={
                    lastVisibleMessage?.type === "activity" &&
                    lastVisibleMessage.runId === run.id
                  }
                  checkpointRunCount={
                    checkpointTargets[index]?.checkpointRunCount
                  }
                  commentAlwaysVisible={
                    lastVisibleMessage?.type === "comment" &&
                    lastVisibleMessage.runId === run.id
                  }
                  loadChangedFileDiffs={loadChangedFileDiffs}
                  comment={runComment(run, commentsById)}
                  highlightFinalResponse={
                    run.id === highlightedFinalResponseRunId
                  }
                  onFileLinkClick={onFileLinkClick}
                  onChangedFileClick={onChangedFileClick}
                  onLoadActivityDetail={loadActivityDetail}
                  onUserMessageUndo={onUserMessageUndo}
                  modelSwitch={modelSwitched(runs[index - 1], run)}
                  responseHeader={responseHeader}
                  responseHeaderForRun={responseHeaderForRun}
                  run={run}
                />
              ))}
              {unsentComments.map((comment) => (
                <RunCommentItem
                  key={comment.id}
                  alwaysVisible
                  comment={comment}
                  onFileLinkClick={onFileLinkClick}
                />
              ))}
              {queued}
            </div>
            <SelectionExcerptActions
              containerRef={timelineRef}
              readExcerpt={selectedMessageExcerpt}
            />
          </StoryProposalsProvider>
        </WebResearchProvider>
      </ScreenshotGroupProvider>
    </AgentScreenshotOwnerProvider>
  )
}

// A finished turn does not re-render while a later one streams: every prop
// it gets stays the same until its own run or comment changes.
const AgentConversationTurn = React.memo(function AgentConversationTurn({
  activityAlwaysVisible,
  opening,
  outcome,
  checkpointRunCount,
  comment,
  commentAlwaysVisible,
  highlightFinalResponse,
  onFileLinkClick,
  onChangedFileClick,
  onLoadActivityDetail,
  onUserMessageUndo,
  loadChangedFileDiffs,
  modelSwitch,
  responseHeader,
  responseHeaderForRun,
  run,
}: {
  opening?: React.ReactNode
  outcome?: React.ReactNode
  // Its last message keeps its actions shown (the conversation's last one).
  activityAlwaysVisible: boolean
  checkpointRunCount?: number
  comment?: AgentConversationComment
  commentAlwaysVisible: boolean
  highlightFinalResponse: boolean
  onFileLinkClick?: (path: string) => void
  loadChangedFileDiffs?: (
    from: string,
    to: string | undefined
  ) => Promise<VcsFileDiff[]>
  onChangedFileClick?: (path: string, diffs: VcsFileDiff[]) => void
  onLoadActivityDetail: (
    run: AgentConversationRun,
    activity: UserStoryAgentActivity
  ) => Promise<string>
  onUserMessageUndo?: (
    target: AgentConversationUserMessageUndo
  ) => Promise<void> | void
  // This turn runs on another model or reasoning than the one before.
  modelSwitch?: boolean
  responseHeader: AgentConversationResponseHeader
  responseHeaderForRun?: (
    run: AgentConversationRun
  ) => AgentConversationResponseHeader | undefined
  run: AgentConversationRun
}) {
  const activities = agentTimelineActivities(run)
  const { approvals, segments } = agentTurnLayout(activities)
  const parts = segments.map((segment) => segmentParts(segment.activities, run))
  const running = run.status === "running"
  // One work log for the whole turn: the first stretch with work carries
  // its header, every stretch folds and opens with it.
  const fold = useWorkFold(
    running && !parts.some((part) => part.responseActivityId)
  )
  const headerAt = parts.findIndex((part) => part.workActivityIds.length)
  const header = {
    steps: parts.reduce((sum, part) => sum + part.workActivityIds.length, 0),
    waiting: running && approvals.length > 0,
  }
  const thinking =
    running && !approvals.length && !segments.at(-1)!.activities.length
  const turnResponseHeader = responseHeaderForRun?.(run) ?? responseHeader
  const loadActivityDetail = (activity: UserStoryAgentActivity) =>
    onLoadActivityDetail(run, activity)

  function openChangedFile(path: string) {
    if (!onChangedFileClick || !loadChangedFileDiffs || !run.diffStartRef) {
      onFileLinkClick?.(path)
      return
    }
    void loadChangedFileDiffs(run.diffStartRef, run.diffEndRef ?? undefined)
      .then((diffs) => onChangedFileClick(path, diffs))
      .catch((error) => toast.error(errorMessage(error)))
  }

  return (
    <section className="grid gap-5" aria-label="Conversation turn">
      {opening ?? (
        <RunCommentItem
          alwaysVisible={commentAlwaysVisible}
          comment={comment}
          run={run}
          onFileLinkClick={onFileLinkClick}
          onUndo={
            comment && onUserMessageUndo && checkpointRunCount
              ? () => onUserMessageUndo({ checkpointRunCount, comment, run })
              : undefined
          }
        />
      )}
      {modelSwitch ? (
        <ModelSwitchNote responseHeader={turnResponseHeader} run={run} />
      ) : null}
      <div className="grid min-w-0 gap-5">
        {/* Messages sent into the running turn show where they joined,
              with the agent's acknowledgement under them, inside the same
              work log: it stays open, and folds as one. */}
        {segments.map((segment, index) => (
          <React.Fragment key={segment.steer?.id ?? "work"}>
            {segment.steer ? (
              <RunCommentItem
                alwaysVisible={false}
                comment={steerComment(segment.steer)}
                onFileLinkClick={onFileLinkClick}
                run={run}
                steer={
                  segment.steer.status === "failed"
                    ? "unread"
                    : segment.steer.status !== "running"
                      ? "read"
                      : header.waiting
                        ? "blocked"
                        : "waiting"
                }
              />
            ) : null}
            {segment.acknowledgement ? (
              <AgentStreamMessage
                activity={segment.acknowledgement}
                activityId={segment.acknowledgement.id}
                alwaysVisible={false}
                highlightFinalResponse={false}
                onFileLinkClick={onFileLinkClick}
                onLoadDetail={loadActivityDetail}
                responseHeader={turnResponseHeader}
                run={run}
              />
            ) : null}
            <AgentWorkDetails
              alwaysVisible={
                activityAlwaysVisible && index === segments.length - 1
              }
              fold={{
                ...fold,
                header: index === headerAt ? header : undefined,
              }}
              highlightFinalResponse={highlightFinalResponse}
              onFileLinkClick={onFileLinkClick}
              onLoadDetail={loadActivityDetail}
              parts={parts[index]!}
              responseHeader={turnResponseHeader}
              run={run}
            />
          </React.Fragment>
        ))}
        {run.unverified && run.status === "completed" ? (
          <AgentTurnUnverified reason={run.unverified} />
        ) : null}
        {run.ending ? <AgentTurnEnding ending={run.ending} /> : null}
        {approvals.length ? (
          <PendingApprovals
            activities={approvals}
            alwaysVisible={false}
            highlightFinalResponse={false}
            onFileLinkClick={onFileLinkClick}
            onLoadDetail={loadActivityDetail}
            responseHeader={turnResponseHeader}
            run={run}
          />
        ) : running && run.liveStatus ? (
          <AgentTurnLiveStatus quiet={!thinking} status={run.liveStatus} />
        ) : thinking ? (
          <AgentThinkingTimelineItem />
        ) : null}
        <TurnSummary
          activities={activities}
          onFileClick={openChangedFile}
          run={run}
        />
      </div>
      {outcome}
    </section>
  )
})

export function AgentConversationComposer({
  agentRunning = false,
  cancelingAgent = false,
  codeSelectionAttachments = [],
  disabled,
  submitting = false,
  submitDisabled = false,
  speechSessionKey,
  speechTarget,
  editorKey,
  editorRef,
  fileAttachments = [],
  mentionDirectory,
  message,
  minHeight = "min-h-24",
  onCodeSelectionAttachmentRemove,
  onFileAttachmentRemove,
  onFileAttachmentsAdd,
  onFileAttachmentsReplace,
  onFileLinkClick,
  onMessageChange,
  onMessageSubmit,
  onMessageSendNow,
  onAgentCancel,
  placeholder,
  personalizationMenu,
  planTab,
  submitLabel,
  queueWhileRunning = false,
  title,
  toolbarEnd,
  toolbarStart,
  turnMetrics,
}: {
  // While the agent runs, typing turns Stop into Send (the message goes
  // into the running turn, or waits for it with ⌘↵) instead of blocking.
  queueWhileRunning?: boolean
  agentRunning?: boolean
  cancelingAgent?: boolean
  codeSelectionAttachments?: PendingCodeSelectionAttachment[]
  disabled?: boolean
  submitting?: boolean
  submitDisabled?: boolean
  speechSessionKey?: string
  speechTarget?: SpeechTarget
  editorKey: number
  editorRef: React.RefObject<HTMLDivElement | null>
  fileAttachments?: PendingFileAttachment[]
  mentionDirectory?: string
  minHeight?: string
  message: string
  onCodeSelectionAttachmentRemove?: (id: string) => void
  onFileAttachmentRemove?: (id: string) => void
  onFileAttachmentsReplace?: (replacements: FileAttachmentReplacement[]) => void
  onFileAttachmentsAdd?: (attachments: UserStoryFileAttachment[]) => void
  onFileLinkClick?: (path: string) => void
  onMessageChange: (message: string) => void
  // Sends the message; while the agent runs, queues it for when it finishes
  // (⌘↵ / Ctrl+↵ then).
  onMessageSubmit: () => void
  // While the agent runs: ↵ and the send button hand the message to the
  // running turn at once (a steer).
  onMessageSendNow?: () => void
  onAgentCancel?: () => void
  placeholder: string
  submitLabel: string
  // The button that opens the personalization menu, next to the add menu.
  personalizationMenu?: React.ReactNode
  // A tab growing out of the editor's left edge: the agent's plan.
  planTab?: React.ReactNode
  title?: string
  toolbarEnd?: React.ReactNode
  toolbarStart?: React.ReactNode
  turnMetrics?: AgentTurnMetrics
}) {
  const hasMessageBody = Boolean(
    message.trim() || codeSelectionAttachments.length || fileAttachments.length
  )

  const sendWhileRunning = Boolean(
    agentRunning && queueWhileRunning && hasMessageBody
  )

  // ↵ (and the send button): now, into the running turn when there is one.
  function submitMessage() {
    if (disabled || submitting || submitDisabled || !hasMessageBody) return
    if (sendWhileRunning && onMessageSendNow) onMessageSendNow()
    else onMessageSubmit()
  }
  const stopAction = Boolean(agentRunning && !sendWhileRunning)

  function handlePrimaryAction() {
    if (stopAction) {
      if (!cancelingAgent) onAgentCancel?.()
      return
    }
    submitMessage()
  }

  const primaryActionLabel = stopAction
    ? cancelingAgent
      ? "Canceling agent"
      : "Cancel agent"
    : submitting
      ? "Sending comment"
      : submitLabel

  return (
    <section aria-busy={submitting} className="grid min-w-0 grid-cols-1 gap-3">
      {title ? (
        <div className="flex items-center gap-4 text-xl font-medium">
          <span className="flex size-11 items-center justify-center rounded-full border bg-muted text-muted-foreground shadow-sm">
            <MessageSquareIcon className="size-5" />
          </span>
          {title}
        </div>
      ) : null}
      <div
        className={cn(
          "relative grid min-w-0 grid-cols-1 grid-rows-[auto_auto] [&>[data-slot=markdown-editor]]:row-start-2",
          turnTabNotchClass
        )}
        onKeyDownCapture={(event) => {
          if (
            !sendWhileRunning ||
            !onMessageSendNow ||
            event.key !== "Enter" ||
            !(event.metaKey || event.ctrlKey) ||
            event.nativeEvent.isComposing
          )
            return
          // ⌘↵ / Ctrl+↵ while the agent runs: queue it for when it finishes.
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat && !disabled && !submitting) onMessageSubmit()
        }}
      >
        {planTab}
        <AgentTurnTab metrics={turnMetrics} />
        <DraftSavedHint message={message} hidden={submitting || disabled} />
        <MarkdownEditor
          focusOnType
          speechSessionKey={speechSessionKey}
          speechTarget={speechTarget}
          key={editorKey}
          codeSelectionAttachments={codeSelectionAttachments}
          fileAttachments={fileAttachments}
          mentionDirectory={mentionDirectory}
          ref={editorRef}
          markdown={message}
          onCodeSelectionAttachmentRemove={onCodeSelectionAttachmentRemove}
          onFileAttachmentRemove={onFileAttachmentRemove}
          onFileAttachmentsAdd={onFileAttachmentsAdd}
          onFileAttachmentsReplace={onFileAttachmentsReplace}
          onMarkdownChange={onMessageChange}
          onFileLinkClick={onFileLinkClick}
          readOnly={disabled || submitting}
          submitting={submitting}
          placeholder={placeholder}
          minHeight={minHeight}
          maxHeight="max-h-80"
          onSubmitShortcut={submitMessage}
          personalizationMenu={personalizationMenu}
          primaryAction={
            <Button
              aria-label={primaryActionLabel}
              className={cn(
                "rounded-full p-0 transition-[background-color,color] disabled:opacity-100",
                stopAction && !submitting
                  ? "bg-foreground text-background hover:bg-foreground/85 disabled:bg-foreground/70"
                  : "bg-blue-600 text-white hover:bg-blue-700",
                submitting
                  ? "disabled:bg-blue-600/75"
                  : !stopAction &&
                      "disabled:bg-foreground/8 disabled:text-muted-foreground"
              )}
              disabled={
                stopAction
                  ? cancelingAgent || !onAgentCancel
                  : disabled || submitting || submitDisabled || !hasMessageBody
              }
              size="icon-lg"
              type="button"
              onClick={handlePrimaryAction}
            >
              <span
                key={
                  submitting ? "submitting" : stopAction ? "running" : "idle"
                }
                className="composer-icon-swap flex items-center justify-center"
              >
                {submitting ? (
                  <LoaderCircleIcon className="size-4 animate-spin" />
                ) : stopAction ? (
                  <SquareIcon className="size-3 fill-current" />
                ) : (
                  <ArrowUpIcon className="size-4" />
                )}
              </span>
            </Button>
          }
          toolbarEnd={toolbarEnd}
          toolbarStart={toolbarStart}
        />
      </div>
    </section>
  )
}

const noFileAttachments: UserStoryFileAttachment[] = []

function RunCommentItem({
  alwaysVisible,
  comment,
  onFileLinkClick,
  onUndo,
  queued,
  run,
  steer,
}: {
  alwaysVisible: boolean
  comment?: AgentConversationComment
  onFileLinkClick?: (path: string) => void
  onUndo?: (comment: AgentConversationComment) => Promise<void> | void
  queued?: QueuedMessageActions
  run?: AgentConversationRun
  // A message sent into the running turn: read by the agent, waiting for
  // its next step, or for the person's decision on a call it waits on;
  // never read when the turn stopped first.
  steer?: "waiting" | "blocked" | "read" | "unread"
}) {
  const entering = useEnterAnimation(comment?.createdAt)
  // A queued message can still be edited before it is sent.
  const [draft, setDraft] = React.useState<string>()
  const fileAttachments = useEngineFileAttachments(
    comment?.fileAttachments ?? noFileAttachments
  )
  // An initial run opens with the story's brief, shown elsewhere; a message
  // sent into it later is the person's own and shows where it joined.
  if (run?.kind === "initial" && !steer) return null
  if (!comment) return null
  // Blame's own words (a resume) are a line of the conversation, not a message.
  if (comment.origin === "blame" && !queued)
    return <AgentTurnResumed at={comment.createdAt} text={comment.body} />
  const editing = Boolean(queued?.onEdit) && draft !== undefined
  const saveDraft = () => {
    if (draft?.trim()) queued?.onEdit?.(draft)
    setDraft(undefined)
  }

  return (
    <div
      className={cn(
        "group/message relative w-full min-w-0 pl-[12%]",
        entering && "chat-enter-user"
      )}
    >
      <div className="ml-auto grid w-full max-w-3xl min-w-0 gap-2 overflow-hidden">
        <div
          data-conversation-message="user"
          className={cn(
            // Same inner spacing as agent messages.
            "max-w-full min-w-0 overflow-hidden rounded-3xl [&>div]:max-w-full [&>div]:min-w-0 [&>div]:bg-transparent [&>div]:p-0 [&>div]:shadow-none [&>div]:ring-0",
            queued
              ? "border border-dashed border-foreground/30 bg-muted/35"
              : "bg-muted/80 ring-1 ring-foreground/10",
            queued?.onEdit && !editing && "cursor-text",
            editing && "border-primary/60"
          )}
          onClick={
            queued?.onEdit && !editing
              ? () => setDraft(comment.body)
              : undefined
          }
          onKeyDown={(event) => {
            if (!editing) return
            if (event.key === "Escape") setDraft(undefined)
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              saveDraft()
            }
          }}
        >
          <MarkdownEditor
            codeSelectionAttachments={comment.codeSelectionAttachments ?? []}
            fileAttachments={fileAttachments}
            markdown={editing ? (draft ?? "") : comment.body}
            onMarkdownChange={editing ? setDraft : undefined}
            readOnly={!editing}
            onFileLinkClick={onFileLinkClick}
            placeholder=""
            minHeight="min-h-0"
          />
        </div>
        {queued && editing ? (
          <div className="flex items-center justify-end gap-1.5">
            <span className="mr-auto pl-3 text-xs text-muted-foreground">
              ⌘↵ to save · Esc to cancel
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="px-3 text-xs"
              onClick={() => setDraft(undefined)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              className="px-3 text-xs"
              disabled={!draft?.trim()}
              onClick={saveDraft}
            >
              Save
            </Button>
          </div>
        ) : queued ? (
          <QueuedMessageFooter actions={queued} />
        ) : (
          <div className="flex items-center justify-end gap-2">
            {!run ? (
              <span className="text-xs text-muted-foreground">
                Saved · not sent to agent
              </span>
            ) : steer === "waiting" ? (
              <span className="text-xs text-muted-foreground">
                Sent · read at the agent&apos;s next step
              </span>
            ) : steer === "blocked" ? (
              <span className="text-xs text-muted-foreground">
                Sent · read once you decide on the request below
              </span>
            ) : steer === "unread" ? (
              <span className="text-xs text-amber-700 dark:text-amber-400">
                Not read: the turn stopped first
              </span>
            ) : null}
            {comment.ultra ? <UltraMark /> : null}
            {comment.origin === "orchestrator" ? (
              <span className="text-xs font-medium text-muted-foreground">
                {comment.author}
              </span>
            ) : null}
            <span className="text-xs text-muted-foreground">
              {commentDateLabel(comment.createdAt)}
            </span>
            <MarkdownMessageActions
              alwaysVisible={alwaysVisible}
              markdown={comment.body}
              onUndo={onUndo ? () => onUndo(comment) : undefined}
              undoDisabled={run?.status === "running"}
            />
          </div>
        )}
      </div>
      <div className="absolute top-0 -right-10">
        {comment.origin === "orchestrator" ? (
          <OrchestratorAvatar />
        ) : (
          <UserMessageAvatar author={comment.author} />
        )}
      </div>
    </div>
  )
}

type QueuedMessageActions = {
  // Saves a new text; editing is offered only when set.
  onEdit?(body: string): void
  onRemove(): void
  onSendNow(): void
}

// A message waiting for the agent to finish its turn. Dashed so it reads as
// not sent yet; "Send now" sends it into the running turn, where the agent
// reads it at its next step.
export function QueuedConversationMessage({
  comment,
  onFileLinkClick,
  ...actions
}: QueuedMessageActions & {
  comment: AgentConversationComment
  onFileLinkClick?: (path: string) => void
}) {
  return (
    <RunCommentItem
      alwaysVisible
      comment={comment}
      onFileLinkClick={onFileLinkClick}
      queued={actions}
    />
  )
}

function QueuedMessageFooter({ actions }: { actions: QueuedMessageActions }) {
  return (
    <div className="flex items-center justify-end gap-1.5">
      <span className="mr-auto flex items-center gap-1.5 pl-3 text-xs text-muted-foreground">
        <ClockIcon className="size-3.5" />
        {actions.onEdit
          ? "Queued · click to edit"
          : "Queued · sent when the agent finishes"}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Remove queued message"
        title="Remove"
        className="text-muted-foreground hover:text-destructive"
        onClick={actions.onRemove}
      >
        <Trash2Icon className="size-3.5" />
      </Button>
      <Button
        type="button"
        size="sm"
        className="px-3 text-xs"
        onClick={actions.onSendNow}
      >
        <ArrowUpIcon className="size-3.5" />
        Send now
      </Button>
    </div>
  )
}

type AgentWorkDetailsProps = {
  alwaysVisible: boolean
  highlightFinalResponse: boolean
  onFileLinkClick?: (path: string) => void
  onLoadDetail: (activity: UserStoryAgentActivity) => Promise<string>
  responseHeader: AgentConversationResponseHeader
  run: AgentConversationRun
}

type SegmentParts = ReturnType<typeof segmentParts>

// Whether the turn's work log is open: open while the turn works, closed
// once it ends or answers, and the person's own choice in between.
type WorkFold = {
  expanded: boolean
  setExpanded: (expanded: boolean) => void
  /** Set on the stretch that shows the log's header, for the whole turn. */
  header?: { steps: number; waiting: boolean }
}

function useWorkFold(shouldExpand: boolean) {
  const phase = shouldExpand ? "running" : "finished"
  const [selection, setSelection] = React.useState({
    expanded: shouldExpand,
    phase,
  })
  return {
    expanded: selection.phase === phase ? selection.expanded : shouldExpand,
    setExpanded: (expanded: boolean) => setSelection({ expanded, phase }),
  }
}

// What one stretch of the turn shows: its steps in the work log, and apart
// from them the reply, proposals and helper agents, which stay in sight
// when the work folds.
function segmentParts(
  activities: UserStoryAgentActivity[],
  run: AgentConversationRun
) {
  const registry = agentActivityRegistry(activities)
  const responseActivityId = terminalResponseActivityId(run, registry)
  // Proposals (stories, a stack) are cards under the reply, not steps.
  const proposals = activities
    .filter((activity) => isProposalActivity(activity))
    .filter((activity) => activity.status !== "failed")
  // Helper agents are cards under the work, not steps in it.
  const helperCalls = activities.flatMap((activity) => {
    const call =
      activity.kind === "tool" && activity.toolName === runAgentsTool
        ? readSubAgentsCall(activity)
        : undefined
    return call ? [{ activity, call }] : []
  })
  const refusedCalls = activities.flatMap((activity) => {
    const reason =
      activity.kind === "tool" && activity.toolName === runAgentsTool
        ? readSubAgentsRefusal(activity)
        : undefined
    return reason ? [{ activity, reason }] : []
  })
  // A rewind cut the conversation here: in sight, not folded with the work.
  const markers = activities.filter(
    (activity) => activity.kind === "notice" && activity.title === "Rewound"
  )
  const workActivityIds = registry.activityIds.filter(
    (activityId) =>
      activityId !== responseActivityId &&
      !markers.some((activity) => activity.id === activityId) &&
      !proposals.some((activity) => activity.id === activityId) &&
      !helperCalls.some(({ activity }) => activity.id === activityId) &&
      !refusedCalls.some(({ activity }) => activity.id === activityId)
  )
  return {
    helperCalls,
    markers,
    proposals,
    refusedCalls,
    registry,
    responseActivityId,
    workActivityIds,
  }
}

function AgentWorkDetails({
  fold,
  parts,
  ...props
}: AgentWorkDetailsProps & { fold: WorkFold; parts: SegmentParts }) {
  const {
    helperCalls,
    markers,
    proposals,
    refusedCalls,
    registry,
    responseActivityId,
    workActivityIds,
  } = parts
  // A stretch after a steer shows its steps only while the log is open.
  const showWork =
    workActivityIds.length > 0 && (fold.expanded || Boolean(fold.header))
  if (
    !showWork &&
    !helperCalls.length &&
    !refusedCalls.length &&
    !responseActivityId &&
    !proposals.length &&
    !markers.length
  )
    return null
  return (
    <div className="grid gap-2">
      {showWork ? (
        <AgentWorkAccordion
          activityIds={workActivityIds}
          fold={fold}
          registry={registry}
          responseActivityId={responseActivityId}
          {...props}
        />
      ) : null}
      {helperCalls.map(({ activity, call }) => (
        <HelperAgents
          key={activity.id}
          call={call}
          onFileLinkClick={props.onFileLinkClick}
        />
      ))}
      {refusedCalls.map(({ activity, reason }) => (
        <SubAgentsNotice key={activity.id} reason={reason} />
      ))}
      {responseActivityId ? (
        <AgentActivityTimeline
          activityIds={[responseActivityId]}
          registry={registry}
          {...props}
        />
      ) : null}
      {markers.map((activity) => (
        <AgentTurnNote key={activity.id} activity={activity} />
      ))}
      {proposals.map((activity) => (
        <ProposalCard
          key={activity.id}
          activity={activity}
          onLoadDetail={props.onLoadDetail}
          run={props.run}
        />
      ))}
    </div>
  )
}

function AgentWorkAccordion({
  activityIds,
  fold,
  registry,
  responseActivityId,
  ...props
}: AgentWorkDetailsProps & {
  activityIds: string[]
  fold: WorkFold
  registry: ActivityRegistry
  responseActivityId?: string
}) {
  const running = props.run.status === "running"
  return (
    <Accordion
      collapsible
      onValueChange={(value) => fold.setExpanded(value === "work")}
      type="single"
      value={fold.expanded ? "work" : ""}
    >
      <AccordionItem className="border-b-0!" value="work">
        {fold.header ? (
          <AccordionTrigger className="items-center py-0 hover:no-underline">
            <AgentWorkState
              running={running}
              stateLabel={
                fold.header.waiting
                  ? "Waiting for your approval"
                  : agentWorkStateLabel(props.run)
              }
              stepCount={fold.header.steps}
              status={props.run.status}
              unverified={Boolean(props.run.unverified)}
              waiting={fold.header.waiting}
            />
          </AccordionTrigger>
        ) : null}
        <AccordionContent className={fold.header ? "pt-2 pb-0" : "pb-0"}>
          <AgentActivityTimeline
            {...props}
            activityIds={activityIds}
            alwaysVisible={!responseActivityId && props.alwaysVisible}
            registry={registry}
          />
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  )
}

// Calls the turn waits on until the person allows or denies them: under
// its work, never folded with it, since nothing moves until they decide.
function PendingApprovals({
  activities,
  ...props
}: AgentWorkDetailsProps & { activities: UserStoryAgentActivity[] }) {
  return (
    <div
      aria-label="Waiting for your approval"
      className="grid min-w-0 gap-1 rounded-2xl border border-amber-500/30 bg-amber-500/5 px-3 py-2"
      role="group"
    >
      <span className="flex items-center gap-2 px-1 pt-1 text-sm font-medium text-foreground">
        <span
          aria-hidden="true"
          className="size-2 shrink-0 rounded-full bg-amber-500"
        />
        {activities.length === 1
          ? "Waiting for your approval"
          : `${activities.length} requests wait for your approval`}
      </span>
      <Accordion type="multiple" className="grid gap-1.5">
        {activities.map((activity) => (
          <div key={activity.id} className="grid gap-1">
            <AgentStreamTool
              activity={activity}
              activityId={activity.id}
              {...props}
            />
            {activity.toolCallId ? (
              <ApprovalDecision call={activity.toolCallId} />
            ) : null}
          </div>
        ))}
      </Accordion>
    </div>
  )
}

type ActivityRegistry = ReturnType<typeof agentActivityRegistry>

// The stretch's activities by id. They come folded from the engine's
// records, live deltas included, so there is no separate stream to merge.
function agentActivityRegistry(activities: UserStoryAgentActivity[]) {
  return {
    activityIds: activities.map((activity) => activity.id),
    persistedById: new Map(
      activities.map((activity) => [activity.id, activity])
    ),
  }
}

function AgentActivityTimeline({
  activityIds,
  alwaysVisible,
  registry,
  ...props
}: AgentWorkDetailsProps & {
  activityIds?: string[]
  registry: ActivityRegistry
}) {
  const visibleActivityIds = activityIds ?? registry.activityIds
  return (
    <Accordion type="multiple" className="grid gap-1.5">
      {visibleActivityIds.map((activityId, index) => (
        <StreamingAgentActivityItem
          {...props}
          activityId={activityId}
          alwaysVisible={
            alwaysVisible && index === visibleActivityIds.length - 1
          }
          fallback={registry.persistedById.get(activityId)}
          registry={registry}
          key={`${props.run.id}-${activityId}`}
        />
      ))}
    </Accordion>
  )
}

function terminalResponseActivityId(
  run: AgentConversationRun,
  registry: ActivityRegistry
) {
  return registry.activityIds.findLast((activityId) => {
    const activity = registry.persistedById.get(activityId)
    if (activity?.kind === "message") return activity.messageKind === "final"
    return run.status !== "running" && activity?.kind === "error"
  })
}

function agentWorkStateLabel(run: AgentConversationRun) {
  if (run.status === "running") return "Working"
  if (run.status === "failed" || run.status === "cancelled")
    return "Work stopped"
  return run.unverified ? "Done, not verified" : "Work completed"
}

function AgentWorkState({
  running,
  stateLabel,
  status,
  stepCount,
  unverified,
  waiting,
}: {
  running: boolean
  stateLabel: string
  status: AgentConversationRun["status"]
  stepCount: number
  unverified: boolean
  // The turn waits for the person's decision, not for the model.
  waiting: boolean
}) {
  return (
    <span className="flex min-h-10 items-center gap-2.5 py-1 text-sm text-muted-foreground">
      <span
        className={cn(
          "size-2 shrink-0 rounded-full",
          waiting
            ? "bg-amber-500"
            : running
              ? "agent-activity-mark"
              : status === "failed"
                ? "bg-destructive"
                : status === "cancelled"
                  ? "bg-muted-foreground/50"
                  : unverified
                    ? "bg-amber-500"
                    : "bg-emerald-500"
        )}
        aria-hidden="true"
      />
      <span className={running ? "font-medium text-foreground" : undefined}>
        {stateLabel}
      </span>
      <span>
        · {stepCount} {stepCount === 1 ? "step" : "steps"}
      </span>
    </span>
  )
}

type StreamingAgentActivityItemProps = AgentWorkDetailsProps & {
  activityId: string
  fallback?: UserStoryAgentActivity
  registry?: ActivityRegistry
}

function StreamingAgentActivityItem(props: StreamingAgentActivityItemProps) {
  const activity = props.fallback
  return activity ? (
    <AgentStreamActivity activity={activity} {...props} />
  ) : null
}

function AgentStreamActivity({
  activity,
  ...props
}: StreamingAgentActivityItemProps & {
  activity: UserStoryAgentActivity
}) {
  if (activity.kind === "error") {
    return (
      <AgentStreamError
        activity={activity}
        alwaysVisible={props.alwaysVisible}
      />
    )
  }
  if (activity.kind === "message") {
    return <AgentStreamMessage activity={activity} {...props} />
  }
  if (activity.kind === "notice") return <AgentTurnNote activity={activity} />
  if (activity.kind === "tool" && activity.images?.length) {
    return (
      <div className="grid gap-1">
        <AgentStreamTool activity={activity} {...props} />
        <ToolScreenshotStrip
          className="py-1 pl-7"
          items={activity.images.map((image) => ({ ...image, blob: true }))}
        />
      </div>
    )
  }
  if (activity.kind === "approval" && activity.toolCallId) {
    return (
      <div className="grid gap-1">
        <AgentStreamTool activity={activity} {...props} />
        <ApprovalDecision call={activity.toolCallId} />
      </div>
    )
  }
  return <AgentStreamTool activity={activity} {...props} />
}

function AgentStreamMessage({
  activity,
  alwaysVisible,
  highlightFinalResponse,
  onFileLinkClick,
  responseHeader,
  run,
}: StreamingAgentActivityItemProps & { activity: UserStoryAgentActivity }) {
  return (
    <AgentMarkdownTimelineItem
      alwaysVisible={alwaysVisible}
      avatar={<AgentResponseAvatar responseHeader={responseHeader} />}
      createdAt={activity.createdAt}
      highlight={highlightFinalResponse && activity.messageKind === "final"}
      images={activity.messageKind === "final" ? activity.images : undefined}
      markdown={activity.detail}
      sourceRunId={activity.messageKind === "final" ? run.id : undefined}
      onFileLinkClick={onFileLinkClick}
      showFeedback={activity.messageKind === "final"}
      speed={
        activity.messageKind === "final" && run.status !== "running"
          ? replySpeed(run.usage)
          : undefined
      }
      streaming={run.status === "running" && activity.status === "running"}
    />
  )
}

function AgentStreamTool({
  activity,
  alwaysVisible,
  onFileLinkClick,
  onLoadDetail,
  run,
}: StreamingAgentActivityItemProps & { activity: UserStoryAgentActivity }) {
  return (
    <AgentActivityLeafItem
      activity={activity}
      alwaysVisible={alwaysVisible}
      onFileLinkClick={onFileLinkClick}
      onLoadDetail={onLoadDetail}
      runActive={run.status === "running"}
      runningToolActivityId={
        activity.kind === "tool" && activity.status === "running"
          ? activity.id
          : undefined
      }
      value={`${run.id}-${activity.id}`}
    />
  )
}

function AgentStreamError({
  activity,
  alwaysVisible,
}: {
  activity: UserStoryAgentActivity
  alwaysVisible: boolean
}) {
  return (
    <AgentErrorTimelineItem
      alwaysVisible={alwaysVisible}
      chooseModel={activity.action === "choose-model"}
      createdAt={activity.createdAt}
      title={activity.title}
      detail={activity.detail}
    />
  )
}

function AgentThinkingTimelineItem() {
  return (
    <div
      className="flex min-w-0 items-center gap-2.5 px-2 py-2 text-sm font-medium text-foreground"
      role="status"
    >
      <span className="agent-activity-mark" aria-hidden="true" />
      <span>Thinking</span>
    </div>
  )
}

function AgentActivityLeafItem({
  alwaysVisible,
  activity,
  onFileLinkClick,
  onLoadDetail,
  runActive,
  runningToolActivityId,
  value,
}: {
  alwaysVisible: boolean
  activity: UserStoryAgentActivity
  onFileLinkClick?: (path: string) => void
  onLoadDetail: (activity: UserStoryAgentActivity) => Promise<string>
  runActive: boolean
  runningToolActivityId?: string
  value: string
}) {
  if (activity.kind === "reasoning") {
    return (
      <AgentReasoning
        activity={activity}
        onLoadDetail={onLoadDetail}
        onFileLinkClick={onFileLinkClick}
        runActive={runActive}
      />
    )
  }
  if (activity.kind === "message") {
    return (
      <AgentMarkdownTimelineItem
        alwaysVisible={alwaysVisible}
        createdAt={activity.createdAt}
        highlight={false}
        images={activity.messageKind === "final" ? activity.images : undefined}
        markdown={activity.detail}
        onFileLinkClick={onFileLinkClick}
        showFeedback={activity.messageKind === "final"}
        streaming={runActive && activity.status === "running"}
      />
    )
  }

  return (
    <AgentActivityDetailLeafItem
      activity={activity}
      onFileLinkClick={onFileLinkClick}
      onLoadDetail={onLoadDetail}
      runActive={runActive}
      runningToolActivityId={runningToolActivityId}
      value={value}
    />
  )
}

function AgentReasoning({
  activity,
  onLoadDetail,
  onFileLinkClick,
  runActive,
}: {
  activity: UserStoryAgentActivity
  onLoadDetail: (activity: UserStoryAgentActivity) => Promise<string>
  onFileLinkClick?: (path: string) => void
  runActive: boolean
}) {
  const [detail, setDetail] = React.useState<string>()
  React.useEffect(() => {
    if (!activity.detailTruncated || activity.status === "running") return
    let cancelled = false
    void onLoadDetail(activity)
      .then((text) => {
        if (!cancelled) setDetail(text)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [activity, onLoadDetail])
  return (
    <MarkdownMessage
      appearance="subtle"
      animateAppend={runActive && activity.status === "running"}
      markdown={readableReasoning(detail ?? activity.detail)}
      onFileLinkClick={onFileLinkClick}
    />
  )
}

function AgentActivityDetailLeafItem({
  activity,
  onFileLinkClick,
  onLoadDetail,
  runActive,
  runningToolActivityId,
  value,
}: {
  activity: UserStoryAgentActivity
  onFileLinkClick?: (path: string) => void
  onLoadDetail: (activity: UserStoryAgentActivity) => Promise<string>
  runActive: boolean
  runningToolActivityId?: string
  value: string
}) {
  const entering = useEnterAnimation(activity.createdAt)
  const running = activityIsRunning(activity, runActive, runningToolActivityId)
  return (
    <ToolCallItem
      activity={activity}
      entering={entering}
      hasFullDetail={Boolean(activity.detailArtifact)}
      onLoadDetail={() => onLoadDetail(activity)}
      onOpenFile={onFileLinkClick}
      running={running}
      value={value}
    />
  )
}

function lastAgentConversationVisibleMessage(
  runs: AgentConversationRun[],
  commentsById: Map<string, AgentConversationComment>
): AgentConversationVisibleMessage | undefined {
  let lastMessage: AgentConversationVisibleMessage | undefined
  for (const run of runs) {
    if (run.kind !== "initial" && runComment(run, commentsById)) {
      lastMessage = { runId: run.id, type: "comment" }
    }
    const activities = agentTimelineActivities(run)
    for (const activity of activities) {
      if (activity.kind === "message" || activity.kind === "error") {
        lastMessage = {
          activityId: activity.id,
          runId: run.id,
          type: "activity",
        }
      }
    }
  }
  return lastMessage
}

function lastFinalResponseRunId(runs: AgentConversationRun[]) {
  return [...runs]
    .reverse()
    .find((run) =>
      agentDisplayActivities(run).some(
        (activity) =>
          activity.kind === "message" && activity.messageKind === "final"
      )
    )?.id
}

function activityIsRunning(
  activity: UserStoryAgentActivity,
  runActive: boolean,
  runningToolActivityId: string | undefined
) {
  return (
    runActive &&
    activity.kind === "tool" &&
    activity.id === runningToolActivityId
  )
}

function AgentMarkdownTimelineItem({
  alwaysVisible,
  avatar,
  createdAt,
  highlight,
  images,
  markdown,
  onFileLinkClick,
  showFeedback,
  speed,
  streaming,
  sourceRunId,
}: {
  alwaysVisible: boolean
  avatar?: React.ReactNode
  createdAt: string
  highlight: boolean
  // Screenshots the agent attached to its final reply, shown above it.
  images?: UserStoryAgentActivity["images"]
  markdown: string
  onFileLinkClick?: (path: string) => void
  showFeedback?: boolean
  speed?: ReplySpeed
  streaming?: boolean
  sourceRunId?: string
}) {
  const responseRef = useAnimatedBorderEffect(
    highlight ? "agent-response" : undefined
  )
  const entering = useEnterAnimation(createdAt)

  return (
    <div
      className={cn(
        "group/message relative min-w-0",
        entering && "chat-enter-agent"
      )}
      data-agent-response
    >
      {avatar ? <div className="absolute top-0 -left-10">{avatar}</div> : null}
      <div className="grid min-w-0 gap-2">
        {images?.length && !streaming ? (
          <ResponseImageCarousel images={images} />
        ) : null}
        <div
          ref={responseRef}
          className={cn(
            "min-w-0 [&>div]:bg-transparent [&>div]:p-0 [&>div]:shadow-none [&>div]:ring-0",
            highlight && "agent-response-effect"
          )}
        >
          <div
            data-conversation-message="agent"
            className="relative [&>div]:bg-transparent [&>div]:p-0 [&>div]:shadow-none [&>div]:ring-0"
          >
            <MarkdownMessage
              animateAppend={streaming}
              markdown={markdown}
              onFileLinkClick={onFileLinkClick}
            />
          </div>
        </div>
        {sourceRunId ? (
          <SourcesSummary runId={sourceRunId} markdown={markdown} />
        ) : null}
        <MarkdownMessageActions
          alwaysVisible={alwaysVisible}
          createdAt={createdAt}
          markdown={markdown}
          showFeedback={showFeedback}
          speed={speed}
        />
      </div>
    </div>
  )
}

function AgentErrorTimelineItem({
  alwaysVisible,
  chooseModel,
  createdAt,
  detail,
  title,
}: {
  alwaysVisible: boolean
  chooseModel?: boolean
  createdAt: string
  detail: string
  title: string
}) {
  const entering = useEnterAnimation(createdAt)
  return (
    <div
      className={cn(
        "group/message grid min-w-0 gap-2",
        entering && "chat-enter-agent"
      )}
      role="alert"
    >
      <div
        className={cn(
          "flex min-w-0 gap-3 rounded-2xl border px-4 py-3 shadow-sm",
          // A used-up plan is a wait, not a fault: read as a notice.
          chooseModel
            ? "border-amber-500/30 bg-amber-500/10"
            : "border-destructive/30 bg-destructive/10 text-destructive"
        )}
      >
        <AlertCircleIcon
          className={cn(
            "mt-0.5 size-5 shrink-0",
            chooseModel && "text-amber-500"
          )}
        />
        <div className="min-w-0">
          <p className="text-sm font-semibold">{title}</p>
          <p
            className={cn(
              "mt-1 text-sm leading-relaxed break-words whitespace-pre-wrap",
              chooseModel && "text-muted-foreground"
            )}
          >
            {detail}
          </p>
          {chooseModel ? (
            <Button
              className="mt-2"
              onClick={openConversationModelPicker}
              size="sm"
              variant="outline"
            >
              {chooseModelLabel}
            </Button>
          ) : null}
        </div>
      </div>
      <MarkdownMessageActions
        alwaysVisible={alwaysVisible}
        createdAt={createdAt}
        markdown={detail}
      />
    </div>
  )
}

function modelSwitched(
  previous: AgentConversationRun | undefined,
  run: AgentConversationRun
) {
  if (!previous?.modelId || !run.modelId) return false
  return (
    previous.modelId !== run.modelId ||
    previous.providerId !== run.providerId ||
    (previous.reasoningEffort ?? null) !== (run.reasoningEffort ?? null)
  )
}

function ModelSwitchNote({
  responseHeader,
  run,
}: {
  responseHeader: AgentConversationResponseHeader
  run: AgentConversationRun
}) {
  const reasoning = run.reasoningEffort
    ? ` · ${getVariantLabel(run.reasoningEffort)} reasoning`
    : ""
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className="h-px flex-1 bg-border" />
      <span className="flex items-center gap-1.5">
        <ProviderMark provider={responseHeader.provider} />
        Continued with{" "}
        {responseHeader.modelName ?? responseHeader.provider.name}
        {reasoning}
      </span>
      <span className="h-px flex-1 bg-border" />
    </div>
  )
}

function UserMessageAvatar({ author }: { author: string }) {
  return <CurrentUserAvatar fallbackName={author} />
}

// The orchestrator's messages to a story's agent: its own mark, not the person's face.
function OrchestratorAvatar() {
  return (
    <span
      aria-label="Orchestrator"
      className="flex size-8 shrink-0 items-center justify-center rounded-full border bg-background text-muted-foreground"
    >
      <WorkflowIcon className="size-4" aria-hidden />
    </span>
  )
}

function AgentResponseAvatar({
  responseHeader,
}: {
  responseHeader: AgentConversationResponseHeader
}) {
  return (
    <span
      aria-label={responseHeader.provider.name}
      className="flex size-8 shrink-0 items-center justify-center rounded-full border bg-background"
    >
      <ProviderMark provider={responseHeader.provider} />
    </span>
  )
}

export function MarkdownMessageActions({
  alwaysVisible = true,
  createdAt,
  markdown,
  onUndo,
  showFeedback,
  speed,
  undoDisabled,
}: {
  alwaysVisible?: boolean
  createdAt?: string | null
  markdown: string
  onUndo?: () => Promise<void> | void
  showFeedback?: boolean
  // How fast the model wrote the turn, beside the time.
  speed?: ReplySpeed
  undoDisabled?: boolean
}) {
  const [feedback, setFeedback] = React.useState<"dislike" | "like">()
  const [undoing, setUndoing] = React.useState(false)
  const dateLabel = messageActionDateLabel(createdAt)

  async function copy() {
    try {
      await writeClipboardText(markdown)
      toast.success("Message copied.", { position: "bottom-right" })
    } catch (error) {
      toast.error("Unable to copy", {
        description: errorMessage(error),
        position: "bottom-right",
      })
    }
  }

  async function undo() {
    if (!onUndo || undoing) return
    setUndoing(true)
    try {
      await onUndo()
    } catch (error) {
      toast.error("Unable to undo message", {
        description: errorMessage(error),
        position: "bottom-right",
      })
    } finally {
      setUndoing(false)
    }
  }

  function preventMouseFocus(event: React.MouseEvent<HTMLButtonElement>) {
    event.preventDefault()
  }

  return (
    <div
      className={cn(
        "flex min-h-6 items-center gap-3 transition-opacity",
        alwaysVisible
          ? "opacity-100"
          : "pointer-events-none opacity-0 group-focus-within/message:pointer-events-auto group-focus-within/message:opacity-100 group-hover/message:pointer-events-auto group-hover/message:opacity-100"
      )}
    >
      <div className="ml-auto flex shrink-0 items-center gap-3">
        {speed ? (
          <MarkdownActionTooltip label={describeReplySpeed(speed)}>
            <span className="shrink-0 text-xs font-medium text-muted-foreground tabular-nums">
              {formatReplySpeed(speed)}
            </span>
          </MarkdownActionTooltip>
        ) : null}
        {dateLabel ? (
          <time
            className="shrink-0 text-xs font-medium text-muted-foreground"
            dateTime={createdAt ?? undefined}
          >
            {dateLabel}
          </time>
        ) : null}
        <div className="flex shrink-0 items-center gap-1.5">
          <MarkdownActionTooltip label="Copy">
            <Button
              aria-label="Copy"
              onMouseDown={preventMouseFocus}
              onClick={copy}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <CopyIcon className="size-3" />
            </Button>
          </MarkdownActionTooltip>
          {onUndo ? (
            <MarkdownActionTooltip label={undoing ? "Undoing" : "Undo"}>
              <Button
                aria-label={undoing ? "Undoing" : "Undo"}
                disabled={undoDisabled || undoing}
                onMouseDown={preventMouseFocus}
                onClick={undo}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <RotateCcwIcon className="size-3" />
              </Button>
            </MarkdownActionTooltip>
          ) : null}
          {showFeedback ? (
            <>
              <MarkdownActionTooltip label="Like">
                <Button
                  aria-label="Like"
                  aria-pressed={feedback === "like"}
                  className={
                    feedback === "like"
                      ? "bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
                      : undefined
                  }
                  onClick={() =>
                    setFeedback(feedback === "like" ? undefined : "like")
                  }
                  onMouseDown={preventMouseFocus}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <ThumbsUpIcon className="size-3" />
                </Button>
              </MarkdownActionTooltip>
              <MarkdownActionTooltip label="Dislike">
                <Button
                  aria-label="Dislike"
                  aria-pressed={feedback === "dislike"}
                  className={
                    feedback === "dislike"
                      ? "bg-destructive/10 text-destructive hover:!bg-destructive/15 dark:bg-destructive/20 dark:hover:!bg-destructive/30"
                      : undefined
                  }
                  onClick={() =>
                    setFeedback(feedback === "dislike" ? undefined : "dislike")
                  }
                  onMouseDown={preventMouseFocus}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <ThumbsDownIcon className="size-3" />
                </Button>
              </MarkdownActionTooltip>
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function MarkdownActionTooltip({
  children,
  label,
}: {
  children: React.ReactNode
  label: string
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function agentDisplayActivities(run: AgentConversationRun) {
  const activities = run.activities ?? []
  const markdown = run.finalResponse?.trim()
  const last = activities.at(-1)
  if (!markdown) return activities
  if (last?.kind !== "message") {
    return finalResponseActivities(run, activities, markdown)
  }
  const finalDetail = sameStreamingMarkdown(last.detail, markdown)
    ? markdown
    : last.detail
  if (run.status !== "completed" && finalDetail === last.detail)
    return activities
  if (run.status === "completed" && finalDetail !== markdown) {
    return finalResponseActivities(run, activities, markdown)
  }
  return [
    ...activities.slice(0, -1),
    {
      ...last,
      detail: finalDetail,
      messageKind: "final" as const,
      status: "completed" as const,
      title: "Agent response",
    },
  ]
}

function agentTimelineActivities(run: AgentConversationRun) {
  const activities = agentDisplayActivities(run)
  const failure = failedRunResponse(run)
  if (!failure) return activities
  const hasVisibleResponse = activities.some(
    (activity) => activity.kind === "message" || activity.kind === "error"
  )
  return hasVisibleResponse ? activities : [...activities, failure]
}

function finalResponseActivities(
  run: AgentConversationRun,
  activities: UserStoryAgentActivity[],
  markdown: string
) {
  if (run.status !== "completed") return activities
  return [
    ...activities,
    {
      createdAt: run.completedAt ?? run.updatedAt ?? run.createdAt,
      detail: markdown,
      id: `${run.id}-final-response`,
      kind: "message" as const,
      messageKind: "final" as const,
      status: "completed" as const,
      title: "Agent response",
    },
  ]
}

function failedRunResponse(
  run: AgentConversationRun
): UserStoryAgentActivity | undefined {
  // A stopped turn ends on its own line (run.ending), not an error.
  if (run.status !== "failed") return undefined
  const response = (run.finalResponse ?? "").trim()
  return {
    createdAt: run.completedAt ?? run.updatedAt ?? run.createdAt,
    detail: response || "The turn ended without an answer.",
    id: `${run.id}-failed-response`,
    kind: "error",
    status: "failed",
    title: "Failed",
  }
}

function sameStreamingMarkdown(left: string | undefined, right: string) {
  const normalizedLeft = normalizedMarkdown(left ?? "")
  const normalizedRight = normalizedMarkdown(right)
  if (!normalizedLeft) return false
  return (
    normalizedLeft === normalizedRight ||
    normalizedRight.startsWith(normalizedLeft) ||
    sameLeadingMarkdown(normalizedLeft, normalizedRight)
  )
}

function sameLeadingMarkdown(left: string, right: string) {
  const prefixLength = Math.min(left.length, right.length, 80)
  if (prefixLength < 40) return false
  return left.slice(0, prefixLength) === right.slice(0, prefixLength)
}

function normalizedMarkdown(value: string) {
  return value.trim().replace(/\r\n?/g, "\n")
}

async function writeClipboardText(value: string) {
  if (!navigator.clipboard?.writeText) {
    throw new Error("Clipboard is not available.")
  }
  await navigator.clipboard.writeText(value)
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function commentDateLabel(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "Just now"
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date)
}

function messageActionDateLabel(value: string | null | undefined) {
  if (!value) return undefined
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return undefined
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date)
}

// A message sent into the running turn, shown as the person's own message.
function steerComment(
  activity: UserStoryAgentActivity
): AgentConversationComment {
  return {
    author: activity.title,
    body: activity.detail,
    createdAt: activity.createdAt,
    fileAttachments: activity.fileAttachments,
    id: activity.id,
    ...(activity.origin ? { origin: activity.origin } : {}),
  }
}

function runComment(
  run: AgentConversationRun,
  commentsById: Map<string, AgentConversationComment>
) {
  const commentId = run.commentId ?? run.messageId
  return commentId ? commentsById.get(commentId) : undefined
}

// Only items that arrived in the last few seconds animate in. Opening a
// conversation shows its history at once instead of replaying every entrance.
const freshItemWindowMs = 15_000

function isFreshTimestamp(value: string | null | undefined) {
  if (!value) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && Date.now() - time < freshItemWindowMs
}

// Decided once, at mount, so the class never flips during streaming.
function useEnterAnimation(createdAt: string | null | undefined) {
  const [entering] = React.useState(() => isFreshTimestamp(createdAt))
  return entering
}

// "Draft saved" appears once typing pauses: drafts are kept per conversation
// and per story, so closing the app never loses what was being written.
function DraftSavedHint({
  hidden,
  message,
}: {
  hidden?: boolean
  message: string
}) {
  const [saved, setSaved] = React.useState(false)
  const hasText = Boolean(message.trim())
  React.useEffect(() => {
    const reset = requestAnimationFrame(() => setSaved(false))
    if (!hasText) return () => cancelAnimationFrame(reset)
    const timer = window.setTimeout(() => setSaved(true), 900)
    return () => {
      cancelAnimationFrame(reset)
      window.clearTimeout(timer)
    }
  }, [hasText, message])
  return (
    <span
      aria-live="polite"
      className={cn(
        "pointer-events-none absolute bottom-full left-(--plan-tab-end,1.25rem) z-10 col-span-full row-start-2 row-end-3 mb-1.5 flex items-center gap-1 text-[11px] text-muted-foreground transition-opacity duration-300",
        saved && hasText && !hidden ? "opacity-100" : "opacity-0"
      )}
    >
      <CheckIcon className="size-3" /> Draft saved
    </span>
  )
}
