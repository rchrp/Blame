// A project's copy on a Blame server, for the stories an app places here:
// a Git repository the app pushes the project's branch to over SSH before a
// story starts (`app.syncProject`), and whose worktrees the stories work in,
// as they would in the project folder on the app's computer. It takes
// pushes to its own branch (`updateInstead`): nobody edits it, only Git. A
// sync that failed is remembered until one succeeds: the copy may be older
// than the project, and no story starts from it.

import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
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
  /** The branches its stories' worktrees are on: what their agents did. */
  taken: string[];
};

export function projectMirrors(dataDirectory: string) {
  const directory = join(dataDirectory, "projects");
  const pathOf = (projectId: string) => {
    if (!projectIdPattern.test(projectId))
      throw new Error("The project id is not valid.");
    return join(directory, projectId);
  };
  // Kept with the copy: this server may restart before the next sync.
  const failureOf = (path: string) => join(path, ".git", "blame-sync-failed");
  const git = (cwd: string, args: string[]) =>
    execFileAsync(hostGitCommand(), args, { cwd, timeout: 60_000 });
  const hasCommit = (path: string) =>
    git(path, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).then(
      () => true,
      () => false,
    );
  // Git refuses each push to the branch the copy is on while its files are
  // changed, or in the way of new ones (a sync cut short), and some never
  // read as unchanged (line endings). Off any branch it takes the push; the
  // checkout that follows replaces its files.
  const leaveBranch = async (path: string) =>
    git(
      path,
      (await hasCommit(path))
        ? ["checkout", "-q", "-f", "--detach"]
        : ["symbolic-ref", "HEAD", "refs/heads/blame-no-commit"],
    );
  const takenBranches = async (path: string) => {
    const { stdout } = await git(path, ["worktree", "list", "--porcelain"]);
    // The copy itself comes first.
    return stdout
      .split("\n\n")
      .slice(1)
      .flatMap((each) => /^branch refs\/heads\/(.+)$/m.exec(each)?.[1] ?? []);
  };
  const content = async (
    path: string,
  ): Promise<Omit<MirrorContent, "taken">> => {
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
      const [has, taken] = await Promise.all([
        // Not read, everything is pushed, as to a server that does not say…
        content(path).catch(() => undefined),
        // …but these, always: without them, nothing is.
        takenBranches(path),
      ]);
      if (has?.branch !== null && !existsSync(failureOf(path)))
        return { path, taken, ...has };
      await leaveBranch(path);
      return {
        path,
        taken,
        ...(has && { heads: has.heads, branch: null }),
      };
    },
    /** How the copy's last sync ended: with why it failed, if it did. */
    syncEnded(projectId: string, failure?: string) {
      const file = failureOf(pathOf(projectId));
      if (failure === undefined) rmSync(file, { force: true });
      // With no copy yet, there is nothing to start from anyway.
      else if (existsSync(dirname(file)))
        writeFileSync(file, failure, { mode: 0o600 });
    },
    /**
     * Whether a story can start from the copy as it is, with no app to
     * sync it: it has a commit. It throws why the last sync failed, until
     * one succeeds: the copy may be older than the project.
     */
    async usable(projectId: string) {
      const path = pathOf(projectId);
      const failure = failureOf(path);
      if (existsSync(failure))
        throw new Error(
          readFileSync(failure, "utf8") ||
            "The project could not be sent to the server.",
        );
      return existsSync(join(path, ".git")) && hasCommit(path);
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
