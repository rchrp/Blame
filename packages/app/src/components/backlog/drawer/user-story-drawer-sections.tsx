import { StoryPlanTab } from "@/components/chat/plan/story-plan"
import type { FileAttachmentReplacement } from "./user-story-attachment-files"
import * as React from "react"

import type {
  BacklogColumnId,
  UserStory,
  UserStoryFileAttachment,
} from "@/components/backlog/data/backlog-data"
import { userStoryDisplayId } from "@/components/backlog/data/backlog-data"
import type { PendingCodeSelectionAttachment } from "@/components/backlog/shared/comment-attachment-events"
import type { UserStoryDrawerMode } from "@/components/backlog/shared/backlog-types"
import type { VcsFileDiff } from "@/components/backlog/development/development-workspace"
import {
  MarkdownEditor,
  type PendingFileAttachment,
} from "@/components/backlog/drawer/markdown-editor"
import { RuntimeProfileSelector } from "@/components/backlog/drawer/runtime-profile-selector"
import { BranchSelector } from "@/components/backlog/drawer/branch-selector"
import { StoryDrawerProgress } from "@/components/backlog/lifecycle/story-drawer-progress"
import { StartsAfterField } from "@/components/backlog/drawer/starts-after-field"
import { composerDraftStorageKey } from "@/components/backlog/drawer/composer-draft-storage"
import type { SpeechTarget } from "@/components/backlog/drawer/speech-session-store"
import { useStoryRunMode, type StoryRunMode } from "@/lib/runtime-preference"
import type { Ambition } from "@/lib/personalization"
import { PersonalizationMenu } from "@/components/personalization/personalization-menu"
import {
  commentButtonLabel,
  hasConversation,
  isEditable,
} from "@/components/backlog/drawer/user-story-drawer-helpers"
import { QueuedMessages } from "@/components/chat/engine/queued-messages"
import {
  AgentConversationComposer,
  AgentConversationTimeline,
  screenshotOwnerFor,
  MarkdownMessageActions,
  type AgentConversationRun,
  type AgentConversationUserMessageUndo,
} from "@/components/chat/agent-conversation"
import { agentConversationResponseHeader } from "@/components/chat/agent-conversation-header"
import { useAgentTurnMetrics } from "@/components/chat/agent-turn-metrics"
import { ModelSelector } from "@/components/model/model-selector"
import { SelectorGroup } from "@/components/ui/selector-group"
import {
  saveStoryModelChoice,
  useStoryModelChoice,
} from "@/components/backlog/data/story-model-choice"
import type { CloudAiModelPreference } from "@/context/cloud-auth"
import { useModelSelection } from "@/components/model/model-selection"
import { useProjects } from "@/context/projects"
import { useCloudAuth } from "@/context/cloud-auth"
import { storyUltraKey } from "@/lib/conversation-ultra"
import { useConversationUltra } from "@/lib/use-conversation-ultra"
import { useLatestCallback } from "@/lib/use-latest-callback"
import { useStoryConversation } from "./story-conversation"

type UserStoryCommentComposerProps = {
  // The ambition kept with this story; null follows the account's.
  ambition: Ambition | null
  commentCodeSelectionAttachments: PendingCodeSelectionAttachment[]
  commentFileAttachments: PendingFileAttachment[]
  comment: string
  commentEditorKey: number
  commentRef: React.RefObject<HTMLDivElement | null>
  commentSubmitting: boolean
  onCommentChange: (comment: string) => void
  onCommentCodeSelectionAttachmentRemove: (id: string) => void
  onCommentFileAttachmentRemove: (id: string) => void
  onCommentFileAttachmentsReplace: (
    replacements: FileAttachmentReplacement[]
  ) => void
  onCommentFileAttachmentsAdd: (attachments: UserStoryFileAttachment[]) => void
  onCommentSubmit: () => void
  onCommentSendNow?: () => void
  onAmbitionChange: (ambition: Ambition | null) => void
  // Pauses the running agent (the composer's stop button).
  onAgentPause?: () => void
  onFileLinkClick?: (path: string) => void
  status: BacklogColumnId
  userStory?: UserStory
}

type UserStoryFixedSectionProps = UserStoryCommentComposerProps & {
  actions?: React.ReactNode
  mode: UserStoryDrawerMode
}

