// A project's copy on a Blame server, for the stories an app places here:
// a Git repository the app pushes the project's branches to over SSH before
// a story starts (`app.syncProject`), and whose worktrees the stories work
// in, as they would in the project folder on the app's computer.
//
// The copy itself is on no branch, so a push never meets its files, and a
// start never sees it between two branches. Which branch the project folder
// is on, where a story with none of its own starts, is kept next to it, with
// why a branch may be older here than in the project: no story starts from
// such a branch with no app to send it. What agents did here is never
// replaced (project-copy-guard.ts).

import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { hostGitCommand } from "../main/host-git.ts";
import {
  assertBranchesReadable,
  clearLeftovers,
  movedThere,
  writeUpdateHook,
} from "./project-copy-guard.ts";

const execFileAsync = promisify(execFile);
const projectIdPattern = /^[A-Za-z0-9_-]{1,64}$/;
const branchPattern = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,255}$/;
const commitPattern = /^[0-9a-f]{40,64}$/;
// Where HEAD is until the copy has a commit: a branch nobody pushes.
const noCommit = "refs/heads/blame-no-commit";

export type ProjectMirrors = ReturnType<typeof projectMirrors>;

/** What a copy already has: the app then pushes only what it lacks. */
export type MirrorContent = {
  /** The commit of each of its branches. */
  heads: Record<string, string>;
  /** The branch the project folder was on at its last sync. */
  branch: string | null;
  /**
   * The branches that are its agents': the folder of the worktree that is
   * on one, or "" for one they moved. A push would not be taken, or only
   * forward. A server of before does not say.
   */
  taken: Record<string, string>;
};

/** How a sync ended, as the app tells it. */
export type ProjectSync = {
  /** The branches the copy has as the project folder does, or ahead of it. */
  branches: string[];
  /**
   * Why it may be behind on the others, by branch, and under "" why it does
   * not follow the folder's. An app of before does not say: all was sent.
   */
  left?: Record<string, string>;
  /** Why the story cannot start, for the person: the rest was sent. */
  problem?: string;
};

/** Kept with the copy, as this server may restart before the next sync. */
type CopyState = {
  /** The project folder's branch. */
  follows?: string;
  /**
   * Why stories do not start from a branch with no app to send it; "" is for
   * those with no branch of their own.
   */
  held: Record<string, string>;
};

const unfinished =
  "The last sync of the project with the server did not finish: it is done again once Blame is open with the project.";

