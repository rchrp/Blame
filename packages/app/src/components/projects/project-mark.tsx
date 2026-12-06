import type { CSSProperties } from "react"

import { projectColorValue, type Project } from "@/lib/projects"
import { cn } from "@/lib/utils"

/**
 * A project's small icon: its initials on a soft gradient of its colour. The
 * corner radius is a share of the size, so a 20 px mark and a 36 px one keep
 * the same shape, a rounded square that sits with the rows around it rather
 * than looking half way to a circle.
 */
export function ProjectMark({
  className,
  project,
  size = 20,
}: {
  className?: string
  project: Pick<Project, "color" | "initials">
  size?: number
}) {
  const color = projectColorValue(project.color)
  const style: CSSProperties = {
    width: size,
    height: size,
    fontSize: size * (project.initials.length > 1 ? 0.46 : 0.52),
    // Light from the top left: a lit edge, the colour, a deeper corner.
    backgroundImage: `linear-gradient(150deg, color-mix(in oklab, ${color} 70%, white) 0%, ${color} 50%, color-mix(in oklab, ${color} 78%, black) 100%)`,
    boxShadow:
      "inset 0 1px 0 rgb(255 255 255 / 0.32), inset 0 0 0 1px rgb(0 0 0 / 0.1), 0 1px 2px rgb(0 0 0 / 0.18)",
    textShadow: "0 1px 1px rgb(0 0 0 / 0.25)",
  }
  return (
    <span
      aria-hidden="true"
      style={style}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-[30%] font-heading leading-none font-extrabold tracking-tight text-white select-none",
        className
      )}
    >
      {project.initials}
    </span>
  )
}