export const UserStoryContent = React.memo(function UserStoryContent({
  ambition,
  mode,
  onCommentUndo,
  onAmbitionChange,
  onSummaryChange,
  onSummaryCodeSelectionAttachmentRemove,
  onSummaryFileAttachmentRemove,
  onSummaryFileAttachmentsAdd,
  onSummaryFileAttachmentsReplace,
  onFileLinkClick,
  onChangedFileClick,
  onRunModeChange,
  onTargetBranchChange,
  runner,
  onStartsAfterChange,
  loadChangedFileDiffs,
  runMode,
  startsAfter,
  status,
  summary,
  summaryCodeSelectionAttachments,
  summaryFileAttachments,
  summaryRef,
  targetBranch,
  userStory,
}: {
  // The ambition kept with this story; null follows the account's.
  ambition?: Ambition | null
  loadChangedFileDiffs?: Parameters<
    typeof AgentConversationTimeline
  >[0]["loadChangedFileDiffs"]
  mode: UserStoryDrawerMode
  onAmbitionChange?: (ambition: Ambition | null) => void
  // Where this story runs (Local Container, Cloud Preview or Direct).
  runMode?: StoryRunMode | null
  // The Blame server it runs on (`runnerId`), chosen with the run mode.
  runner?: string | null
  onRunModeChange?: (mode: StoryRunMode, runner: string | null) => void
  // The branch the story starts from and merges into.
  targetBranch?: string | null
  onTargetBranchChange?: (branch: string) => void
  // The stories it starts after; saved at once, or refused with a message.
  startsAfter?: readonly string[] | null
  onStartsAfterChange?: (storyIds: string[]) => Promise<unknown> | void
  /** Undoes a message to the agent; its text goes back to the composer. */
  onCommentUndo?: (target: StoryMessageUndo) => Promise<void>
  onSummaryChange?: (summary: string) => void
  onSummaryCodeSelectionAttachmentRemove: (id: string) => void
  onSummaryFileAttachmentRemove: (id: string) => void
  onSummaryFileAttachmentsReplace: (
    replacements: FileAttachmentReplacement[]
  ) => void
  onSummaryFileAttachmentsAdd: (attachments: UserStoryFileAttachment[]) => void
  onFileLinkClick?: (path: string) => void
  onChangedFileClick?: (path: string, diffs: VcsFileDiff[]) => void
  status: BacklogColumnId
  summary: string
  summaryCodeSelectionAttachments: PendingCodeSelectionAttachment[]
  summaryFileAttachments: PendingFileAttachment[]
  summaryRef: React.RefObject<HTMLDivElement | null>
  userStory?: UserStory
}) {
  const project = useProjects().activeProject
  const mentionDirectory = useFileMentionDirectory(status, userStory)
  const editable = isEditable(mode, status, userStory)
  const stableLoadChangedFileDiffs = useLatestCallback(
    (from: string, to: string | undefined) =>
      loadChangedFileDiffs?.(from, to) ?? Promise.resolve([])
  )
  const stableOnCommentUndo = useLatestCallback(
    async (target: StoryMessageUndo) => {
      await onCommentUndo?.(target)
    }
  )
  const storyRuns = useStoryConversation().conversation?.runs
  const stableOnFileLinkClick = useLatestCallback((path: string) => {
    onFileLinkClick?.(path)
  })
  const stableOnChangedFileClick = useLatestCallback(
    (path: string, diffs: VcsFileDiff[]) => {
      onChangedFileClick?.(path, diffs)
    }
  )
  return (
    <>
      <div className="group/message grid gap-3">
        <MarkdownEditor
          focusOnType
          speechSessionKey={`backlog-summary:${project?.id}:${userStory?.id ?? "new"}`}
          speechTarget={summarySpeechTarget(mode, userStory)}
          codeSelectionAttachments={summaryCodeSelectionAttachments}
          fileAttachments={summaryFileAttachments}
          mentionDirectory={mentionDirectory}
          ref={summaryRef}
          markdown={summary}
          onCodeSelectionAttachmentRemove={
            onSummaryCodeSelectionAttachmentRemove
          }
          onFileAttachmentRemove={onSummaryFileAttachmentRemove}
          onFileAttachmentsAdd={onSummaryFileAttachmentsAdd}
          onFileAttachmentsReplace={onSummaryFileAttachmentsReplace}
          onFileLinkClick={onFileLinkClick}
          onMarkdownChange={onSummaryChange}
          personalizationMenu={
            mode === "create" && onAmbitionChange ? (
              <PersonalizationMenu
                ambition={{
                  value: ambition ?? null,
                  onChange: onAmbitionChange,
                }}
              />
            ) : undefined
          }
          readOnly={!editable}
          toolbarStart={
            editable ? (
              <SelectorGroup>
                <RuntimeProfileSelector
                  value={runMode}
                  runner={runner}
                  onChange={onRunModeChange}
                />
                <StoryBranchSelector
                  runMode={runMode}
                  value={targetBranch}
                  onChange={onTargetBranchChange}
                />
              </SelectorGroup>
            ) : undefined
          }
          toolbarEnd={
            editable ? (
              <MarkdownEditorModelSelector
                onServer={Boolean(runner) || runMode === "vercel-compose"}
              />
            ) : undefined
          }
          placeholder="Describe the user story, expected behavior, and acceptance criteria."
          // Room to write; once sent, what becomes of it shows right under.
          minHeight={editable ? "min-h-80" : "min-h-40"}
          maxHeight="max-h-180"
        />
        {(onStartsAfterChange || summary.trim()) && (
          <div className="flex min-w-0 items-start justify-between gap-2">
            {onStartsAfterChange ? (
              <StartsAfterField
                // Until it starts: in the backlog or queued, or being written.
                editable={
                  mode === "create" ||
                  status === "backlog" ||
                  status === "ready"
                }
                onChange={onStartsAfterChange}
                storyId={userStory?.id}
                value={startsAfter ?? []}
              />
            ) : null}
            {summary.trim() ? (
              <div className="ml-auto self-center">
                <MarkdownMessageActions
                  alwaysVisible={summaryActionsAlwaysVisible(storyRuns)}
                  createdAt={userStory?.createdAt}
                  markdown={summary}
                />
              </div>
            ) : null}
          </div>
        )}
      </div>
      {userStory && mode !== "create" ? (
        <StoryDrawerProgress story={userStory} />
      ) : null}
      <div className="mx-auto w-full max-w-4xl">
        <AgentRunTimeline
          loadChangedFileDiffs={
            loadChangedFileDiffs ? stableLoadChangedFileDiffs : undefined
          }
          connectSummaryActions={Boolean(summary.trim())}
          userStory={userStory}
          onFileLinkClick={onFileLinkClick ? stableOnFileLinkClick : undefined}
          onChangedFileClick={
            onChangedFileClick ? stableOnChangedFileClick : undefined
          }
          onCommentUndo={
            status === "in-review" && onCommentUndo
              ? stableOnCommentUndo
              : undefined
          }
        />
      </div>
    </>
  )
})

