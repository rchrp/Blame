// What a story on a Blame server needs of Git, done with this computer's
// own Git, SSH and GitHub sign-in (~/Documents/Blame-server/
// STORY-SUR-SERVEUR.md). Before it starts: the project's branch pushed to
// the server's copy of the project, with the identity this computer commits
// with and the project's preview variables. At its end: its work committed
// on the server, its branch brought here, then merged or opened as a pull
// request here, as a story of this computer is. No token of this computer
// goes to the server.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import type { MirrorContent } from "../../server/project-mirrors.ts";
import { ServerCallError } from "../../server/server-protocol.ts";
import { readGitIdentity } from "../git-identity.ts";
import { hostGitCommand } from "../host-git.ts";
import { previewVariablesStore } from "../preview-environment/variables-store.ts";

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

// The last sync of each copy. One at a time: Git locks the copy while it
// changes, and a push that finds it locked fails.
const syncs = new Map<string, Promise<unknown>>();

type PushInput = {
  projectId: string;
  /** The branch the starting story starts from, when it has its own. */
  targetBranch?: string | null;
  /** Those the other stories placed there start from, as far as is known. */
  targetBranches: Iterable<string>;
};

/**
 * Before a story starts on a server: the project folder's branch, and the
 * branches stories placed there start from, pushed to its copy there with
 * the identity this computer commits with, unless the copy has them, then
 * its preview variables, which the server seals with its own key. A branch
 * one of its stories works on is left as it is there. It fails with why,
 * for the person: the story waits for a sync that works.
 */
export function pushProject(
  server: GitServer,
  here: GitHere,
  input: PushInput,
): Promise<{ branches: string[] }> {
  const copy = `${server.host}\0${input.projectId}`;
  const sync = (syncs.get(copy) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => {
      const path = here.projectPath(input.projectId);
      // Nothing to send from here: left to another app that has it, as
      // what this one does not serve, else the server's copy as it is.
      if (!path || !existsSync(path))
        throw new ServerCallError({
          message: "The project is not open on this computer.",
          code: "unknown_method",
        });
      return syncProject(server, here, input, path).catch((error: unknown) => {
        throw new Error(
          `The project could not be sent to ${server.host}: ${failureText(error)}`,
          { cause: error },
        );
      });
    });
  syncs.set(copy, sync);
  const done = () => {
    if (syncs.get(copy) === sync) syncs.delete(copy);
  };
  sync.then(done, done);
  return sync;
}

/** What Git said (its message alone repeats the command), else the error. */
function failureText(error: unknown) {
  const said = (error as { stderr?: unknown } | null)?.stderr;
  return (
    (typeof said === "string" && said.trim()) ||
    (error instanceof Error ? error.message : String(error))
  );
}

async function syncProject(
  server: GitServer,
  here: GitHere,
  input: PushInput,
  path: string,
) {
  const own = input.targetBranch || undefined;
  const targetBranches = [...(own ? [own] : []), ...input.targetBranches];
  const [before, identity] = await Promise.all([
    currentBranch(path),
    readGitIdentity({ root: path }),
  ]);
  const copy = await server.request<{ path: string } & Partial<MirrorContent>>(
    "server.projectMirror",
    {
      projectId: input.projectId,
      identity: identity.configured
        ? { name: identity.name, email: identity.email }
        : null,
    },
  );
  // Read once the server has answered: what a push would send by now, such
  // as a commit made in the meantime.
  const [current, read] = await Promise.all([
    currentBranch(path),
    localCommits(path, [before, ...targetBranches]),
  ]);
  const commits =
    current === before
      ? read
      : await localCommits(path, [current, ...targetBranches]);
  // What a story there works on is its agent's: a push would take its
  // commits and files away. A server of before does not say.
  const taken = new Set(copy.taken);
  const branches = [...commits.keys()].filter((branch) => !taken.has(branch));
  // The copy is on the folder's branch, which a story with none of its own
  // follows. When it cannot be, it stays where it is or, on no branch with
  // a commit, goes to the story's own.
  const sendable = (branch: string | undefined) =>
    branch && branches.includes(branch) ? branch : undefined;
  const settled = Boolean(copy.branch && copy.heads?.[copy.branch]);
  const onto = sendable(current) ?? (settled ? undefined : sendable(own));
  // A story often starts from what the copy has already: nothing to push,
  // and its folder is on this branch. A server of before does not say.
  const upToDate =
    (onto === undefined || copy.branch === onto) &&
    branches.every((branch) => copy.heads?.[branch] === commits.get(branch));
  // Both end before this does: the story starts next, even when the
  // variables fail, and must not start while the push still runs.
  const ended = await Promise.allSettled([
    upToDate
      ? undefined
      : pushBranches(server, path, copy.path, {
          projectId: input.projectId,
          branches,
          onto,
        }),
    sendVariables(server, path, input.projectId),
  ]);
  for (const end of ended) if (end.status === "rejected") throw end.reason;
  // Said once the rest is sent: a server of before starts the story anyway.
  if (!own && !onto)
    throw new Error(
      `${cannotFollow(current, taken)} Switch it to another branch, or choose the one the story starts from.`,
    );
  here.log(
    upToDate
      ? `${server.host}: already has ${branches.join(", ")} of ${input.projectId}`
      : `${server.host}: pushed ${branches.join(", ")} of ${input.projectId}`,
  );
  return { branches };
}

