import {
  CloudIcon,
  ContainerIcon,
  FolderGit2Icon,
  ServerIcon,
} from "lucide-react"

import type { UserStory } from "@/components/backlog/data/backlog-data"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { usePlatform } from "@/context/platform"
import { useStoryServers } from "@/lib/story-servers"
import { cn } from "@/lib/utils"

const modes = {
  "local-container": {
    className: "text-primary dark:text-blue-300",
    icon: ContainerIcon,
    label: "Local Container",
  },
  "vercel-compose": {
    className: "text-sky-600 dark:text-sky-300",
    icon: CloudIcon,
    label: "Cloud Preview",
  },
  direct: {
    className: "text-muted-foreground",
    icon: FolderGit2Icon,
    label: "Direct, in the project folder",
  },
  server: {
    className: "text-violet-600 dark:text-violet-300",
    icon: ServerIcon,
    label: "a Blame server",
  },
} as const

// Where a story runs (or will run), as a small colored icon on its card.
export function StoryRunModeIcon({ story }: { story: UserStory }) {
  const servers = useStoryServers(usePlatform().storyServers)
  const mode = story.runnerId ? "server" : storyRunModeKey(story)
  if (!mode) return null
  const { className, icon: Icon } = modes[mode]
  const server = story.runnerId
    ? servers.find(({ runnerId }) => runnerId === story.runnerId)
    : undefined
  const label = story.runnerId
    ? `${server?.name ?? modes.server.label}, over SSH`
    : modes[mode].label
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          aria-label={`Runs in ${label}`}
          className={cn("inline-flex items-center", className)}
        >
          <Icon className="size-3.5" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  )
}

function storyRunModeKey(story: UserStory) {
  if (story.workspaceMode === "cloud-mirror") return "vercel-compose"
  if (story.workspaceMode) return story.workspaceMode
  return story.runMode ?? undefined
}