export const UserStoryFixedSection = React.memo(function UserStoryFixedSection({
  actions,
  mode,
  ...commentComposerProps
}: UserStoryFixedSectionProps) {
  const commentComposerVisible =
    mode !== "create" &&
    (commentComposerProps.status !== "backlog" ||
      hasConversation(commentComposerProps.userStory))

  if (!commentComposerVisible && !actions) return null

  return (
    <div className={fixedSectionClassName(commentComposerVisible)}>
      <div
        aria-hidden="true"
        className="surface-fade-bottom pointer-events-none absolute inset-0"
      />
      <div className="relative grid gap-3">
        {commentComposerVisible ? (
          <div className="transition-[margin] duration-500 ease-out lg:mr-(--story-panel-inset,0px)">
            <div className="mx-auto w-full max-w-4xl">
              <UserStoryCommentComposer {...commentComposerProps} />
            </div>
          </div>
        ) : null}
        {actions ? (
          // On the right edge, lined up with the stats panel and with the
          // actions of the other tabs.
          <div className="flex justify-end">{actions}</div>
        ) : null}
      </div>
    </div>
  )
})

function UserStoryCommentComposer({
  ambition,
  commentCodeSelectionAttachments,
  commentFileAttachments,
  comment,
  commentEditorKey,
  commentRef,
  commentSubmitting,
  onCommentChange,
  onCommentCodeSelectionAttachmentRemove,
  onCommentFileAttachmentRemove,
  onCommentFileAttachmentsAdd,
  onCommentFileAttachmentsReplace,
  onCommentSubmit,
  onCommentSendNow,
  onAmbitionChange,
  onAgentPause,
  onFileLinkClick,
  status,
  userStory,
}: UserStoryCommentComposerProps) {
  const agentRunning =
    status === "in-progress" && userStory?.agentStatus === "Running"
  const project = useProjects().activeProject
  const mentionDirectory = useFileMentionDirectory(status, userStory)
  // The latest turn's duration and line counts, from its records.
  const lastRun = useStoryConversation().conversation?.runs.at(-1)
  const turnMetrics = useAgentTurnMetrics({
    root: userStory?.worktree ?? mentionDirectory,
    run: lastRun,
    startedAt: lastRun?.createdAt,
  })

  return (
    <AgentConversationComposer
      agentRunning={agentRunning}
      onAgentCancel={onAgentPause}
      queueWhileRunning
      speechSessionKey={`backlog-comment:${project?.id}:${userStory?.id}`}
      speechTarget={{
        draftKey: backlogDraftKey(userStory),
        label: `your message on ${userStory ? userStoryDisplayId(userStory) : "this story"}`,
      }}
      codeSelectionAttachments={commentCodeSelectionAttachments}
      disabled={status === "done"}
      submitting={commentSubmitting}
      editorKey={commentEditorKey}
      editorRef={commentRef}
      fileAttachments={commentFileAttachments}
      mentionDirectory={mentionDirectory}
      message={comment}
      onCodeSelectionAttachmentRemove={onCommentCodeSelectionAttachmentRemove}
      onFileAttachmentRemove={onCommentFileAttachmentRemove}
      onFileAttachmentsAdd={onCommentFileAttachmentsAdd}
      onFileAttachmentsReplace={onCommentFileAttachmentsReplace}
      onFileLinkClick={onFileLinkClick}
      onMessageChange={onCommentChange}
      onMessageSubmit={onCommentSubmit}
      onMessageSendNow={onCommentSendNow}
      planTab={<StoryPlanTab />}
      personalizationMenu={
        userStory && status !== "done" ? (
          <PersonalizationMenu
            ambition={{ value: ambition, onChange: onAmbitionChange }}
          />
        ) : undefined
      }
      placeholder={
        agentRunning
          ? "Message the agent: ↵ right now, ⌘↵ when it finishes"
          : commentPlaceholder(status)
      }
      submitLabel={
        agentRunning ? "Send to the agent now" : commentButtonLabel(status)
      }
      toolbarEnd={
        userStory && status !== "done" ? (
          <StoryCommentModelSelector userStory={userStory} />
        ) : undefined
      }
      turnMetrics={turnMetrics}
    />
  )
}

