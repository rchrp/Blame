// Which worktrees an agent is writing in, as the process that runs the
// workspace server knows (the app's main process, or a Blame server): a git
// flow at work there, or an engine turn running in it. A preview is not
// suspended or rebuilt under one, the runtime VM keeps running while either
// works in it, and a merge never moves a target branch under a running agent.

import { randomUUID } from "node:crypto";
import { useAgentWorkspaceCheck } from "./preview-runtime/local/local-preview-idle.ts";
import { useServingAgentCheck } from "./preview-runtime/local/local-preview-serving.ts";
import { keepRuntimeRunningWhile } from "./runtime-power.ts";
import { WorkspaceWriterRegistry } from "./workspaces/workspace-writer-registry.ts";
import { runtimeManagedPath } from "./workspace-runtime.ts";

const agentWorkspaceWriters = new WorkspaceWriterRegistry();
let engineActiveWorkspaces: () => string[] = () => [];

/**
 * Where the engine's running turns write, from the engine host's activity,
 * and what the previews and the runtime VM check from then on.
 */
export function watchAgentWorkspaces(activeWorkspaces: () => string[]) {
  engineActiveWorkspaces = activeWorkspaces;
  // A preview stays up while an agent works in its worktree.
  useAgentWorkspaceCheck(agentOwnsWorkspace);
  useServingAgentCheck(agentOwnsWorkspace);
  // A git flow or an engine turn at work in the Blame Runtime keeps it
  // running: its commands reach the VM without a runtime agent request, so
  // nothing else counts them as use.
  keepRuntimeRunningWhile(() => agentWorksInRuntime());
}

/** Whether a git flow or a running engine turn writes in the runtime VM. */
export function agentWorksInRuntime(
  inRuntime: (workspace: string) => boolean = runtimeManagedPath,
) {
  return [
    ...agentWorkspaceWriters.activeWorkspaces(),
    ...engineActiveWorkspaces(),
  ].some((workspace) => inRuntime(workspace));
}

export function agentOwnsWorkspace(worktree: string) {
  return (
    agentWorkspaceWriters.hasActiveWriter(worktree) ||
    engineActiveWorkspaces().includes(worktree)
  );
}

// The git flows run in the engine host; the workspace server's process adds
// what only it knows. The worktree's preview is synced first, the worktree
// counts as written while the flow runs, the target branch never moves
// under a running agent, and a worktree in the runtime VM is said to be one.
export const engineGitFlows: ReadonlySet<string> = new Set([
  "approveAndMerge",
  "openPullRequest",
  "commitStoryWork",
  "generateCommitMessage",
  "resolveMergeConflicts",
]);
const engineDeliveries = new Set([
  "approveAndMerge",
  "openPullRequest",
  "commitStoryWork",
  "resolveMergeConflicts",
]);

export async function engineGitFlowCall(
  method: string,
  input: unknown,
  call: (input: unknown) => Promise<unknown>,
  beforeDelivery?: (worktree: string) => Promise<void>,
) {
  if (!engineGitFlows.has(method)) return call(input);
  const flow = (input ?? {}) as Record<string, unknown>;
  const worktree = flow.worktree;
  if (typeof worktree !== "string" || !worktree)
    throw new Error("The git flow's worktree is invalid");
  const resolved = {
    ...flow,
    inVm: runtimeManagedPath(worktree),
    ...(method === "approveAndMerge"
      ? {
          activeWorktrees: [
            ...agentWorkspaceWriters.activeWorkspaces(),
            ...engineActiveWorkspaces(),
          ],
        }
      : {}),
  };
  if (!engineDeliveries.has(method)) return call(resolved);
  if (beforeDelivery) await beforeDelivery(worktree);
  return runWorkspaceTask(worktree, () => call(resolved));
}

/**
 * A git flow the engine host runs itself (a story's Approve & Merge): what
 * this process adds to it, as `engineGitFlowCall` does for a window's call.
 * The worktree counts as written until `endEngineGitFlow`.
 */
export async function beginEngineGitFlow(
  worktree: string,
  beforeDelivery: (worktree: string) => Promise<void>,
) {
  const flow = {
    inVm: runtimeManagedPath(worktree),
    activeWorktrees: [
      ...agentWorkspaceWriters.activeWorkspaces(),
      ...engineActiveWorkspaces(),
    ],
  };
  await beforeDelivery(worktree);
  const operation = `operation:${randomUUID()}`;
  agentWorkspaceWriters.begin(operation, worktree);
  return { ...flow, operation };
}

export function endEngineGitFlow(operation: string) {
  agentWorkspaceWriters.forget(operation);
}

async function runWorkspaceTask<T>(workspace: string, task: () => Promise<T>) {
  const operationId = `operation:${randomUUID()}`;
  agentWorkspaceWriters.begin(operationId, workspace);
  try {
    return await task();
  } finally {
    agentWorkspaceWriters.forget(operationId);
  }
}
