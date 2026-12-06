import type { CloudProject } from "@/context/cloud-auth"
import type { Project } from "@/lib/projects"

type RecentProjects = { active?: string; recent: Project[] }

/**
 * The recent projects under the ids the workspace gives them. Signing in
 * moves a project into the account's project for the same repository, so the
 * id the window knew may no longer exist: the project then takes the
 * account's id. A project the workspace lacks stays in the recent list, as
 * recents belong to this computer, not to an account: opening it asks the
 * account for a project again. It cannot stay the open project, whose id the
 * account does not know. Projects that keep their id stay the same objects.
 */
export function projectsInWorkspace(
  state: RecentProjects,
  workspace: CloudProject[]
): RecentProjects {
  let active = state.active
  const recent: Project[] = []
  for (const project of state.recent) {
    const match = workspaceProject(project, workspace)
    if (!match) {
      if (project.id === state.active) active = undefined
      recent.push(project)
      continue
    }
    const placed =
      match.id === project.id
        ? project
        : {
            ...project,
            id: match.id,
            repositoryFingerprint:
              match.repositoryFingerprint ?? project.repositoryFingerprint,
          }
    if (project.id === state.active) active = placed.id
    recent.push(placed)
  }
  return { active, recent }
}

function workspaceProject(project: Project, workspace: CloudProject[]) {
  const fingerprint = project.repositoryFingerprint
  return (
    workspace.find((candidate) => candidate.id === project.id) ??
    (fingerprint
      ? workspace.find(
          (candidate) => candidate.repositoryFingerprint === fingerprint
        )
      : undefined) ??
    // A project known only by name: never one of another repository.
    workspace.find(
      (candidate) =>
        candidate.name === project.name &&
        !(fingerprint && candidate.repositoryFingerprint)
    )
  )
}

/**
 * The project to switch the window to after asking the workspace for the
 * open one again: the answer when its id changed, none when it is the same.
 */
export function reresolvedProject(open: Project, resolved: Project) {
  return resolved.id === open.id ? undefined : resolved
}
