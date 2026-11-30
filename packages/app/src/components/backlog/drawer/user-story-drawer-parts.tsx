import type {
  DrawerAction,
  UserStoryDrawerMode,
  UserStoryDrawerTab,
} from "@/components/backlog/shared/backlog-types"
import type {
  UserStory,
  UserStoryDraft,
  UserStoryFileAttachment,
  UserStoryUpdate,
} from "@/components/backlog/data/backlog-data"
import {
  UserStoryTitleCloud,
} from "@/components/backlog/shared/user-story-title-cloud"
import { Input } from "@/components/ui/input"
import * as React from "react"
import { readableError } from "@/lib/readable-error"
import { cn } from "@/lib/utils"
import { useElementHeight } from "@/hooks/use-element-height"
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { missingUserStoryTitle } from "@/pages/backlog/queued-story-title"
import {
  emptyStoryDraft,
  emptyStoryRequest,
  storyRequest,
} from "@/pages/backlog/story-request"
import type { ComposerDraft } from "@/components/backlog/drawer/composer-draft-storage"
import type {
  PendingCodeSelectionAttachment,
} from "@/components/backlog/shared/comment-attachment-events"


export type PendingComposerDraft = {
  draft: ComposerDraft
  key: string
}

export function initialDrawerTab(
  hasDevelopment: boolean,
  hasPreview: boolean,
  focusComment: boolean | undefined,
  initialTab: UserStoryDrawerTab
) {
  if (focusComment || !hasDevelopment) return "user-story"
  if (initialTab === "preview" && !hasPreview) return "user-story"
  return initialTab
}

export function DrawerHeaderTitle({
  mode,
  onTitleChange,
  title,
  titleGenerating,
  userStory,
}: {
  mode: UserStoryDrawerMode
  onTitleChange: (title: string) => void
  title: string
  titleGenerating?: boolean
  userStory?: UserStory
}) {
  return (
    <UserStoryTitleCloud active={titleGenerating} className="block w-full">
      <Input
        value={title}
        onChange={(event) => onTitleChange(event.currentTarget.value)}
        placeholder="User story title"
        readOnly={
          mode !== "create" &&
          userStory?.status !== "backlog" &&
          userStory?.status !== "discarded"
        }
        className="-mx-2 !h-auto rounded-md !border-transparent !bg-transparent px-2 py-1 font-heading !text-3xl leading-tight font-semibold shadow-none hover:!border-transparent focus:!border-transparent focus-visible:!border-transparent focus-visible:!ring-0 active:!border-transparent md:!text-3xl dark:!bg-transparent"
      />
    </UserStoryTitleCloud>
  )
}

export function DrawerBody({
  children,
  fixedSection,
  headerTabsVisible,
  headerStacked = false,
  resetKey,
  sidebarOpen,
}: {
  children: React.ReactNode
  fixedSection?: React.ReactNode
  headerTabsVisible: boolean
  headerStacked?: boolean
  resetKey: string
  sidebarOpen: boolean
}) {
  const fixedSectionRef = React.useRef<HTMLDivElement>(null)
  const fixedSectionHeight = useElementHeight(fixedSectionRef, Boolean(fixedSection))
  const topPaddingClassName = headerTabsVisible
    ? headerStacked
      ? "pt-50 sm:pt-40 md:pt-36"
      : "pt-40 md:pt-36"
    : headerStacked
      ? "pt-42 sm:pt-28"
      : "pt-28"
  // While the stats panel is expanded, the thread and the composer keep
  // clear of it, with the same gutter as the header. The action
  // buttons still span the whole width, on the right.
  const contentClassName = cn(
    "flex flex-col gap-6 px-(--story-drawer-gutter) transition-[margin] duration-500 ease-out lg:mr-(--story-panel-inset)",
    topPaddingClassName
  )
  const fixedSectionClassName =
    "pointer-events-none absolute right-0 bottom-0 left-0 z-20"
  const fixedSectionContentClassName = "w-full px-(--story-drawer-gutter)"
  const bottomInset = Math.max(fixedSectionHeight + 16, 24)

  return (
    <div
      className={cn(
        "relative h-full min-h-0 overflow-hidden [--story-panel-inset:0px]",
        sidebarOpen && "lg:[--story-panel-inset:21rem]"
      )}
    >
      <MessageScrollerProvider key={resetKey}>
        <MessageScroller className="h-full">
          <MessageScrollerViewport aria-label="User story details">
            <MessageScrollerContent
              className={contentClassName}
              role="group"
              style={{ paddingBottom: bottomInset }}
            >
              {children}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton
            className="right-6 z-30"
            style={{ bottom: bottomInset + 16 }}
          />
        </MessageScroller>
      </MessageScrollerProvider>
      {fixedSection ? (
        <div ref={fixedSectionRef} className={fixedSectionClassName}>
          <div className={fixedSectionContentClassName}>{fixedSection}</div>
        </div>
      ) : null}
    </div>
  )
}