/** The folder's branch; none ("") while a commit is checked out. */
function currentBranch(path: string) {
  return localGit(path, ["branch", "--show-current"]);
}

/** Why the copy cannot be on the folder's branch. */
function cannotFollow(current: string, taken: ReadonlySet<string>) {
  if (!current) return "The project folder is on no branch.";
  return taken.has(current)
    ? `The project folder is on ${current}, which a story on the server works on.`
    : `The project folder's branch, ${current}, cannot be sent: it has no commit yet, or a name Blame does not send.`;
}

/** The commit of each of the branches the project folder has. */
async function localCommits(path: string, branches: string[]) {
  const found = await Promise.all(
    [...new Set(branches)].filter(validBranch).map((branch) =>
      localGit(path, [
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/${branch}`,
      ]).then(
        (commit): [string, string] => [branch, commit],
        () => undefined,
      ),
    ),
  );
  return new Map(found.filter((entry) => entry !== undefined));
}

/** The branches pushed to the server's copy, which is then on `onto`, if any. */
async function pushBranches(
  server: GitServer,
  path: string,
  copy: string,
  input: { projectId: string; branches: string[]; onto: string | undefined },
) {
  // With none named, Git would push what its settings say.
  if (input.branches.length)
    await localGit(
      path,
      [
        "push",
        "--quiet",
        "--force",
        `${server.host}:${copy}`,
        ...input.branches.map(
          (branch) => `refs/heads/${branch}:refs/heads/${branch}`,
        ),
      ],
      { GIT_SSH_COMMAND: sshCommand(server.target) },
    );
  if (input.onto)
    await server.request("server.projectMirrorCheckout", {
      projectId: input.projectId,
      branch: input.onto,
    });
}

/** The project's preview variables, which the server seals with its key. */
async function sendVariables(
  server: GitServer,
  path: string,
  projectId: string,
) {
  // Kept under the project folder's real path, which a link may hide.
  const store = previewVariablesStore();
  const owners = new Set([path, await realpath(path).catch(() => path)]);
  const variables = new Map<string, { key: string; value: string }>();
  for (const owner of owners)
    for (const variable of (await store
      ?.variables("project", owner)
      .catch(() => undefined)) ?? [])
      variables.set(`${variable.key}\0${variable.serviceId ?? ""}`, variable);
  await server.request("server.projectVariables", {
    projectId,
    variables: [...variables.values()],
  });
}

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
  // Its own branch, which nothing on this computer has checked out.
  await localGit(
    root,
    [
      "fetch",
      "--quiet",
      "--no-tags",
      `${server.host}:${copy}`,
      `+refs/heads/${story.storyBranch}:refs/heads/${story.storyBranch}`,
    ],
    { GIT_SSH_COMMAND: sshCommand(server.target) },
  );
}

/** Runs a git flow of this computer in a worktree of the branch, then removes it. */
async function inLocalWorktree<Result>(
  root: string,
  branch: string,
  run: (worktree: string) => Promise<Result>,
) {
  const worktree = await mkdtemp(
    join(await realpath(tmpdir()), "blame-server-story-"),
  );
  await localGit(root, ["worktree", "add", "--quiet", worktree, branch]);
  try {
    return await run(worktree);
  } finally {
    await localGit(root, ["worktree", "remove", "--force", worktree]).catch(
      () => undefined,
    );
    await rm(worktree, { recursive: true, force: true }).catch(() => undefined);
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

/** Git on this computer, in a folder of it. */
function localGit(cwd: string, args: string[], env?: NodeJS.ProcessEnv) {
  return execFileAsync(hostGitCommand(), args, {
    cwd,
    timeout: 10 * 60_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, ...env },
  }).then(({ stdout }) => String(stdout).trim());
}

function validBranch(branch: string) {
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
    await localGit(root, [
      "fetch",
      "--quiet",
      "--no-tags",
      path,
      `+refs/heads/${branch}:refs/heads/${branch}`,
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
