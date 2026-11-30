// The end of a story on a Blame server, done with this computer's own Git,
// SSH and GitHub sign-in (~/Documents/Blame-server/STORY-SUR-SERVEUR.md):
// its work committed on the server, its branch brought here, then merged or
// opened as a pull request here, as a story of this computer is. Before it
// starts, its project was sent there (story-server-sync.ts). No token of
// this computer goes to the server.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import type {
  EngineHostInput,
  EngineHostMethod,
} from "@blame/agent-runtime/engine-protocol";
import {
  sshArguments,
  sshCommand,
  type SshTarget,
} from "../../server/server-dial.ts";
import { quoted } from "../../server/project-copy-guard.ts";
import { hostGitCommand } from "../host-git.ts";

const execFileAsync = promisify(execFile);

/** A server, as these flows use it. */
export type GitServer = {
  host: string;
  target: SshTarget;
  /** Where its copies of the projects are; unknown while it is not connected. */
  projectsDirectory: string | undefined;
  /** A Cloud Sandbox's: its story's folder, and its branch brought by S3. */
  repository?: string;
  fetchBranch?(root: string, branch: string): Promise<void>;
  call(method: EngineHostMethod, input: unknown): Promise<unknown>;
  request<Result>(method: string, input: unknown): Promise<Result>;
};

/** This computer, as these flows use it. */
export type GitHere = {
  projectPath(projectId: string): string | undefined;
  /** A call to this computer's engine host, with what main adds to its git flows. */
  localCall(method: EngineHostMethod, input: unknown): Promise<unknown>;
  /** The windows' API: this computer's own, or the account's. */
  api(): { url: string; token: string } | undefined;
  log(line: string): void;
};

export type ApproveInput = EngineHostInput<"storyApprove">;
export type PullRequestInput = EngineHostInput<"openPullRequest">;

/**
 * Approve & Merge of a story on a server: its remaining work committed
 * there, its branch brought here, merged into the project's branch here as
 * a story of this computer is (its agent resolves conflicts, the project
 * folder's own changes are kept, the push is this computer's), then the
 * story done on the server, which removes its worktree.
 */
export async function approveHere(
  server: GitServer,
  here: GitHere,
  input: ApproveInput,
) {
  const story = await readStory(here, input.storyId);
  if (story.status !== "in-review")
    throw new Error("Only a story in review can be approved and merged.");
  if (!story.worktree || !story.branch)
    throw new Error("This user story has no worktree or branch.");
  const root = here.projectPath(story.projectId);
  if (!root)
    throw new Error("Open the story's project on this computer to merge it.");
  const branch = story.branch;
  await bringBranch(server, root, {
    model: input.model,
    projectId: story.projectId,
    worktree: story.worktree,
    storyBranch: branch,
    targetBranch: story.targetBranch ?? undefined,
    title: story.title,
    summary: story.summary,
  });
  const merge = (await inLocalWorktree(root, branch, (worktree) =>
    here.localCall("approveAndMerge", {
      model: input.model,
      projectId: story.projectId,
      repositoryRoot: root,
      worktree,
      storyBranch: branch,
      targetBranch: story.targetBranch ?? undefined,
      push: input.push,
      ...(story.epicId ? { conflicts: "refuse" } : {}),
      title: story.title,
      summary: story.summary,
    }),
  )) as { baseCommit?: string | null; mergeCommit?: string | null };
  const done = await server.call("storyComplete", {
    storyId: story.id,
    baseCommit: merge.baseCommit ?? null,
    mergeCommit: merge.mergeCommit ?? null,
    mergedAt: new Date().toISOString(),
  });
  return { story: done, merge, repositoryRoot: root };
}

/**
 * Open PR of a story on a server: its work committed there, its branch
 * brought here, then pushed and opened from here, where the project's
 * remote and the GitHub sign-in are.
 */
export async function pullRequestHere(
  server: GitServer,
  here: GitHere,
  input: PullRequestInput,
) {
  const projectId = input.projectId;
  const root = projectId ? here.projectPath(projectId) : undefined;
  if (!projectId || !root || root !== input.repositoryRoot)
    throw new Error(
      "Open the story's project on this computer to open its pull request.",
    );
  await bringBranch(server, root, { ...input, projectId });
  return inLocalWorktree(root, input.storyBranch, (worktree) =>
    here.localCall("openPullRequest", { ...input, worktree }),
  );
}

