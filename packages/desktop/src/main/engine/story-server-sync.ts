// A project sent to a server's copy of it before a story starts there
// (server/project-mirrors.ts): the branches it lacks, pushed with this
// computer's Git and SSH, and the project's preview variables.
//
// Only what the starting story needs may stop it: the branch it starts from.
// What else cannot be sent is told to the server, which then holds back the
// stories that need it while no app is there to send it. What agents did on
// the server is never pushed over.

import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename } from "node:path/posix";
import { ofStory, quoted } from "../../server/project-copy-guard.ts";
import type {
  MirrorContent,
  ProjectSync,
  Taken,
} from "../../server/project-mirrors.ts";
import { sshCommand } from "../../server/server-dial.ts";
import {
  projectNotOpen,
  ServerCallError,
} from "../../server/server-protocol.ts";
import { readGitIdentity } from "../git-identity.ts";
import { previewVariablesStore } from "../preview-environment/variables-store.ts";
import {
  isAncestor,
  localGit,
  validBranch,
  whereItIs,
  type GitHere,
  type GitServer,
} from "./story-server-git.ts";

// The last sync of each copy. One at a time: they push the same branches.
const syncs = new Map<string, Promise<unknown>>();

type SyncInput = {
  projectId: string;
  /** The branch the starting story starts from, when it has its own. */
  targetBranch?: string | null;
  /** Those the other stories placed there start from, as far as is known. */
  targetBranches: Iterable<string>;
};

/**
 * Before a story starts on a server: the branch it starts from (its own,
 * else the project folder's), the folder's and those other stories there
 * start from, pushed unless the copy has them, with the identity this
 * computer commits with and the project's preview variables. `problem` says
 * why the story cannot start, for the person. It fails when nothing can be
 * sent: the story waits for a sync that works.
 */
