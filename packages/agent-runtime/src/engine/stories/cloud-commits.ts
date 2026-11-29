// A Cloud Sandbox story's sandbox owns its Git (AGENT-CLOUD.md): each turn
// of its agent ends in a commit on the story's branch, so the work is never
// only in the files of a sandbox that may sleep, and its diff is what the
// agent tested. The end of the story pushes those commits.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { addStoryChanges } from "../../story-worktree-git.js";
import type { StoryTurnEnded } from "../story-protocol.js";

const execFileAsync = promisify(execFile);

/** Whether this host is a Cloud Sandbox story's own (`cloud:<story id>`). */
export function inCloudSandbox(runner: string | null | undefined) {
  return Boolean(runner?.startsWith("cloud:"));
}

/**
 * Commits what the turn changed in the story's worktree, if anything,
 * with what the agent reported as the message. Never throws: a commit
 * that fails is told and tried again at the next turn's end.
 */
export async function commitTurn(
  worktree: string,
  event: Pick<StoryTurnEnded, "lastReply" | "turn"> & {
    story?: unknown;
  },
  log: (line: string) => void = () => undefined,
) {
  try {
    const changed = await git(worktree, ["status", "--porcelain"]);
    if (!changed.trim()) return { committed: false };
    await addStoryChanges(worktree);
    const staged = await git(worktree, ["diff", "--cached", "--name-only"]);
    if (!staged.trim()) return { committed: false };
    await git(worktree, ["commit", "--quiet", "-m", turnMessage(event)]);
    return { committed: true };
  } catch (error) {
    log(
      `the turn's work was not committed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { committed: false };
  }
}

export function turnMessage(
  event: Pick<StoryTurnEnded, "lastReply"> & { story?: unknown },
) {
  const title = String(
    (event.story as { title?: unknown } | undefined)?.title ?? "",
  ).trim();
  const reply = (event.lastReply ?? "")
    .split("\n")
    .map((line) => line.replace(/^[#>*\-\s]+/, "").trim())
    .find(Boolean);
  const subject = (reply || (title ? `Work on ${title}` : "Agent turn"))
    .replace(/\s+/g, " ")
    .slice(0, 72);
  return title && reply ? `${subject}\n\nStory: ${title}` : subject;
}

async function git(cwd: string, args: string[]) {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}