// Picks the model and reasoning of this story's next turn, without changing
// the default used by new stories.
const StoryCommentModelSelector = React.memo(
  function StoryCommentModelSelector({ userStory }: { userStory: UserStory }) {
    const preference = useStoryModelChoice(userStory)
    const storyId = userStory.id
    const scope = React.useMemo(
      () => ({
        preference,
        onChange: (next: CloudAiModelPreference) =>
          saveStoryModelChoice(storyId, next),
      }),
      [preference, storyId]
    )
    const [ultra, setUltra] = useConversationUltra(storyUltraKey(storyId))
    return (
      <ModelSelector
        appearance="composer"
        onServer={
          Boolean(userStory.runnerId) || userStory.runMode === "vercel-compose"
        }
        role="agent"
        scope={scope}
        ultra={{ checked: ultra, onCheckedChange: setUltra }}
        warnOnModelChange={Boolean(
          userStory.agentModels?.length || userStory.engineSessionId
        )}
      />
    )
  }
)

function commentPlaceholder(status: BacklogColumnId) {
  if (status === "done") return "Comments are read-only after merge."
  return "Add a comment"
}

function fixedSectionClassName(commentComposerVisible: boolean) {
  if (commentComposerVisible) {
    return "pointer-events-auto relative -mx-4 px-4 pt-4 pb-4"
  }
  return "pointer-events-auto relative -mx-4 px-4 pt-6 pb-4"
}

function useFileMentionDirectory(
  status: BacklogColumnId,
  userStory: UserStory | undefined
) {
  const projects = useProjects()
  return fileMentionDirectory(status, userStory, projects.activeProject?.path)
}

