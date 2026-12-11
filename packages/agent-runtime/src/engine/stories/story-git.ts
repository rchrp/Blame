// What an epic's orchestrator on another computer reads of a story this
// computer runs (`storyGit`): its work as Git shows it in the story's
// worktree, with the commands the orchestrator's diff and report use. Only
// commands that read, and none of their options that write a file or run
// another program.

import type { StoryService } from "./service.js";
import { runsOn } from "./story.js";

const readingCommands = new Set(["diff", "ls-files", "grep"]);

/** An option that writes a file or starts a program, whatever the command. */
function runsSomething(arg: string) {
  return (
    arg === "-O" ||
    /^--(?:output|ext-diff|textconv|open-files-in-pager|no-index)/u.test(arg)
  );
}

export async function readStoryGit(
  service: StoryService,
  storyId: string,
  args: readonly string[],
) {
  const [command] = args;
  if (!command || !readingCommands.has(command) || args.some(runsSomething))
    throw new Error(
      `git ${args.join(" ")} is not one of the commands that read a story's work.`,
    );
  const story = await service.read(storyId);
  const context = service.context();
  if (!story.worktree || !runsOn(story, context.runner))
    throw new Error("This computer does not have this story's worktree.");
  const git = context.desktop.git;
  if (!git) throw new Error("Git is not available on this computer.");
  return git({ cwd: story.worktree, args: [...args] });
}
