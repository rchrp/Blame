import * as React from "react"
import { ChevronDownIcon } from "lucide-react"

import {
  DevelopmentDiffView,
  largeDiffLineLimit,
  patchLineCount,
} from "@/components/backlog/development/development-diff-view"
import { DiffStats } from "@/components/backlog/development/development-diff-stats"
import { DevelopmentFileIcon } from "@/components/backlog/development/development-file-icon"
import type { VcsFileDiff } from "@/components/backlog/development/development-workspace"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

type DiffSectionProps = {
  diff: VcsFileDiff
  defaultOpen?: boolean
  hideHeader?: boolean
  onOpenFile?: (path: string) => void
}

export function DevelopmentDiffSection({
  defaultOpen = false,
  diff,
  hideHeader = false,
  onOpenFile,
}: DiffSectionProps) {
  const sectionRef = React.useRef<HTMLElement>(null)
  const viewportRef = React.useRef<HTMLDivElement>(null)
  const contentRef = React.useRef<HTMLDivElement>(null)
  const patchId = React.useId()
  const [expanded, setExpanded] = React.useState(defaultOpen)
  const [truncated, setTruncated] = React.useState(false)
  const lineCount = React.useMemo(
    () => (diff.patch ? patchLineCount(diff.patch) : 0),
    [diff.patch]
  )
  // A review can list hundreds of files (an untracked dependency folder,
  // generated code): each diff renders once its section nears the view, and
  // a very large one only in the file's own view.
  const large = lineCount > largeDiffLineLimit
  const nearView = useNearView(sectionRef, defaultOpen)

  React.useEffect(() => {
    if (defaultOpen) sectionRef.current?.scrollIntoView({ block: "start" })
  }, [defaultOpen])

  React.useLayoutEffect(() => {
    const viewport = viewportRef.current
    const content = contentRef.current
    if (!viewport || !content || expanded) return
    const measure = () =>
      setTruncated(content.offsetHeight > viewport.clientHeight + 1)
    const observer = new ResizeObserver(measure)
    measure()
    observer.observe(content)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [expanded])

  const showToggle = Boolean(diff.patch && !large && (expanded || truncated))
  return (
    <section
      ref={sectionRef}
      className="relative min-w-0 scroll-mt-3 bg-workspace-panel"
    >
      {!hideHeader && (
        <div className="flex min-w-0 items-center gap-2 border-b border-foreground/8 bg-foreground/3 px-2 py-1">
          <div className="flex min-w-0 flex-1 items-center gap-2 px-1 text-sm">
            <DevelopmentFileIcon
              className="shrink-0"
              node={{ path: diff.file, type: "file" }}
            />
            <span className="truncate font-medium" title={diff.file}>
              {diff.file}
            </span>
          </div>
          {diff.status && (
            <span className="text-xs text-muted-foreground capitalize">
              {diff.status}
            </span>
          )}
          <DiffStats compact diff={diff} />
          {onOpenFile && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`Open ${diff.file}`}
              onClick={() => onOpenFile(diff.file)}
            >
              Open
            </Button>
          )}
        </div>
      )}
      <div
        id={patchId}
        ref={viewportRef}
        className={cn(
          "min-w-0",
          expanded ? "max-h-[60vh] overflow-auto" : "max-h-28 overflow-clip"
        )}
        inert={!expanded && truncated}
        tabIndex={expanded ? 0 : undefined}
        aria-label={expanded ? `Diff for ${diff.file}` : undefined}
      >
        <div ref={contentRef} className="min-w-0">
          {large ? (
            <LargeDiffNotice
              lineCount={lineCount}
              onOpen={onOpenFile && (() => onOpenFile(diff.file))}
            />
          ) : nearView ? (
            <DevelopmentDiffView diff={diff} scroll={false} />
          ) : (
            <div className="h-28" />
          )}
        </div>
      </div>
      {showToggle && (
        <div
          className={cn(
            "flex justify-center",
            !expanded &&
              "pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-workspace-panel from-20% to-transparent pt-7"
          )}
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="pointer-events-auto gap-1 text-xs text-muted-foreground"
            aria-controls={patchId}
            aria-expanded={expanded}
            aria-label={`${expanded ? "Collapse" : "Expand"} diff for ${diff.file}`}
            onClick={() => {
              if (expanded) viewportRef.current?.scrollTo(0, 0)
              setExpanded(!expanded)
            }}
          >
            {expanded ? "Show less" : "Show more"}
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3.5", expanded && "rotate-180")}
            />
          </Button>
        </div>
      )}
    </section>
  )
}

function LargeDiffNotice({
  lineCount,
  onOpen,
}: {
  lineCount: number
  onOpen?: () => void
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm text-muted-foreground">
      <span>
        Large diff, {lineCount.toLocaleString()} lines. Not shown here.
      </span>
      {onOpen && (
        <Button type="button" variant="outline" size="sm" onClick={onOpen}>
          Open file
        </Button>
      )}
    </div>
  )
}

// True once the element comes within a screen of the view, and from then on.
function useNearView(
  ref: React.RefObject<HTMLElement | null>,
  initial: boolean
) {
  const [near, setNear] = React.useState(initial)

  React.useEffect(() => {
    const element = ref.current
    if (near || !element) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true)
      },
      { rootMargin: "100% 0px" }
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [near, ref])

  return near
}