const AgentRunTimeline = React.memo(function AgentRunTimeline({
  connectSummaryActions,
  loadChangedFileDiffs,
  onCommentUndo,
  onFileLinkClick,
  onChangedFileClick,
  userStory,
}: AgentRunTimelineProps) {
  const modelSelection = useModelSelection()
  const { conversation, queue } = useStoryConversation()
  const lastModel = userStory?.agentModels?.at(-1)
  const responseHeader = agentConversationResponseHeader({
    modelId: lastModel?.modelId,
    providerId: lastModel?.providerId,
    providers: modelSelection.allProviders,
  })
  const providers = modelSelection.allProviders
  const responseHeaderForRun = React.useCallback(
    (run: { modelId?: string | null; providerId?: string | null }) =>
      run.providerId && run.modelId
        ? agentConversationResponseHeader({
            modelId: run.modelId,
            providerId: run.providerId,
            providers,
          })
        : undefined,
    [providers]
  )
  const rewindTargets = conversation?.rewindTargets
  const undo = React.useCallback(
    async (target: AgentConversationUserMessageUndo) => {
      const rewind = rewindTargets?.get(target.comment.id)
      if (rewind) await onCommentUndo?.({ body: target.comment.body, rewind })
    },
    [onCommentUndo, rewindTargets]
  )

  return (
    <AgentConversationTimeline
      comments={conversation?.comments ?? []}
      loadChangedFileDiffs={loadChangedFileDiffs}
      onFileLinkClick={onFileLinkClick}
      onChangedFileClick={onChangedFileClick}
      onUserMessageUndo={onCommentUndo ? undo : undefined}
      queued={
        queue && conversation?.queued.length ? (
          <QueuedMessages
            controls={queue}
            onFileLinkClick={onFileLinkClick}
            queued={conversation.queued}
          />
        ) : undefined
      }
      responseHeader={responseHeader}
      responseHeaderForRun={responseHeaderForRun}
      runs={conversation?.runs ?? []}
      screenshotOwner={screenshotOwnerFor("userStory", userStory?.id)}
      topOffset={connectSummaryActions ? "message-actions" : "default"}
    />
  )
})

export type StoryMessageUndo = {
  body: string
  rewind: { to: number; workspace: boolean }
}

type AgentRunTimelineProps = {
  connectSummaryActions?: boolean
  loadChangedFileDiffs?: Parameters<
    typeof AgentConversationTimeline
  >[0]["loadChangedFileDiffs"]
  onCommentUndo?: (target: StoryMessageUndo) => Promise<void>
  onFileLinkClick?: (path: string) => void
  onChangedFileClick?: (path: string, diffs: VcsFileDiff[]) => void
  userStory?: UserStory
}

// Direct stories run on the project folder's own branch: shown, not chosen.
const StoryBranchSelector = React.memo(function StoryBranchSelector({
  onChange,
  runMode,
  value,
}: {
  onChange?: (branch: string) => void
  runMode?: StoryRunMode | null
  value?: string | null
}) {
  const premium = useCloudAuth().license?.licensed === true
  const accountRunMode = useStoryRunMode(premium)
  return (
    <BranchSelector
      readOnly={(runMode ?? accountRunMode) === "direct"}
      value={value}
      onChange={onChange}
    />
  )
})
const MarkdownEditorModelSelector = React.memo(
  function ModelSelectorBoundary({ onServer }: { onServer: boolean }) {
    return <ModelSelector appearance="composer" onServer={onServer} />
  }
)

function summaryActionsAlwaysVisible(
  runs: readonly AgentConversationRun[] | undefined
) {
  if (!runs?.length) return true
  return !runs.some(
    (run) =>
      run.kind !== "initial" ||
      (run.activities ?? []).some((activity) => activity.kind === "message")
  )
}

function fileMentionDirectory(
  status: BacklogColumnId,
  userStory: UserStory | undefined,
  projectPath: string | undefined
) {
  if (status === "backlog" || status === "ready") return projectPath
  if (status === "in-progress" || status === "in-review")
    return userStory?.worktree ?? undefined
}

// The same saved draft the drawer writes while typing.
function backlogDraftKey(userStory?: UserStory) {
  return composerDraftStorageKey(
    userStory?.projectId ?? "project",
    "backlog",
    userStory?.id
  )
}

// A new story's description is a saved draft; an existing one is the story.
function summarySpeechTarget(
  mode: UserStoryDrawerMode,
  userStory?: UserStory
): SpeechTarget {
  if (mode === "create")
    return { draftKey: backlogDraftKey(), label: "the new story" }
  return {
    label: userStory
      ? `${userStoryDisplayId(userStory)} description`
      : "the story description",
  }
}
