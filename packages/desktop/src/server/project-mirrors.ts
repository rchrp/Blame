// A project's copy on a Blame server, for the stories an app places here:
// a Git repository the app pushes the project's branch to over SSH before a
// story starts (`app.syncProject`), and whose worktrees the stories work in,
// as they would in the project folder on the app's computer. It takes
// pushes to its own branch (`updateInstead`): nobody edits it, only Git.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { hostGitCommand } from "../main/host-git.ts";

const execFileAsync = promisify(execFile);
const projectIdPattern = /^[A-Za-z0-9_-]{1,64}$/;
const branchPattern = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,255}$/;

export type ProjectMirrors = ReturnType<typeof projectMirrors>;

/** What a copy already has: the app then pushes only what it lacks. */
export type MirrorContent = {
  /** The commit of each of its branches. */
  heads: Record<string, string>;
  /** The branch it is on, while its files are exactly that branch's. */
  branch: string | null;
};

export function projectMirrors(dataDirectory: string) {
  const directory = join(dataDirectory, "projects");
  const pathOf = (projectId: string) => {
    if (!projectIdPattern.test(projectId))
      throw new Error("The project id is not valid.");
    return join(directory, projectId);
  };
  const git = (cwd: string, args: string[]) =>
    execFileAsync(hostGitCommand(), args, { cwd, timeout: 60_000 });
  const content = async (path: string): Promise<MirrorContent> => {
    const [refs, branch, changes] = await Promise.all([
      git(path, [
        "for-each-ref",
        "--format=%(objectname) %(refname:lstrip=2)",
        "refs/heads",
      ]),
      git(path, ["branch", "--show-current"]),
      git(path, [
        "--no-optional-locks",
        "status",
        "--porcelain",
        "--untracked-files=no",
      ]),
    ]);
    const heads: Record<string, string> = {};
    for (const line of refs.stdout.split("\n").filter(Boolean)) {
      const at = line.indexOf(" ");
      heads[line.slice(at + 1)] = line.slice(0, at);
    }
    return { heads, branch: changes.stdout ? null : branch.stdout.trim() };
  };
  return {
    directory,
    pathOf,
    /** The project whose copy this path is, when it is one. */
    projectOf(path: string) {
      const rest = relative(directory, path);
      if (!rest || rest.startsWith("..") || rest.includes(sep))
        return undefined;
      return projectIdPattern.test(rest) ? rest : undefined;
    },
    /**
     * The copy, made if needed, with the Git identity the story commits
     * with, and what it already has.
     */
    async prepare(input: {
      projectId: string;
      identity?: { name: string; email: string } | null;
    }) {
      const path = pathOf(input.projectId);
      if (!existsSync(join(path, ".git"))) {
        mkdirSync(path, { recursive: true, mode: 0o700 });
        await git(path, ["init", "-q"]);
      }
      await git(path, ["config", "receive.denyCurrentBranch", "updateInstead"]);
      if (input.identity?.name && input.identity.email) {
        await git(path, ["config", "user.name", input.identity.name]);
        await git(path, ["config", "user.email", input.identity.email]);
      }
      // Not read, everything is pushed, as to a server that does not say.
      const has = await content(path).catch(() => undefined);
      return { path, ...has };
    },
    /** After a push: the copy is on the project folder's branch. */
    async checkout(input: { projectId: string; branch: string }) {
      if (!branchPattern.test(input.branch))
        throw new Error("The branch name is not valid.");
      const path = pathOf(input.projectId);
      await git(path, ["checkout", "-q", "-f", input.branch, "--"]);
      return { path };
    },
  };
}
