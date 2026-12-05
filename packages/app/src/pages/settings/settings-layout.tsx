import * as React from "react"
import { FolderIcon } from "lucide-react"
import { cn } from "@/lib/utils"

export function SettingsPanel({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-col gap-8 py-6">{children}</div>
}

/**
 * A titled block of rows, drawn as one card like most settings screens. A
 * `project` names the open project when its rows apply to it alone.
 */
export function SettingsGroup({
  action,
  children,
  description,
  footer,
  id,
  project,
  title,
}: {
  action?: React.ReactNode
  children: React.ReactNode
  description?: React.ReactNode
  /** A line under the card: a link, a hint, an error. */
  footer?: React.ReactNode
  id?: string
  project?: string
  title: string
}) {
  return (
    <section data-setting-id={id} className="scroll-mt-4">
      <div className="mb-2.5 flex items-end justify-between gap-3 px-1">
        <div className="min-w-0">
          <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            {title}
            {project ? <ProjectScope name={project} /> : null}
          </h3>
          {description ? (
            <p className="mt-1 text-sm text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {action ? <div className="flex shrink-0 gap-2">{action}</div> : null}
      </div>
      <div className="rounded-xl border bg-card/40 px-4">{children}</div>
      {footer ? (
        <p className="px-1 pt-2.5 text-sm text-muted-foreground">{footer}</p>
      ) : null}
    </section>
  )
}

/** Said beside a group whose settings belong to the open project. */
function ProjectScope({ name }: { name: string }) {
  return (
    <span
      className="inline-flex max-w-56 items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs font-normal text-muted-foreground"
      title={`These settings apply to ${name} only.`}
    >
      <FolderIcon className="size-3 shrink-0" />
      <span className="truncate">{name}</span>
    </span>
  )
}

export function SettingsRow({
  children,
  description,
  id,
  title,
}: {
  children?: React.ReactNode
  description?: React.ReactNode
  id?: string
  title: React.ReactNode
}) {
  return (
    <div
      data-setting-id={id}
      className="flex scroll-mt-4 flex-col gap-3 border-b py-3.5 last:border-b-0 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0">
        <div className="text-sm font-medium">{title}</div>
        {description ? (
          <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {children ? (
        <div className="flex min-w-0 shrink-0 items-center gap-2 sm:justify-end">
          {children}
        </div>
      ) : null}
    </div>
  )
}

export function StatusText({
  title,
  tone,
}: {
  title: string
  tone: "muted" | "success" | "warning"
}) {
  return (
    <div className="flex items-center gap-2 text-sm">
      <span
        className={cn(
          "size-2 shrink-0 rounded-full",
          tone === "success"
            ? "bg-emerald-500"
            : tone === "warning"
              ? "bg-amber-500"
              : "bg-muted-foreground"
        )}
      />
      <span className="font-medium">{title}</span>
    </div>
  )
}

export function EmptySettingsState({
  action,
  icon,
  message,
  title,
}: {
  action?: React.ReactNode
  icon?: React.ReactNode
  message: string
  title?: string
}) {
  return (
    <div className="border-b py-8 text-center text-sm last:border-b-0">
      {icon ? (
        <div className="mx-auto mb-3 flex size-6 items-center justify-center text-muted-foreground">
          {icon}
        </div>
      ) : null}
      {title ? <p className="font-medium">{title}</p> : null}
      <p className={cn("text-muted-foreground", title && "mt-1")}>{message}</p>
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  )
}