export function pushProject(
  server: GitServer,
  here: GitHere,
  input: SyncInput,
  /** Aborted once the server does not wait for it any more. */
  signal?: AbortSignal,
): Promise<ProjectSync> {
  const copy = `${server.host}\0${input.projectId}`;
  const sync = (syncs.get(copy) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => {
      signal?.throwIfAborted();
      const path = here.projectPath(input.projectId);
      // Nothing to send from here: left to another app that has it, as
      // what this one does not serve, else the server's copy as it is.
      if (!path || !existsSync(path))
        throw new ServerCallError({
          message: projectNotOpen,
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

async function syncProject(
  server: GitServer,
  here: GitHere,
  input: SyncInput,
  path: string,
): Promise<ProjectSync> {
  const { host } = server;
  const { projectId } = input;
  const own = input.targetBranch || undefined;
  const wanted = [...(own ? [own] : []), ...input.targetBranches];
  const [before, identity] = await Promise.all([
    currentBranch(path),
    readGitIdentity({ root: path }),
  ]);
  const copy = await server.request<{ path: string } & Partial<MirrorContent>>(
    "server.projectMirror",
    {
      projectId,
      identity: identity.configured
        ? { name: identity.name, email: identity.email }
        : null,
    },
  );
  // Read once the server has answered: what a push would send by now, such
  // as a commit made in the meantime.
  const [current, read] = await Promise.all([
    currentBranch(path),
    localCommits(path, [before, ...wanted]),
  ]);
  const commits =
    current === before ? read : await localCommits(path, [current, ...wanted]);

  const heads = new Map(Object.entries(copy.heads ?? {}));
  // A server of before does not say which are its agents': its stories' are.
  const taken = new Map<string, Taken>(
    copy.taken
      ? Object.entries(copy.taken)
      : [...heads.keys()].filter(ofStory).map((branch) => [branch, {}]),
  );
  /** Why the server may be behind on a branch. */
  const left = new Map<string, string>();
  const lacking: string[] = [];
  for (const [branch, commit] of commits) {
    const there = heads.get(branch);
    if (there === commit) continue;
    const agents = taken.get(branch);
    if (
      !agents ||
      (!agents.folder && there && (await isAncestor(path, there, commit)))
    ) {
      lacking.push(branch);
      continue;
    }
    const ahead = await serverHas(server, { projectId, branch, commit });
    // A story starts from what another's agent did when that is its branch:
    // never from what one left on a branch of the project, unseen.
    if (!ahead || (agents.moved && !ofStory(branch)))
      left.set(
        branch,
        keptThere(branch, {
          ...agents,
          ahead,
          host,
          copy: copy.path,
          back: current === branch ? "" : await whereItIs(path),
        }),
      );
  }

  // What the story starts from goes first, on its own.
  const from = own ?? current;
  const others = lacking.filter((branch) => branch !== from);
  const push = async (
    branches: string[],
    minutes: number,
    removed: string[] = [],
  ) => {
    const refused = await pushBranches(server, path, copy.path, {
      branches,
      removed,
      minutes,
      forward: (branch) => taken.has(branch),
    });
    for (const [branch, why] of refused)
      left.set(branch, `${host} did not take ${branch}: ${why}`);
  };
  const send = async () => {
    if (lacking.includes(from)) {
      // A branch there by the name of a folder of this one's, or under it:
      // the project has none, or Git would not have this one here either.
      // A server of before does not say what its agents did.
      const inTheWay = [...(copy.taken ? heads.keys() : [])].filter(
        (head) => head.startsWith(`${from}/`) || from.startsWith(`${head}/`),
      );
      const kept = inTheWay.find((head) => taken.has(head));
      if (kept)
        left.set(
          from,
          `${from} cannot be sent to ${host}: ${kept} is in its way there, and agents worked on it. Rename ${from} on this computer. ${otherBranch}`,
        );
      else await push([from], 10, inTheWay);
    }
    // They hold the story up for a moment only: each has a story to send it.
    if (others.length)
      await push(others, 2).catch((error: unknown) => {
        for (const branch of others) left.set(branch, failureText(error));
      });
    const unfollowed = cannotFollow(current, commits, left);
    if (unfollowed) left.set("", unfollowed);
    else if (copy.branch !== current || lacking.includes(current))
      await server.request("server.projectMirrorCheckout", {
        projectId,
        branch: current,
      });
  };
  // Both end before this does: the story starts next, even when the
  // variables fail, and must not start while a push still runs.
  const ended = await Promise.allSettled([
    send(),
    sendVariables(server, path, projectId),
  ]);
  for (const end of ended) if (end.status === "rejected") throw end.reason;

  const problem =
    own && !validBranch(own)
      ? `Blame cannot send ${own}: a branch's name can only have letters, digits and . _ / - in it. ${otherBranch}`
      : left.get(own ?? "");
  const branches = [...commits.keys()].filter((branch) => !left.has(branch));
  here.log(
    `${host}: ${lacking.length ? "sent" : "already has"} ${branches.join(", ")} of ${projectId}${[
      ...left,
    ]
      .map(([branch, why]) => `; not ${branch || "its folder's"}: ${why}`)
      .join("")}`,
  );
  return {
    branches,
    seen: Object.fromEntries(
      branches.map((branch) => [branch, commits.get(branch)!]),
    ),
    left: Object.fromEntries(left),
    ...(problem ? { problem } : {}),
  };
}

/** The folder's branch; none ("") while a commit is checked out. */
function currentBranch(path: string) {
  return localGit(path, ["branch", "--show-current"]);
}

// Where the drawer lets the person choose it (isEditable, in the app).
const otherBranch =
  "Or start from another branch: it is chosen in the backlog, before a story's first start.";

/**
 * Why a branch that agents worked on there is not as it is here, and what
 * the person can do. The commands go as they are in a shell.
 */
function keptThere(
  branch: string,
  there: Taken & {
    ahead: boolean;
    host: string;
    copy: string;
    /** Where the folder is, when that is somewhere else. */
    back: string;
  },
) {
  const { ahead, back, copy, folder, host } = there;
  const what = ahead
    ? `An agent made commits on ${branch} on ${host}, which ${branch} does not have here.`
    : folder
      ? `${branch} has commits here that ${host} does not have.`
      : `${branch} has commits here that ${host} does not have, and an agent made others there.`;
  if (folder && ofStory(branch))
    return `${what} They cannot be sent while its story works there (${folder}): merge or discard that story first. ${otherBranch}`;
  if (folder)
    return `${what} Nothing can be sent to it while a worktree there is on it (${folder}): ask the agent that works there to end any rebase or bisect there (git bisect reset), then to go back to its own branch${
      ofStory(`blame/${basename(folder)}`)
        ? ` (git switch blame/${basename(folder)})`
        : ""
    }. If that folder is gone, run this on ${host}: git -C ${quoted(copy)} worktree prune. ${otherBranch}`;
  const join = `git switch ${branch} && git fetch ${quoted(`${host}:${copy}`)} ${branch} && git merge FETCH_HEAD${back && ` && git switch ${back}`}`;
  const drop = `git -C ${quoted(copy)} update-ref -d refs/heads/${branch}`;
  return `${what} To keep the agent's, run this in the project folder (if Git reports a conflict, resolve and commit it, then run what is left): ${join}${
    // A story's are its work: only the story itself is discarded.
    ofStory(branch)
      ? ""
      : `. To drop them, run this on ${host} instead: ${drop}`
  }. ${otherBranch}`;
}

/** Why stories with no branch of their own cannot start from the folder's. */
function cannotFollow(
  current: string,
  commits: ReadonlyMap<string, string>,
  left: ReadonlyMap<string, string>,
) {
  const otherwise = `Switch it to another branch. ${otherBranch}`;
  if (!current) return `The project folder is on no branch. ${otherwise}`;
  if (!validBranch(current))
    return `The project folder is on ${current}, a name Blame cannot send: it can only have letters, digits and . _ / - in it. ${otherwise}`;
  if (!commits.has(current))
    return `The project folder is on ${current}, which has no commit yet. ${otherwise}`;
  return left.get(current);
}

/**
 * Whether the server's branch has this commit. A server of before cannot
 * say, and starts its story from what it has anyway.
 */
function serverHas(
  server: GitServer,
  input: { projectId: string; branch: string; commit: string },
) {
  return server
    .request<boolean>("server.projectMirrorHas", input)
    .catch((error: unknown) => {
      if (error instanceof ServerCallError && error.code === "unknown_method")
        return true;
      throw error;
    });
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

/**
 * Pushes branches to the server's copy, over what is there unless they only
 * go `forward`. Gives those the server refused, with why. It takes nothing
 * of what the person has for their own pushes: hooks that run tests or
 * refuse one, a signature, options, tags, and their submodules, which it
 * would publish.
 */
async function pushBranches(
  server: GitServer,
  path: string,
  copy: string,
  input: {
    branches: string[];
    removed: string[];
    minutes: number;
    forward(branch: string): boolean;
  },
): Promise<Map<string, string>> {
  try {
    await localGit(
      path,
      [
        "-c",
        "push.pushOption=",
        "push",
        "--quiet",
        "--porcelain",
        "--no-verify",
        "--no-signed",
        "--no-follow-tags",
        "--recurse-submodules=no",
        `${server.host}:${copy}`,
        ...input.removed.map((branch) => `:refs/heads/${branch}`),
        ...input.branches.map(
          (branch) =>
            `${input.forward(branch) ? "" : "+"}refs/heads/${branch}:refs/heads/${branch}`,
        ),
      ],
      { GIT_SSH_COMMAND: sshCommand(server.target) },
      input.minutes,
    );
    return new Map();
  } catch (error) {
    if ((error as { killed?: unknown }).killed)
      throw new Error(`Git did not finish within ${input.minutes} minutes.`);
    // Each branch on a line of its own: "!", what goes where, and why.
    const said = String((error as { stdout?: unknown }).stdout ?? "");
    const refused = input.branches.filter((branch) =>
      said.includes(`!\trefs/heads/${branch}:refs/heads/${branch}\t`),
    );
    // It says nothing of any: the push did not get there.
    if (!refused.length) throw error;
    const why = failureText(error);
    return new Map(refused.map((branch) => [branch, why]));
  }
}

/** What Git said (its message alone repeats the command), else the error. */
function failureText(error: unknown) {
  const stderr = (error as { stderr?: unknown } | null)?.stderr;
  const text =
    (typeof stderr === "string" && stderr.trim()) ||
    (error instanceof Error ? error.message : String(error));
  return /\.lock': File exists/.test(text)
    ? `${text}\nBlame tries again, and removes a lock that a stopped Git left once it is 10 minutes old.`
    : text;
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