/** The story's work, committed on the server, then its branch here. */
async function bringBranch(
  server: GitServer,
  root: string,
  story: {
    model: unknown;
    projectId: string;
    worktree: string;
    storyBranch: string;
    targetBranch?: string;
    title: string;
    summary: string;
  },
) {
  if (!validBranch(story.storyBranch))
    throw new Error("The story's branch name is not valid.");
  const copy = server.repository ?? copyOf(server, story.projectId);
  await server.call("commitStoryWork", {
    model: story.model,
    projectId: story.projectId,
    repositoryRoot: copy,
    worktree: story.worktree,
    storyBranch: story.storyBranch,
    targetBranch: story.targetBranch,
    title: story.title,
    summary: story.summary,
  });
  if (server.fetchBranch) return server.fetchBranch(root, story.storyBranch);
  await takeBranch(root, `${server.host}:${copy}`, story.storyBranch, {
    GIT_SSH_COMMAND: sshCommand(server.target),
  });
}

/**
 * A story's branch, taken here as its agent left it, which nothing on this
 * computer has checked out. The person may have added commits to it here,
 * since a pull request: they are never dropped.
 */
async function takeBranch(
  root: string,
  source: string,
  branch: string,
  env?: NodeJS.ProcessEnv,
) {
  const ref = `refs/heads/${branch}`;
  const fetch = (to: string) =>
    localGit(root, ["fetch", "--quiet", "--no-tags", source, to], env);
  // Git brings nothing to it there, nor can it be worked on here.
  const at = await checkedOutAt(root, branch);
  if (at && flows.has(at))
    throw new Error(
      `An Approve & Merge or Open PR of ${branch} is already running on this computer. Wait until it ends.`,
    );
  if (at && basename(at).startsWith(flowFolder))
    throw new Error(
      `${branch} is still checked out by an Approve & Merge or Open PR that was cut short. If none runs on this computer, run this in the project folder, then try again: git worktree remove --force ${quoted(at)}`,
    );
  if (at)
    throw new Error(
      `${branch} is checked out on this computer, in ${at}. Switch that folder to another branch, then try again. If it is gone, run this in the project folder instead: git worktree prune`,
    );
  if (await asBlameLeftIt(root, branch)) await fetch(`+${ref}:${ref}`);
  else
    try {
      await fetch(`${ref}:${ref}`);
    } catch (error) {
      // Only what the agent made: nothing here moves.
      await fetch(ref).catch(() => undefined);
      const [theirs] = (
        await localGit(root, ["ls-remote", source, ref], env).catch(() => "")
      ).split("\t");
      const mine = await tipOf(root, branch);
      if (!theirs || !mine || (await isAncestor(root, mine, theirs)))
        throw error;
      // All of it is here already, under what was added.
      if (await isAncestor(root, theirs, mine)) return;
      const back = await whereItIs(root);
      throw new Error(
        `${branch} has commits on this computer that its agent does not have, and the agent has made others. To keep them all, run this in the project folder (if Git reports a conflict, resolve and commit it, then run what is left), then try again: git switch ${branch} && git merge ${theirs} && git switch ${back}`,
        { cause: error },
      );
    }
  await noteBlameLeftIt(root, branch);
}

// Where Blame last left a story's branch here: at what it brought, then at
// what its own merge made of it. Kept in the branch's settings, which Git
// removes and renames with it.
const leftAt = (branch: string) => `branch.${branch}.blameleft`;

/** Whether nothing was added to a story's branch here since Blame left it. */
async function asBlameLeftIt(root: string, branch: string) {
  const said = (args: string[]) => localGit(root, args).catch(() => "");
  const [tip, left] = await Promise.all([
    tipOf(root, branch),
    said(["config", "--local", "--get", leftAt(branch)]),
  ]);
  if (left || !tip) return tip === left;
  // Brought by a Blame of before, which noted nothing: by its own fetch, if
  // that is what moved the branch last.
  const ref = `refs/heads/${branch}`;
  const last = await said(["reflog", "-1", "--format=%H %gs", ref, "--"]);
  return last.startsWith(`${tip} fetch --quiet --no-tags `);
}

/** Where a branch is checked out on this computer, if it is. */
async function checkedOutAt(root: string, branch: string) {
  const worktrees = await localGit(root, ["worktree", "list", "--porcelain"]);
  for (const each of worktrees.split("\n\n"))
    if (each.split("\n").includes(`branch refs/heads/${branch}`))
      return /^worktree (.+)$/m.exec(each)?.[1];
  return undefined;
}

/** Not noted, what is there counts as added by the person. */
async function noteBlameLeftIt(root: string, branch: string) {
  const tip = await tipOf(root, branch);
  if (tip)
    await localGit(root, ["config", "--local", leftAt(branch), tip]).catch(
      () => undefined,
    );
}

