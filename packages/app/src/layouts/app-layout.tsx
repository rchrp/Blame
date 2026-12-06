import * as React from "react"

import { ProjectRunnerProvider } from "@/components/backlog/board/project-runner-context"
import { EpicSwitcher } from "@/components/orchestrator/epic-switcher"
import { SiteHeader } from "@/components/layout/site-header"
import { FloatingSidebar } from "@/components/layout/floating-sidebar"
import { WindowShell } from "@/components/layout/window-shell"
import {
  KeyboardShortcutsDialog,
  useAppShortcuts,
} from "@/components/navigation/app-shortcuts"
import { CommandPalette } from "@/components/navigation/command-palette"
import { AppSidebar } from "@/components/sidebar/app-sidebar"
import { useQuickChatStore } from "@/components/chat/data/quick-chat-store"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { useProjects } from "@/context/projects"
import { projectColorValue } from "@/lib/projects"
import { useAppActivity } from "@/layouts/use-app-activity"
import { isBoolean, useUiMemory } from "@/lib/ui-memory"

export function AppLayout({
  children,
  pathname,
  persistent,
  persistentActive = false,
  routeKey,
  title,
}: {
  children: React.ReactNode
  pathname: string
  // A page that stays mounted while other pages show (the backlog, whose
  // agents, queue and streams must keep running). Hidden when inactive.
  persistent?: React.ReactNode
  persistentActive?: boolean
  // Changes only when the page itself changes (not for dialogs over it).
  routeKey: string
  title: string
}) {
  const shortcuts = useAppShortcuts()
  useAppActivity()
  const [sidebarOpen, setSidebarOpen] = useUiMemory(
    "sidebar-open",
    true,
    isBoolean
  )
  const projects = useProjects()
  const quickChats = useQuickChatStore()
  const haloColor = projectColorValue(projects.activeProject?.color)
  const headerTitle =
    pathname === "/chat" ? (quickChats.activeChat?.title ?? title) : title
  const [windowShellOpen, setWindowShellOpen] = React.useState(false)
  const [floatingSidebarOpen, setFloatingSidebarOpen] = React.useState(false)

  return (
    <ProjectRunnerProvider>
      <SidebarProvider
        open={sidebarOpen}
        onOpenChange={setSidebarOpen}
        className="relative isolate overflow-hidden bg-transparent"
        style={
          {
            "--sidebar-width": "calc(var(--spacing) * 72)",
            "--header-height": "calc(var(--spacing) * 16)",
          } as React.CSSProperties
        }
      >
        <div
          aria-hidden="true"
          className="pointer-events-none fixed top-0 left-0 z-0 h-72 w-96 -translate-x-24 -translate-y-28 blur-3xl"
          style={{
            background: `radial-gradient(circle at center, ${haloColor} 0%, transparent 68%)`,
            opacity: 0.42,
          }}
        />
        <AppSidebar
          pathname={pathname}
          variant="inset"
          data-floating={floatingSidebarOpen}
        />
        <SidebarInset
          data-window-shell-inset
          data-window-shell-open={windowShellOpen}
          className="app-page-surface z-[1] min-w-0 overflow-hidden bg-(--surface-fade-color)"
        >
          <SiteHeader title={pathname === "/orchestrator" && projects.activeProject ? <EpicSwitcher /> : headerTitle} />
          {persistent ? (
            // Becoming visible again replays the page-enter animation.
            <div
              hidden={!persistentActive}
              className="page-enter flex min-h-0 min-w-0 flex-1 flex-col"
            >
              {persistent}
            </div>
          ) : null}
          {persistentActive ? null : (
            <div
              key={routeKey}
              className="page-enter flex min-h-0 min-w-0 flex-1 flex-col"
            >
              {children}
            </div>
          )}
        </SidebarInset>
        <WindowShell open={windowShellOpen} onOpenChange={setWindowShellOpen} />
        <FloatingSidebar
          open={floatingSidebarOpen}
          onOpenChange={setFloatingSidebarOpen}
        />
        <KeyboardShortcutsDialog
          open={shortcuts.helpOpen}
          onOpenChange={shortcuts.setHelpOpen}
        />
        <CommandPalette onShowShortcuts={() => shortcuts.setHelpOpen(true)} />
      </SidebarProvider>
    </ProjectRunnerProvider>
  )
}