export function drawerComposerDraft(input: {
  comment: string
  commentCodeSelectionAttachments: ComposerDraft["codeSelectionAttachments"]
  commentFileAttachments: ComposerDraft["fileAttachments"]
  mode: UserStoryDrawerMode
  summary: string
  summaryCodeSelectionAttachments: ComposerDraft["codeSelectionAttachments"]
  summaryFileAttachments: ComposerDraft["fileAttachments"]
}): ComposerDraft {
  const createMode = input.mode === "create"
  return {
    markdown: createMode ? input.summary : input.comment,
    codeSelectionAttachments: createMode
      ? input.summaryCodeSelectionAttachments
      : input.commentCodeSelectionAttachments,
    fileAttachments: createMode
      ? input.summaryFileAttachments
      : input.commentFileAttachments,
  }
}

export function updatePendingDraftMarkdown(
  pendingDraftRef: React.RefObject<PendingComposerDraft | undefined>,
  enabled: boolean,
  markdown: string
) {
  const pendingDraft = pendingDraftRef.current
  if (!enabled || !pendingDraft) return
  pendingDraft.draft = { ...pendingDraft.draft, markdown }
}

/** Focuses what is written in a part of the drawer. */
export function focusEditor(part: HTMLElement | null) {
  part
    ?.querySelector<HTMLElement>("[data-markdown-editor-input='true']")
    ?.focus()
}

export type DrawerActionFailure = { error: unknown; title: string }

/**
 * The drawer's buttons, under why the last one failed: a toast would lie
 * over them, where the person tries again.
 */
export function DrawerActionBar({
  children,
  failure,
}: {
  children: React.ReactNode
  failure?: DrawerActionFailure
}) {
  if (!failure) return children
  return (
    <div className="flex min-w-0 flex-col items-end gap-2">
      <div
        className="pointer-events-auto max-w-md animate-in rounded-xl border border-destructive/30 bg-popover px-3 py-2 text-sm shadow-sm duration-200 fade-in-0 motion-reduce:animate-none"
        role="alert"
      >
        <p className="font-medium text-destructive">{failure.title}</p>
        <p className="max-h-24 overflow-auto break-words text-muted-foreground">
          {readableError(failure.error)}
        </p>
      </div>
      {children}
    </div>
  )
}

// What is missing to do it: a story asks something of its agent, and a
// draft holds something to come back to.
export function storyRequestProblem(
  action: DrawerAction,
  story: { attachments: boolean; summary: string; title: string }
) {
  const sends = action === "Send to Dev Agent"
  const saves = action === "Save as Draft"
  if (!sends && !saves) return undefined
  const untitled = missingUserStoryTitle(story.title)
  if (storyRequest({ ...story, untitled })) return undefined
  return sends ? emptyStoryRequest : emptyStoryDraft
}

export function createInput(
  action: DrawerAction,
  title: string,
  summary: string,
  codeSelectionAttachments: PendingCodeSelectionAttachment[],
  fileAttachments: UserStoryFileAttachment[] = []
): Omit<UserStoryDraft, "projectId"> {
  const queued = action === "Send to Dev Agent"
  // A queued story's agent reads its description only.
  const request = queued
    ? storyRequest({
        attachments: Boolean(
          codeSelectionAttachments.length || fileAttachments.length
        ),
        summary,
        title,
        untitled: missingUserStoryTitle(title),
      })
    : undefined
  return {
    codeSelectionAttachments,
    fileAttachments,
    status: queued ? "ready" : "backlog",
    summary: request ?? summary,
    title: title.trim() || "Untitled user story",
  }
}

export function actionInput(
  action: DrawerAction,
  title: string,
  summary: string,
  codeSelectionAttachments: PendingCodeSelectionAttachment[],
  fileAttachments: UserStoryFileAttachment[]
): UserStoryUpdate {
  const base = {
    codeSelectionAttachments,
    fileAttachments,
    summary,
    title: title.trim() || "Untitled user story",
  }
  if (action === "Send to Dev Agent")
    return { ...base, agentLastError: null, status: "ready" }
  if (action === "Dequeue") return { status: "backlog" }
  if (action === "Stop Agent")
    return {
      agentStatus: null,
      discardedReason: "Stopped by user",
      status: "discarded",
    }
  if (action === "Reject")
    return { discardedReason: "Rejected during review", status: "discarded" }
  if (action === "Rework as Draft")
    return { discardedReason: null, status: "backlog" }
  return base
}

export function createdAtLabel(userStory?: UserStory) {
  if (!userStory?.createdAt) return "New draft"
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
  }).format(new Date(userStory.createdAt))
}

export function isSendToDevAgentShortcut(event: KeyboardEvent) {
  return (
    event.key === "Enter" &&
    !event.repeat &&
    !event.altKey &&
    !event.shiftKey &&
    (event.ctrlKey || event.metaKey)
  )
}

export function mergeAttachments<T extends { id: string }>(current: T[], loaded: T[]) {
  const loadedIds = new Set(loaded.map((attachment) => attachment.id))
  const missing = loaded.filter(
    (attachment) => !current.some((item) => item.id === attachment.id)
  )
  if (!missing.length && current.every((item) => loadedIds.has(item.id))) {
    return current
  }
  return [...missing, ...current]
}
