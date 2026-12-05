import * as React from "react"

import { NavMain } from "@/components/sidebar/nav-main"
import { NavSecondary } from "@/components/sidebar/nav-secondary"
import { NavLocalWorkspace, NavUser } from "@/components/sidebar/nav-user"
import { ProjectSelector } from "@/components/sidebar/project-selector"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuItem,
} from "@/components/ui/sidebar"
import { useCloudAuth } from "@/context/cloud-auth"
import { useCodePracticeAnalysis } from "@/components/practices/data/use-code-practice-analysis"
import { useSecurityAudits } from "@/components/security/data/use-security-audits"
import { useProjectInitialization } from "@/components/project-initialization/use-project-initialization"
import { InitializationStatusBadge } from "@/components/project-initialization/initialization-status-badge"
import {
  BoxIcon,
  CircleHelpIcon,
  ClipboardCheckIcon,
  CloudUploadIcon,
  GitBranchIcon,
  LoaderCircleIcon,
  MessageCircleIcon,
  SearchIcon,
  Settings2Icon,
  ShieldCheckIcon,
  Table2Icon,
  WorkflowIcon,
} from "lucide-react"

const data = {
  navMain: [
    {
      title: "Orchestrator",
      url: "/orchestrator",
      icon: <WorkflowIcon />,
    },
    {
      title: "Backlog",
      url: "/backlog",
      icon: <Table2Icon />,
    },
    {
      title: "Chat",
      url: "/chat",
      icon: <MessageCircleIcon />,
    },
    {
      title: "Git",
      url: "/git",
      icon: <GitBranchIcon />,
    },
  ],
  navSecondary: [
    {
      title: "Settings",
      url: "/settings",
      icon: <Settings2Icon />,
    },
    {
      title: "Get Help",
      url: "/help",
      icon: <CircleHelpIcon />,
    },
    {
      title: "Search",
      url: "/search",
      icon: <SearchIcon />,
    },
  ],
  project: [
    {
      title: "Preview Environment",
      url: "/initialization",
      icon: <BoxIcon />,
    },
    {
      title: "Code Practices",
      url: "/practices",
      icon: <ClipboardCheckIcon />,
    },
    {
      title: "Security Audit",
      url: "/security",
      icon: <ShieldCheckIcon />,
    },
    {
      title: "Deploy",
      url: "/deploy",
      icon: <CloudUploadIcon />,
    },
  ],
}

export function AppSidebar({
  pathname,
  ...props
}: React.ComponentProps<typeof Sidebar> & { pathname: string }) {
  const auth = useCloudAuth()
  const codePracticeAnalysis = useCodePracticeAnalysis()
  const securityAudits = useSecurityAudits()
  const initialization = useProjectInitialization()
  const projectItems = data.project.map((item) =>
    item.url === "/practices"
      ? { ...item, status: codePracticeAnalysisStatus(codePracticeAnalysis) }
      : item.url === "/initialization"
        ? {
            ...item,
            status: initialization ? (
              <InitializationStatusBadge
                availability={initialization.availability}
                initialization={initialization.initialization}
              />
            ) : undefined,
          }
        : item.url === "/security" && securityAudits.running
          ? {
              ...item,
              status: (
                <LoaderCircleIcon
                  aria-label="Security audit in progress"
                  className="size-3.5 animate-spin text-muted-foreground"
                />
              ),
            }
          : item
  )

  return (
    <Sidebar collapsible="offcanvas" {...props}>
      <SidebarHeader data-window-drag data-window-buttons-row>
        <SidebarMenu>
          <SidebarMenuItem>
            <ProjectSelector />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <NavMain items={data.navMain} pathname={pathname} />
        <NavMain items={projectItems} label="Project" pathname={pathname} />
        <NavSecondary
          items={data.navSecondary}
          pathname={pathname}
          className="mt-auto"
        />
      </SidebarContent>
      <SidebarFooter>
        {auth.mode === "local" ? (
          <NavLocalWorkspace />
        ) : auth.user ? (
          <NavUser user={auth.user} onLogout={auth.logout} />
        ) : null}
      </SidebarFooter>
    </Sidebar>
  )
}

function codePracticeAnalysisStatus(
  analysis: ReturnType<typeof useCodePracticeAnalysis>
) {
  if (
    !analysis ||
    analysis.status === "pending" ||
    analysis.status === "running"
  ) {
    return (
      <LoaderCircleIcon
        aria-label="Code practices analysis in progress"
        className="size-3.5 animate-spin text-muted-foreground"
      />
    )
  }
  if (analysis.status !== "done" || analysis.viewedAt) return undefined
  return (
    <span
      aria-label="New code practices analysis"
      className="size-2 rounded-full bg-blue-500"
    />
  )
}