function tipOf(root: string, branch: string) {
  return localGit(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/heads/${branch}`,
  ]).catch(() => "");
}

const flowFolder = "blame-server-story-";
/** The folders that these flows use now. */
const flows = new Set<string>();

/** Runs a git flow of this computer in a worktree of the branch, then removes it. */
async function inLocalWorktree<Result>(
  root: string,
  branch: string,
  run: (worktree: string) => Promise<Result>,
) {
  const worktree = await mkdtemp(join(await realpath(tmpdir()), flowFolder));
  flows.add(worktree);
  try {
    await localGit(root, ["worktree", "add", "--quiet", worktree, branch]);
    // What it adds (a merge of the target) is Blame's own.
    const asLeft = await asBlameLeftIt(root, branch);
    try {
      return await run(worktree);
    } finally {
      if (asLeft) await noteBlameLeftIt(root, branch);
    }
  } finally {
    await localGit(root, ["worktree", "remove", "--force", worktree]).catch(
      () => undefined,
    );
    await rm(worktree, { recursive: true, force: true }).catch(() => undefined);
    flows.delete(worktree);
  }
}

function copyOf(server: GitServer, projectId: string) {
  if (!server.projectsDirectory)
    throw new Error(`${server.host} is not connected.`);
  return `${server.projectsDirectory}/${projectId}`;
}

/** A story as this computer's API keeps it. */
async function readStory(here: GitHere, storyId: string) {
  const session = here.api();
  if (!session) throw new Error("Sign in to Blame to merge the story.");
  const response = await fetch(
    `${session.url}/projects/user-stories/${encodeURIComponent(storyId)}`,
    {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${session.token}`,
      },
    },
  );
  if (!response.ok)
    throw new Error(`The story could not be read (${response.status}).`);
  const body = (await response.json()) as { data?: unknown };
  return (body.data ?? body) as {
    id: string;
    projectId: string;
    status: string;
    title: string;
    summary: string;
    branch?: string | null;
    targetBranch?: string | null;
    worktree?: string | null;
    epicId?: string | null;
  };
}

/**
 * Where a folder is, as `git switch` takes it in a shell: its branch, which
 * may have any name, or its commit.
 */
export async function whereItIs(root: string) {
  const on = await localGit(root, ["branch", "--show-current"]);
  return on
    ? quoted(on)
    : `--detach ${await localGit(root, ["rev-parse", "HEAD"])}`;
}

/** Whether a commit is in another's history; false when one is not here. */
export function isAncestor(root: string, commit: string, of: string) {
  return localGit(root, ["merge-base", "--is-ancestor", commit, of]).then(
    () => true,
    () => false,
  );
}

/** Git on this computer, in a folder of it. */
export function localGit(
  cwd: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
  minutes = 10,
) {
  return execFileAsync(hostGitCommand(), args, {
    cwd,
    timeout: minutes * 60_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, ...env },
  }).then(({ stdout }) => String(stdout).trim());
}

export function validBranch(branch: string) {
  return /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,255}$/.test(branch);
}

/** A terminal on a server, in a folder of it, through the person's SSH. */
export function sshTerminalCommand(
  server: { target: SshTarget; view(): { name: string } },
  path: string,
) {
  const folder = `'${path.replace(/'/g, "'\\''")}'`;
  return {
    name: server.view().name,
    command: server.target.ssh ?? "ssh",
    args: [
      ...sshArguments(server.target),
      "-t",
      server.target.host,
      `cd ${folder} && exec "\${SHELL:-/bin/bash}" -l`,
    ],
  };
}

/**
 * A Cloud Sandbox story's merge: a project on GitHub is pushed and merged
 * from the sandbox, with the GitHub App's token; another one is brought
 * here (its branch by S3) and merged with this computer's Git.
 */
export async function approveCloud(
  server: GitServer & { projectId: string },
  here: GitHere,
  input: ApproveInput,
) {
  const api = here.api();
  if (!api) throw new Error("Sign in to Blame to merge a Cloud Sandbox story.");
  const github = await fetch(
    `${api.url}/projects/${encodeURIComponent(server.projectId)}/github`,
    {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${api.token}`,
      },
    },
  );
  const linked = github.ok
    ? Boolean(((await github.json()) as { repository?: unknown }).repository)
    : false;
  return linked
    ? server.call("storyApprove", input)
    : approveHere(server, here, input);
}

/** A story's branch, from its sandbox's bundle into the project here. */
export async function fetchBundledBranch(
  root: string,
  branch: string,
  bundle: { downloadUrl: string; sha256: string },
) {
  if (!validBranch(branch))
    throw new Error("The story's branch name is not valid.");
  const response = await fetch(bundle.downloadUrl, { redirect: "error" });
  if (!response.ok)
    throw new Error(
      `The story's branch could not be downloaded (${response.status}).`,
    );
  const content = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(content).digest("hex") !== bundle.sha256)
    throw new Error("The story's branch does not match its checksum.");
  const directory = await mkdtemp(
    join(await realpath(tmpdir()), "blame-cloud-branch-"),
  );
  try {
    const path = join(directory, "story.bundle");
    await writeFile(path, content);
    await takeBranch(root, path, branch);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