export function projectMirrors(dataDirectory: string) {
  const directory = join(dataDirectory, "projects");
  const pathOf = (projectId: string) => {
    if (!projectIdPattern.test(projectId))
      throw new Error("The project id is not valid.");
    return join(directory, projectId);
  };
  const git = (cwd: string, args: string[]) =>
    execFileAsync(hostGitCommand(), args, { cwd, timeout: 60_000 });
  const done = (path: string, args: string[]) =>
    git(path, args).then(
      () => true,
      () => false,
    );
  const read = (path: string, args: string[]) =>
    git(path, args).then(
      ({ stdout }) => stdout.trim(),
      () => "",
    );

  // The steps on a copy, one at a time: Git locks its settings. They are
  // local commands that all end: never an app, whose link may be dead.
  const steps = new Map<string, Promise<unknown>>();
  const inOrder = <T>(projectId: string, step: () => Promise<T>) => {
    const next = (steps.get(projectId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(step);
    steps.set(projectId, next);
    const done = () => {
      if (steps.get(projectId) === next) steps.delete(projectId);
    };
    next.then(done, done);
    return next;
  };

  const stateFile = (path: string) => join(path, ".git", "blame-sync.json");
  const readState = (path: string): CopyState => {
    let kept: Partial<CopyState> = {};
    try {
      kept = JSON.parse(readFileSync(stateFile(path), "utf8"));
    } catch {}
    // A branch may be named as what any object has ("constructor").
    const held = Object.assign(Object.create(null), kept.held);
    return { follows: kept.follows, held };
  };
  // Whole, or not at all. With no copy yet, there is nothing to say of it.
  const change = (path: string, edit: (state: CopyState) => void) => {
    if (!existsSync(join(path, ".git"))) return;
    const state = readState(path);
    edit(state);
    const next = `${stateFile(path)}.next`;
    writeFileSync(next, JSON.stringify(state), { mode: 0o600, flush: true });
    renameSync(next, stateFile(path));
  };
  // What a story's sync is about: its branch, which is also the folder's
  // when it follows it.
  const concerned = (own: string | null, follows: string | undefined) =>
    own === null
      ? ["", ...(follows ? [follows] : [])]
      : [own, ...(own === follows ? [""] : [])];

  const branchOn = (path: string) =>
    read(path, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const headCommit = (path: string) =>
    read(path, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  // A server of before left its copies on the folder's branch.
  const followed = async (path: string) =>
    readState(path).follows ??
    ((await headCommit(path)) ? await branchOn(path) : "");
  const leaveBranch = async (path: string) => {
    const on = await branchOn(path);
    if (!on) return;
    const commit = await headCommit(path);
    if (commit) {
      change(path, (state) => void (state.follows ??= on));
      await git(path, ["update-ref", "--no-deref", "HEAD", commit]);
    } else await git(path, ["symbolic-ref", "HEAD", noCommit]);
  };
  const headsOf = async (path: string) => {
    const { stdout } = await git(path, [
      "for-each-ref",
      "--format=%(objectname) %(refname:lstrip=2)",
      "refs/heads",
    ]);
    const heads: Record<string, string> = {};
    for (const line of stdout.split("\n").filter(Boolean)) {
      const at = line.indexOf(" ");
      heads[line.slice(at + 1)] = line.slice(0, at);
    }
    return heads;
  };
  const takenOf = async (path: string, branches: string[]) => {
    const taken: Record<string, string> = {};
    for (const branch of branches)
      if (movedThere(path, branch)) taken[branch] = "";
    const { stdout } = await git(path, ["worktree", "list", "--porcelain"]);
    // The copy itself comes first.
    for (const each of stdout.split("\n\n").slice(1)) {
      const branch = /^branch refs\/heads\/(.+)$/m.exec(each)?.[1];
      const folder = /^worktree (.+)$/m.exec(each)?.[1];
      if (!branch || !folder) continue;
      // Its folder was deleted, and nothing is left of it but its branch. A
      // story's is locked: it may be made again.
      const gone = /^prunable/m.test(each) && !/^locked/m.test(each);
      const remove = ["worktree", "remove", "--force", folder];
      if (!gone || !(await done(path, remove))) taken[branch] = folder;
    }
    return taken;
  };
  // Its files, which stories take nothing of but env files: they never hold
  // one back. Git makes its index again, whatever a crash left in it.
  const showFiles = (path: string, branch: string) => {
    const show = () =>
      git(path, ["checkout", "-q", "-f", "--detach", `refs/heads/${branch}`]);
    return show()
      .catch((error: { killed?: boolean }) => {
        if (error.killed) throw error;
        rmSync(join(path, ".git", "index"), { force: true });
        return show();
      })
      .catch(() => undefined);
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
     * with, ready for pushes, and what it already has.
     */
    prepare(input: {
      projectId: string;
      identity?: { name: string; email: string } | null;
    }): Promise<{ path: string } & MirrorContent> {
      const path = pathOf(input.projectId);
      return inOrder(input.projectId, async () => {
        if (!existsSync(join(path, ".git"))) {
          mkdirSync(path, { recursive: true, mode: 0o700 });
          await git(path, ["init", "-q"]);
        }
        clearLeftovers(path, `ref: ${noCommit}\n`);
        assertBranchesReadable(path);
        const settings = {
          "receive.denyCurrentBranch": "refuse",
          // From a project that was cloned without all its history.
          "receive.shallowUpdate": "true",
          ...(input.identity?.name && input.identity.email
            ? {
                "user.name": input.identity.name,
                "user.email": input.identity.email,
              }
            : {}),
        };
        for (const [name, value] of Object.entries(settings))
          await git(path, ["config", name, value]);
        writeUpdateHook(path);
        await leaveBranch(path);
        const heads = await headsOf(path);
        const taken = await takenOf(path, Object.keys(heads));
        return { path, heads, taken, branch: readState(path).follows ?? null };
      });
    },
    /** Whether a branch here has a commit of the project folder's. */
    async has(input: { projectId: string; branch: string; commit: string }) {
      if (
        !branchPattern.test(input.branch) ||
        !commitPattern.test(input.commit)
      )
        throw new Error("The branch or the commit is not valid.");
      return done(pathOf(input.projectId), [
        "merge-base",
        "--is-ancestor",
        input.commit,
        `refs/heads/${input.branch}`,
      ]);
    },
    /** After a push: the project folder is on this branch. */
    async checkout(input: { projectId: string; branch: string }) {
      if (!branchPattern.test(input.branch))
        throw new Error("The branch name is not valid.");
      const path = pathOf(input.projectId);
      return inOrder(input.projectId, async () => {
        await git(path, [
          "rev-parse",
          "--verify",
          "--quiet",
          `refs/heads/${input.branch}^{commit}`,
        ]);
        change(path, (state) => void (state.follows = input.branch));
        await showFiles(path, input.branch);
        return { path };
      });
    },
    /**
     * A story's sync begins, which a restart may cut anywhere: until it is
     * known to have ended, its branch may be older here. Gives what forgets
     * that it began.
     */
    begin(projectId: string, own: string | null) {
      const path = pathOf(projectId);
      const { follows, held } = readState(path);
      const before = concerned(own, follows).map(
        (key) => [key, held[key]] as const,
      );
      change(path, (state) => {
        for (const [key] of before) state.held[key] ??= unfinished;
      });
      return () =>
        change(path, (state) => {
          for (const [key, why] of before)
            if (why === undefined) delete state.held[key];
            else state.held[key] = why;
        });
    },
    /** A story's sync failed: its branch may be older here. */
    failed(projectId: string, own: string | null, why: string) {
      change(pathOf(projectId), (state) => {
        for (const key of concerned(own, state.follows)) state.held[key] = why;
      });
    },
    /** A story's sync ended: only what it sent is known to be up to date. */
    synced(projectId: string, own: string | null, sync: ProjectSync) {
      change(pathOf(projectId), (state) => {
        const { branches, left, problem } = sync;
        // An app of before sent all it knows of, or failed.
        if (!left) return void (state.held = {});
        for (const key of [...branches, "", own ?? ""]) delete state.held[key];
        Object.assign(state.held, left);
        if (problem) state.held[own ?? ""] = problem;
      });
    },
    /** Why a story cannot start from its branch with no app to send it. */
    held(projectId: string, own: string | null): string | undefined {
      return readState(pathOf(projectId)).held[own ?? ""];
    },
    /**
     * The branch a story starts from: its own, else the project folder's.
     * Null when nothing was ever sent.
     */
    startBranch(projectId: string, own: string | null) {
      const path = pathOf(projectId);
      return inOrder(projectId, async () => {
        if (!existsSync(join(path, ".git"))) return null;
        const heads = await headsOf(path);
        if (!Object.keys(heads).length) return null;
        const branch = own ?? (await followed(path));
        if (!branch)
          throw new Error(
            "The server does not know which branch the project folder is on. Choose the branch this story starts from.",
          );
        // A start makes an empty first commit in a project that has none.
        if (Object.hasOwn(heads, branch) && !(await headCommit(path)))
          await git(path, ["update-ref", "--no-deref", "HEAD", heads[branch]!]);
        return branch;
      });
    },
  };
}
