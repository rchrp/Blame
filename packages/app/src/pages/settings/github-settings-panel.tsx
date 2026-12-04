import { FolderOpenIcon } from "lucide-react"

import { useCloudAuth } from "@/context/cloud-auth"
import { useProjects } from "@/context/projects"
import { AgentGithubAccessGroup } from "./agent-github-access-group"
import { ProjectGithubGroup } from "./project-github-group"
import { EmptySettingsState, SettingsPanel } from "./settings-layout"

// Both groups belong to the open project: without one there is nothing to set.
export function GithubSettingsPanel() {
  const auth = useCloudAuth()
  const project = useProjects().activeProject
  if (!project)
    return (
      <SettingsPanel>
        <div className="rounded-xl border">
          <EmptySettingsState
            icon={<FolderOpenIcon />}
            title="No project open"
            message="GitHub settings belong to a project. Open one to link its repository and choose what agents may do on GitHub."
          />
        </div>
      </SettingsPanel>
    )
  return (
    <SettingsPanel>
      {auth.status === "authenticated" && auth.mode === "account" ? (
        <ProjectGithubGroup />
      ) : null}
      <AgentGithubAccessGroup />
    </SettingsPanel>
  )
}
