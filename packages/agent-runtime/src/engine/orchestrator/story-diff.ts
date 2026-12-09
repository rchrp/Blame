// A story's changes as the orchestrator reads them (`story_diff`): the
// unified diff against its base, the files a run leaves behind left out.

import type { GitRun } from "./branch.js";
import { storyDisplayId, type HostStory } from "../stories/story.js";

/** What the diff of one call may hold before it is cut. */
const maxDiffChars = 40_000;

/**
 * One story's changes against its base: in its worktree while it has one
 * (new files whole), else what its merge brought, read in `root`.
 */
export async function diffOfStory(
  git: GitRun,
  story: HostStory,
  pathInput: string | undefined,
  root: string | undefined,
) {
  const base = story.baseCommit;
  if (!base)
    throw refusal(
      `${storyDisplayId(story)} has no base commit yet: it has changed nothing.`,
      "Read its report instead.",
    );
  const path = pathInput?.trim().replace(/^\.?\/+/, "");
  if (path && (path.split("/").includes("..") || path.startsWith("/")))
    throw refusal("The path leaves the project.", "Pass a path inside it.");
  const only = path ? ["--", path] : [];
  let text: string;
  if (story.worktree) {
    const cwd = story.worktree;
    text = await git(cwd, [
      "diff",
      "--no-color",
      "--no-ext-diff",
      base,
      ...only,
    ]);
    // New files Git does not track yet, shown whole (git grep reads them
    // without touching the agent's index).
    const untracked = (
      await git(cwd, ["ls-files", "--others", "--exclude-standard", ...only])
    )
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !ignoredInDiff(line));
    for (const file of untracked) {
      if (text.length >= maxDiffChars) break;
      let body: string;
      try {
        body = await git(cwd, [
          "grep",
          "--untracked",
          "-I",
          "-h",
          "-e",
          "",
          "--",
          file,
        ]);
      } catch {
        body = "(empty or binary)\n";
      }
      text += `\n--- new file: ${file}\n${body}`;
    }
  } else if (story.mergeCommit && root) {
    text = await git(root, [
      "diff",
      "--no-color",
      "--no-ext-diff",
      base,
      story.mergeCommit,
      ...only,
    ]);
  } else
    throw refusal(
      `${storyDisplayId(story)} has neither a worktree nor a merge here.`,
      "Read its report instead.",
    );
  if (!text.trim())
    return `${storyDisplayId(story)} changed nothing${path ? ` in ${path}` : ""}.`;
  return text.length > maxDiffChars
    ? `${text.slice(0, maxDiffChars)}\n\n[Cut at ${maxDiffChars} characters of ${text.length}: pass a path to read the rest.]`
    : text;
}

/** Files a run leaves in a worktree that are no part of the work. */
export function ignoredInDiff(path: string) {
  return /^(?:\.blame|\.blame-preview|\.pnpm-store|node_modules)(?:\/|$)/.test(
    path,
  );
}

function refusal(what: string, then: string) {
  return new Error(`${what} ${then}`);
}
