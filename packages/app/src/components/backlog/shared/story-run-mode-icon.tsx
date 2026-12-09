import {
  CloudIcon,
  ContainerIcon,
  FolderGit2Icon,
  LaptopIcon,
  ServerIcon,
} from "lucide-react"

import type { UserStory } from "@/components/backlog/data/backlog-data"
import { useStoryPlace } from "@/components/backlog/lifecycle/use-story-progress"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

const places = {
  local: {
    className: "text-primary dark:text-blue-300",
    icon: ContainerIcon,
    label: "Local Container",
  },
  cloud: {
    className: "text-sky-600 dark:text-sky-300",
    icon: CloudIcon,
    label: "Cloud Sandbox",
  },
  direct: {
    className: "text-muted-foreground",
    icon: FolderGit2Icon,
    label: "Direct, in the project folder",
  },
  host: {
    className: "text-amber-600 dark:text-amber-300",
    icon: LaptopIcon,
    label: "this computer, outside Blame Runtime",
  },
  server: {
    className: "text-violet-600 dark:text-violet-300",
    icon: ServerIcon,
    label: "a Blame server",
  },
} as const

// Where a story runs (or will run), as a small colored icon on its card.
export function StoryRunModeIcon({ story }: { story: UserStory }) {
  const { place, server } = useStoryPlace(story)
  // Made before each story had a choice of its own, and never run.
  if (!story.runnerId && !story.workspaceMode && !story.runMode) return null
  const { className, icon: Icon } = places[place]
  const away = place === "server" && (!server || server.state === "unreachable")
  const label =
    place !== "server"
      ? places[place].label
      : away
        ? `${server?.name ?? places.server.label}, not connected`
        : `${server?.name ?? places.server.label}, over SSH`
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          aria-label={`Runs in ${label}`}
          className={cn(
            "inline-flex items-center",
            away ? "text-amber-600 dark:text-amber-400" : className
          )}
        >
          <Icon className="size-3.5" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  )
}
