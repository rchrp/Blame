// What the workspace services share about each worktree: the work running
// in it (one write at a time, closed once it is removed), its run log,
// whether it is being removed or was, and how a failure reads in that log.

import { WorktreeActivity } from "./worktree-activity.ts";
import { WorktreeLogs } from "./worktree-logs.ts";
import { LocalPreviewError as PreviewRuntimeError } from "./preview-runtime/local/local-preview-files.ts";
import { commandText } from "./workspaces/workspace-git-service";

export const removingWorktrees = new Set<string>();
export const removedWorktrees = new Set<string>();
export const worktreeActivity = new WorktreeActivity();
export const worktreeLogs = new WorktreeLogs(worktreeActivity);
export const {
  append: appendRunLog,
  flush: flushRunLogs,
  section: appendRunLogSection,
  recovery: appendRecoveryLog,
  timing: appendTimingLog,
} = worktreeLogs;

export function commandErrorText(error: unknown) {
  return [
    errorMessageText(error),
    commandText(error, "stdout"),
    commandText(error, "stderr"),
  ].join("\n");
}

function errorMessageText(error: unknown) {
  return error instanceof Error ? error.message : "";
}

export function errorMessage(error: unknown) {
  if (error instanceof PreviewRuntimeError)
    return `[${error.code}] ${error.message}\n`;
  return error instanceof Error
    ? `${error.message}\n`
    : "Project setup failed.\n";
}
