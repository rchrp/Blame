import type {
  EngineModelChoice,
  EnginePlatformClient,
} from "@blame/agent-runtime/engine-protocol"
import { generateAgentTitle } from "@/lib/agent-title-generation"

// An epic's title, written by the orchestrator's model from the goal
// before the epic exists: its branch is named from it. The first line of
// the goal when no title comes back in time (no model, offline, a used-up
// plan).

const titleWaitMs = 15_000

export async function generatedEpicTitle(
  engine: Pick<EnginePlatformClient, "call"> | undefined,
  input: {
    goal: string
    model: EngineModelChoice | undefined
    projectId: string
    workspace: string | undefined
  }
): Promise<string | undefined> {
  if (!engine || !input.model || !input.workspace) return undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      generateAgentTitle(engine, {
        context: "epic",
        model: input.model,
        projectId: input.projectId,
        prompt: input.goal,
        workspace: input.workspace,
      }),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), titleWaitMs)
      }),
    ])
  } catch {
    return undefined
  } finally {
    if (timer) clearTimeout(timer)
  }
}
