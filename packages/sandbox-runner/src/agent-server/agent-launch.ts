import type {
  AgentLaunchSandboxResult,
  AgentProjectSandboxSource,
  AgentProjectSandboxState,
} from "@blame/preview-runtime";
import { runnerError } from "../protocol/runner-errors.js";
import type { AgentProjectImport } from "./agent-project.js";
import type { AgentServerStartResult } from "./agent-server-supervisor.js";

// A story's agent launched in one request, where an import, then a start
// took two, each with calls to the provider of its own.

export type AgentLaunchSteps = {
  projectState(): Promise<AgentProjectSandboxState | null>;
  importProject(
    project: AgentProjectImport,
  ): Promise<AgentProjectSandboxState & { imported: boolean }>;
  startServer(): Promise<AgentServerStartResult>;
};

export async function launchAgent(
  request: { storyId: string; project?: AgentProjectSandboxSource },
  steps: AgentLaunchSteps,
): Promise<AgentLaunchSandboxResult> {
  const there = await steps.projectState();
  if (there && there.storyId !== request.storyId)
    throw runnerError(
      "AGENT_PROJECT_OTHER_STORY",
      "This sandbox already holds another story's work.",
    );
  if (!there && !request.project) return { launched: false, project: null };
  const asked = request.project?.targetBranch;
  if (there && asked && there.targetBranch !== asked)
    return { launched: false, project: there };
  const project = there
    ? { ...there, imported: false }
    : await steps.importProject({
        ...request.project!,
        storyId: request.storyId,
      });
  return { ...(await steps.startServer()), launched: true, project };
}
