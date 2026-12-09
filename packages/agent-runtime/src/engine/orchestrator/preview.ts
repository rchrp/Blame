// The epic's preview (docs/orchestrator.md, "The epic's preview"): its
// branch, with every story approved so far, running in a worktree of the
// runtime VM as a story's preview does. The window asks for it; each merge
// moves it; the epic's review removes it with the orchestrator's reading
// checkout.

import type { DesktopServices } from "../desktop-services.js";
import { epicReadingPath, type GitRun } from "./branch.js";
import type { OrchestratorState } from "./state.js";

export type EpicPreviewDesktop = Pick<
  DesktopServices,
  "syncEpicPreview" | "removeEpicPreview"
>;

/**
 * The epic's preview at its branch's commit: made when `create` asks,
 * else moved when it is there (undefined when there is none).
 */
export async function syncPreview(
  desktop: EpicPreviewDesktop | undefined,
  state: OrchestratorState,
  epicId: string,
  create: boolean,
) {
  const entry = await state.get(epicId);
  const root = entry?.settings?.workspace.root;
  if (!entry?.branch || !root) {
    if (!create) return undefined;
    throw new Error(
      "This epic's conversation runs on another computer: open its preview there.",
    );
  }
  if (!create && !entry.preview) return undefined;
  if (!desktop?.syncEpicPreview) {
    if (!create) return undefined;
    throw new Error("This computer cannot run an epic's preview.");
  }
  const result = await desktop.syncEpicPreview({
    repositoryRoot: root,
    branch: entry.branch,
    create,
  });
  if (!result) return undefined;
  if (entry.preview !== result.worktree)
    await state.change(epicId, (item) => {
      item.preview = result.worktree;
    });
  return result;
}

/**
 * Once the epic is merged or its pull request opened, what was made for it
 * on this computer goes: its preview and the orchestrator's reading
 * checkout. Each is tried on its own; nothing here fails the review.
 */
export async function dropEpicCheckouts(
  desktop: EpicPreviewDesktop | undefined,
  git: GitRun | undefined,
  state: OrchestratorState,
  epicId: string,
) {
  const entry = await state.get(epicId);
  const root = entry?.settings?.workspace.root;
  if (!entry?.branch || !root) return;
  const branch = entry.branch;
  if (entry.preview && desktop?.removeEpicPreview) {
    const removed = await desktop
      .removeEpicPreview({ repositoryRoot: root, branch })
      .catch(() => false);
    if (removed)
      await state.change(epicId, (item) => {
        delete item.preview;
      });
  }
  if (git)
    await git(root, [
      ...["worktree", "remove", "--force"],
      epicReadingPath(root, branch),
    ]).catch(() => undefined);
}

/** The three, bound to the orchestrator's host and state, read when used. */
export function epicPreviews(
  host: () => { desktop?: EpicPreviewDesktop; git?: GitRun },
  state: () => OrchestratorState,
) {
  return {
    /** Made or moved to its branch, for the window (`epicPreview`). */
    open: async (epicId: string) =>
      (await syncPreview(host().desktop, state(), epicId, true))!,
    /** After a merge: the preview, when there is one, follows the branch. */
    move: (epicId: string) =>
      syncPreview(host().desktop, state(), epicId, false),
    /** Once the epic is merged: its preview and reading checkout go. */
    drop: (epicId: string) =>
      dropEpicCheckouts(host().desktop, host().git, state(), epicId),
    /** A discarded epic: both go, then what is kept of it. */
    discard: async (epicId: string) => {
      await dropEpicCheckouts(host().desktop, host().git, state(), epicId);
      await state().forget(epicId);
    },
  };
}
