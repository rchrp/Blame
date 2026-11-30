import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { projectMirrors } from "../../server/project-mirrors.ts";
import type { GitHere, GitServer } from "./story-server-git.ts";
import { pushProject } from "./story-server-sync.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
/** As an agent commits on the server, which has no name of its own. */
const commitAs = (cwd: string, value: string) => {
  git(cwd, "add", "-A");
  git(
    cwd,
    "-c",
    "user.name=Agent",
    "-c",
    "user.email=agent@example.com",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    value,
  );
};
/** What a message says to run, as it is, where the person would. */
const runAsSaid = (cwd: string, command: string | undefined) => {
  assert.ok(command, "The message says what to run");
  return execFileSync("sh", ["-c", command], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_SSH_COMMAND: `'${join(cwd, "..", "ssh")}'`,
      GIT_MERGE_AUTOEDIT: "no",
    },
  });
};
const toKeep = (problem?: string) =>
  /To keep the agent's, run this in the project folder \(.+?\): (.+?)\. (?:To drop|Or start)/.exec(
    problem ?? "",
  )?.[1];
const toDrop = (problem?: string) =>
  /To drop them, run this on vps instead: (.+?)\. Or start/.exec(
    problem ?? "",
  )?.[1];
const otherBranch =
  /Or start from another branch: it is chosen in the backlog, before a story's first start\.$/;
const lastCommit = (cwd: string, branch = "HEAD") =>
  git(cwd, "log", "-1", "--format=%s", branch);

// A project, its copy on a server, and SSH as a fake that runs Git's command
// on this computer after `delay` seconds and counts each run.
async function pushFixture(t: { after(fn: () => Promise<void>): void }) {
  const directory = await mkdtemp(join(tmpdir(), "blame story push-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sshLog = join(directory, "ssh.log");
  const ssh = join(directory, "ssh");
  const sshDelay = join(directory, "delay");
  const sshRefusal = join(directory, "refusal");
  await writeFile(sshLog, "");
  await writeFile(sshDelay, "0");
  await writeFile(sshRefusal, "");
  await writeFile(
    ssh,
    `#!/bin/bash
echo run >>'${sshLog}'
sleep "$(cat '${sshDelay}')"
if [ -s '${sshRefusal}' ]; then cat '${sshRefusal}' >&2; exit 255; fi
exec sh -c "\${@: -1}"
`,
  );
  await chmod(ssh, 0o755);
  const project = join(directory, "project");
  await mkdir(project);
  git(project, "init", "-q", "-b", "main");
  git(project, "config", "user.name", "Me");
  git(project, "config", "user.email", "me@example.com");
  const commit = async (value: string) => {
    await writeFile(join(project, "shop.js"), `${value}\n`);
    git(project, "add", "-A");
    git(project, "commit", "-qm", value);
  };
  await commit("one");

  const mirrors = projectMirrors(join(directory, "server"));
  const copy = mirrors.pathOf("p1");
  const requests: string[] = [];
  const hooks = {
    /** A server of before only says where the copy is. */
    silent: false,
    /** One released says what it has, not what its agents did. */
    old: false,
    mirror: undefined as (() => Promise<void>) | undefined,
    variables: undefined as (() => Promise<void>) | undefined,
  };
  const server: GitServer = {
    host: "vps",
    target: { host: "vps", controlPath: join(directory, "control"), ssh },
    projectsDirectory: mirrors.directory,
    async request<Result>(method: string, input: unknown) {
      requests.push(method);
      if (method === "server.projectMirror") {
        const prepared = await mirrors.prepare(input as never);
        await hooks.mirror?.();
        const { taken: _taken, ...before } = prepared;
        return (
          hooks.silent ? { path: prepared.path } : hooks.old ? before : prepared
        ) as Result;
      }
      if (method === "server.projectMirrorHas")
        return (await mirrors.has(input as never)) as Result;
      if (method === "server.projectMirrorCheckout")
        return (await mirrors.checkout(input as never)) as Result;
      await hooks.variables?.();
      return null as Result;
    },
    call: async () => undefined,
  };
  const here: GitHere = {
    projectPath: (projectId) => (projectId === "p1" ? project : undefined),
    api: () => undefined,
    log: () => undefined,
    localCall: async () => undefined,
  };
  const push = (
    targetBranches: string[] = ["main"],
    /** The branch the starting story starts from, when it has its own. */
    targetBranch?: string,
    signal?: AbortSignal,
  ) =>
    pushProject(
      server,
      here,
      { projectId: "p1", targetBranch, targetBranches },
      signal,
    );
  const copyHasIt = async (targetBranches: string[] = ["main"]) => {
    assert.equal(
      git(copy, "rev-parse", "HEAD"),
      git(project, "rev-parse", "HEAD"),
    );
    assert.equal(
      await readFile(join(copy, "shop.js"), "utf8"),
      await readFile(join(project, "shop.js"), "utf8"),
    );
    for (const branch of targetBranches)
      assert.equal(
        git(copy, "rev-parse", `refs/heads/${branch}`),
        git(project, "rev-parse", `refs/heads/${branch}`),
      );
  };
  /** The pushes and checkouts of what `action` started. */
  const during = async (action: () => Promise<unknown>) => {
    await writeFile(sshLog, "");
    requests.length = 0;
    await action();
    return {
      pushes: (await readFile(sshLog, "utf8")).split("run").length - 1,
      checkouts: requests.filter(
        (method) => method === "server.projectMirrorCheckout",
      ).length,
    };
  };
  /** A start, after which the copy has all it needs. */
  const start = (targetBranches: string[] = ["main"]) =>
    during(async () => {
      await push(targetBranches);
      await copyHasIt(targetBranches);
    });
  return {
    project,
    copy,
    mirrors,
    hooks,
    requests,
    commit,
    push,
    pushOther: () =>
      pushProject(server, here, { projectId: "p2", targetBranches: [] }),
    start,
    during,
    copyHasIt,
    /** SSH says this and fails; nothing: it works again. */
    refuseSsh: (reason: string) => writeFile(sshRefusal, reason),
    slowSsh: (seconds: number) => writeFile(sshDelay, String(seconds)),
  };
}

const pushed = { pushes: 1, checkouts: 1 };
const nothing = { pushes: 0, checkouts: 0 };
/** The branches sent, the copy still following the same one. */
const sent = { pushes: 1, checkouts: 0 };

test("what changes while the server answers is pushed", async (t) => {
  const { project, mirrors, start, commit, hooks } = await pushFixture(t);
  await start();
  hooks.mirror = async () => {
    hooks.mirror = undefined;
    await commit("meanwhile");
  };
  assert.deepEqual(await start(), pushed);

  // So is the branch the project folder is switched to.
  git(project, "branch", "release");
  hooks.mirror = async () => {
    hooks.mirror = undefined;
    git(project, "switch", "-q", "release");
  };
  assert.deepEqual(await start(), pushed);
  assert.equal((await mirrors.prepare({ projectId: "p1" })).branch, "release");
});

test("a start ends after its push, even when the variables fail", async (t) => {
  const fixture = await pushFixture(t);
  const { push, start, during, commit, copyHasIt, hooks, slowSsh } = fixture;
  await start();
  await commit("two");
  await slowSsh(0.5);
  hooks.variables = async () => {
    throw new Error("the server's key changed");
  };
  const failed = await during(async () => {
    await assert.rejects(push(), /the server's key changed/);
    // What the story's worktree would be made from now.
    await copyHasIt();
  });
  assert.deepEqual(failed, pushed);

  // It does not stop the next one.
  hooks.variables = undefined;
  await commit("three");
  assert.deepEqual(await start(), pushed);
});

test("a push that fails says why, leaves the copy as it was, and works at the next try", async (t) => {
  const { push, start, commit, copy, refuseSsh } = await pushFixture(t);
  await start();
  const before = git(copy, "rev-parse", "HEAD");
  await commit("two");
  const refusal = "ssh: connect to host vps port 22: Connection refused";
  await refuseSsh(`${refusal}\n`);
  await assert.rejects(push(), (error: Error) => {
    assert.ok(
      error.message.startsWith(
        `The project could not be sent to vps: ${refusal}\n`,
      ),
      error.message,
    );
    // It says what Git said, not the command Blame ran.
    assert.doesNotMatch(error.message, /Command failed/);
    return true;
  });
  assert.equal(git(copy, "rev-parse", "HEAD"), before);
  await refuseSsh("");
  assert.deepEqual(await start(), pushed);
});

test("a project that is not on this computer is left to another app", async (t) => {
  const { project, push, pushOther, during } = await pushFixture(t);
  const notHere = {
    code: "unknown_method",
    message: "The project is not open on this computer.",
  };
  assert.deepEqual(
    await during(async () => {
      await assert.rejects(pushOther(), notHere);
      // Still in a window's list, its folder gone.
      await rm(project, { recursive: true });
      await assert.rejects(push(), notHere);
    }),
    nothing,
  );
});

test("two starts of a project at once push one after the other", async (t) => {
  const fixture = await pushFixture(t);
  const { push, start, during, commit, copyHasIt, hooks, slowSsh, mirrors } =
    fixture;
  await start();
  await commit("two");
  await slowSsh(0.3);
  let syncing = 0;
  let most = 0;
  hooks.mirror = async () => void (most = Math.max(most, ++syncing));
  hooks.variables = async () => {
    await new Promise((done) => setTimeout(done, 50));
    syncing -= 1;
  };
  const both = await during(async () => {
    await Promise.all([push(), push()]);
    await copyHasIt();
  });
  assert.deepEqual(both, pushed, "the second finds what the first pushed");
  assert.equal(most, 1);
  assert.equal((await mirrors.prepare({ projectId: "p1" })).branch, "main");
});

test("a project is pushed to its copy only when the copy lacks something", async (t) => {
  const fixture = await pushFixture(t);
  const { project, copy, start, commit, requests, hooks } = fixture;
  assert.deepEqual(await start(), pushed, "a first start");
  assert.deepEqual(await start(), nothing, "the same commit");
  assert.ok(
    requests.includes("server.projectVariables"),
    "the variables go each time",
  );
  assert.deepEqual(await start([]), nothing);

  await commit("two");
  assert.deepEqual(await start(), pushed, "a new commit");
  assert.deepEqual(await start(), nothing);

  // A commit rewritten here replaces the one sent before.
  git(project, "commit", "-q", "--amend", "-m", "two, rewritten");
  assert.deepEqual(await start(), pushed, "a rewritten commit");

  // A branch a story starts from, which the copy has not, then has.
  git(project, "branch", "release");
  assert.deepEqual(await start(["release"]), sent, "another branch");
  assert.deepEqual(await start(["release"]), nothing);

  // The project folder on another branch: the copy follows it, on none.
  git(project, "switch", "-q", "release");
  assert.deepEqual(await start(), { pushes: 0, checkouts: 1 });
  assert.equal(
    (await fixture.mirrors.prepare({ projectId: "p1" })).branch,
    "release",
  );
  assert.equal(git(copy, "branch", "--show-current"), "");
  assert.deepEqual(await start(), nothing);

  // What the story starts from, then the rest.
  hooks.silent = true;
  assert.deepEqual(
    await start(),
    { pushes: 2, checkouts: 1 },
    "a server that does not say",
  );
});

// The copy's own files are nobody's: what a crash, line endings or anything
// else made of them never keeps a commit from getting there.
test("a copy takes new commits whatever its files are", async (t) => {
  const { project, copy, push, start, commit } = await pushFixture(t);
  await start();
  await writeFile(join(copy, "shop.js"), "changed\n");
  await commit("two");
  assert.deepEqual(await start(), pushed, "a changed file");
  // A file in the way of a new one, as a checkout that was cut leaves it.
  await writeFile(join(project, "cart.js"), "cart\n");
  await writeFile(join(copy, "cart.js"), "ca");
  await commit("three");
  assert.deepEqual(await start(), pushed, "a file in the way");
  assert.equal(await readFile(join(copy, "cart.js"), "utf8"), "cart\n");
  for (const index of ["", "not an index"]) {
    await writeFile(join(copy, ".git", "index"), index);
    await commit(`after an index that says "${index}"`);
    assert.deepEqual(await start(), pushed, index);
    assert.equal(git(copy, "status", "--porcelain"), "");
  }
  // A lock of its files, or of HEAD, holds nothing back.
  for (const lock of ["index.lock", "HEAD.lock"]) {
    await writeFile(join(copy, ".git", lock), "");
    await commit(`with ${lock}`);
    assert.equal((await push()).problem, undefined);
    assert.equal(lastCommit(copy, "main"), `with ${lock}`);
    await rm(join(copy, ".git", lock));
  }

  // Windows line endings where the project says otherwise: Git never takes
  // these files as unchanged, even just checked out.
  git(project, "config", "core.autocrlf", "false");
  await writeFile(join(project, "notes.txt"), "one\r\ntwo\r\n");
  await commit("windows");
  await writeFile(join(project, ".gitattributes"), "*.txt text\n");
  git(project, "add", ".gitattributes");
  git(project, "commit", "-qm", "attributes");
  await start();
  for (const value of ["four", "five"]) {
    const later = new Date(Date.now() + 5_000);
    await utimes(join(copy, "notes.txt"), later, later);
    assert.match(git(copy, "status", "--porcelain"), /notes\.txt/);
    // That file alone: `add -A` may read the other one again, when it was
    // written in the same second as the index, and commit its new endings.
    await writeFile(join(project, "shop.js"), `${value}\n`);
    git(project, "commit", "-qm", value, "--", "shop.js");
    assert.equal(git(project, "show", "--name-only", "--format="), "shop.js");
    assert.deepEqual(await start(), pushed, value);
  }
});

/**
 * A story of the server, whose branch came here for a pull request before
 * its agent went on.
 */
async function storyThere(
  fixture: Awaited<ReturnType<typeof pushFixture>>,
  branch = "blame/story-1-x",
) {
  const { project, copy, start } = fixture;
  await start();
  const worktree = join(
    copy,
    "..",
    "..",
    "worktrees",
    branch.replace("/", "-"),
  );
  git(
    copy,
    "worktree",
    "add",
    "-q",
    "--lock",
    "--reason",
    "Managed by Blame for story s1",
    "-b",
    branch,
    worktree,
    "main",
  );
  git(
    project,
    "fetch",
    "-q",
    copy,
    `+refs/heads/${branch}:refs/heads/${branch}`,
  );
  for (const name of ["one", "two", "three"]) {
    await writeFile(join(worktree, `${name}.js`), name);
    commitAs(worktree, `agent: ${name}`);
  }
  return { branch, worktree };
}

const states: Array<[string, (worktree: string, copy: string) => unknown]> = [
  ["on its branch", () => undefined],
  [
    "on an older commit",
    (worktree) => git(worktree, "checkout", "-q", "--detach", "HEAD~1"),
  ],
  [
    "stopped in a rebase, with nothing to resolve",
    (worktree) =>
      execFileSync("git", ["rebase", "-q", "-i", "HEAD~2"], {
        cwd: worktree,
        stdio: "ignore",
        env: {
          ...process.env,
          GIT_SEQUENCE_EDITOR: `${process.execPath} -e "const f=process.argv[1];const fs=require('fs');fs.writeFileSync(f,fs.readFileSync(f,'utf8').replace(/^pick/,'edit'))"`,
        },
      }),
  ],
  [
    "in a bisect",
    (worktree) => git(worktree, "bisect", "start", "HEAD", "HEAD~3"),
  ],
  [
    "with nothing left in its HEAD",
    (_worktree, copy) =>
      writeFile(join(copy, ".git", "worktrees", "blame-story-1-x", "HEAD"), ""),
  ],
  [
    "gone",
    (worktree, copy) =>
      git(copy, "worktree", "remove", "--force", "--force", worktree),
  ],
];
for (const [state, put] of states)
  test(`no push takes the commits or files of a story whose worktree is ${state}`, async (t) => {
    const fixture = await pushFixture(t);
    const { project, copy, push, commit } = fixture;
    const { branch, worktree } = await storyThere(fixture);
    await put(worktree, copy);
    const files = () =>
      state === "gone"
        ? ""
        : execFileSync("ls", ["-A", worktree], { encoding: "utf8" });
    const before = files();
    const untouched = (what: string) => {
      assert.equal(lastCommit(copy, branch), "agent: three", what);
      assert.equal(files(), before, what);
    };

    // This app: what is not its agent's is sent all the same.
    await commit("two");
    const sync = await push(["main", branch], branch);
    untouched("this app");
    assert.equal(sync.problem, undefined);
    assert.ok(sync.branches.includes(branch), "it has all that is here");
    assert.equal(lastCommit(copy, "main"), "two");

    // An app of before, which does not know, and forces all it sends.
    await commit("three");
    for (const refspec of [
      `refs/heads/${branch}:refs/heads/${branch}`,
      `:refs/heads/${branch}`,
    ])
      assert.throws(
        () =>
          git(
            project,
            "push",
            "-q",
            "--force",
            copy,
            "refs/heads/main:refs/heads/main",
            refspec,
          ),
        /remote rejected/,
        refspec,
      );
    untouched("an app of before");
    assert.equal(lastCommit(copy, "main"), "three", "the rest got there");
  });

for (const choice of ["keep", "drop"] as const)
  test(`an agent's commits on a branch of the project are never taken, nor started from unseen: the person can ${choice} them`, async (t) => {
    const fixture = await pushFixture(t);
    const { project, copy, push, commit } = fixture;
    const { worktree, branch } = await storyThere(fixture);
    git(project, "branch", "develop");
    await push(["develop"]);
    // It worked there, then went back to its own branch.
    git(worktree, "switch", "-q", "develop");
    commitAs(worktree, "agent: on develop");
    git(worktree, "switch", "-q", branch);

    // Nothing new here: its commit was never seen by the person.
    const ahead = await push([], "develop");
    assert.match(
      ahead.problem ?? "",
      /^An agent made commits on develop on vps, which develop does not have here\./,
    );
    assert.equal((await push(["develop"], "main")).problem, undefined);

    // With something new here, neither is dropped.
    git(project, "switch", "-q", "develop");
    await commit("mine on develop");
    git(project, "switch", "-q", "main");
    const { problem } = await push([], "develop");
    assert.equal(lastCommit(copy, "develop"), "agent: on develop");
    assert.match(
      problem ?? "",
      /^develop has commits here that vps does not have, and an agent made others there\./,
    );
    assert.match(problem ?? "", otherBranch);

    // From the folder as it is, on another branch.
    if (choice === "keep") runAsSaid(project, toKeep(problem));
    else runAsSaid(copy, toDrop(problem));
    const again = await push([], "develop");
    assert.equal(again.problem, undefined);
    const there = git(copy, "log", "--format=%s", "develop").split("\n");
    assert.ok(there.includes("mine on develop"));
    assert.equal(there.includes("agent: on develop"), choice === "keep");
    assert.equal(lastCommit(project, "main"), "one", "main is as it was");
    assert.equal(git(project, "branch", "--show-current"), "main");
    // What the person has seen, for when no app is there to say it.
    assert.equal(again.seen?.develop, git(project, "rev-parse", "develop"));
    assert.equal(ahead.seen?.develop, undefined);
  });

// Tools that set a project's own hooks (husky) do it for the whole copy.
test("no push takes an agent's commits where a worktree's tools set their own hooks", async (t) => {
  const fixture = await pushFixture(t);
  const { project, copy, push, commit } = fixture;
  const { branch, worktree } = await storyThere(fixture);
  git(worktree, "config", "core.hooksPath", ".husky/_");
  git(worktree, "checkout", "-q", "--detach", "HEAD~1");
  // Before and after the next sync, which keeps the copy's own.
  for (const value of ["two", "three"]) {
    assert.throws(
      () => git(project, "push", "-q", "--force", copy, branch),
      /This push would remove commits made on this server/,
    );
    await commit(value);
    assert.equal((await push([branch])).problem, undefined);
    assert.equal(lastCommit(copy, branch), "agent: three");
  }
  // The project's hooks still run in its worktrees, and in those made since.
  const later = join(copy, "..", "..", "worktrees", "later");
  git(copy, "worktree", "add", "-q", "-b", "blame/story-2-y", later, "main");
  for (const each of [worktree, later]) {
    assert.equal(git(each, "config", "core.hooksPath"), ".husky/_");
    const hook = join(each, ".husky", "_", "pre-commit");
    await mkdir(join(each, ".husky", "_"), { recursive: true });
    await writeFile(hook, "#!/bin/sh\necho its own hook >&2\nexit 1\n");
    await chmod(hook, 0o755);
    assert.throws(() => commitAs(each, "refused"), /its own hook/);
  }
  // Said after the copy's own, as by hand: the next sync has the last word.
  await appendFile(
    join(copy, ".git", "config"),
    "[core]\n\thooksPath = elsewhere\n",
  );
  for (const value of ["four", "five"]) {
    await commit(value);
    assert.equal((await push([branch])).problem, undefined);
    assert.match(git(copy, "config", "core.hooksPath"), /\/\.git\/hooks$/);
    assert.throws(
      () => git(project, "push", "-q", "--force", copy, branch),
      /This push would remove commits made on this server/,
    );
  }
  assert.equal(
    (await readFile(join(copy, ".git", "config"), "utf8")).split("includeIf")
      .length,
    2,
    "it is said once",
  );
});

// Without a word said of why, by Git itself or with its old entries gone.
test("a branch that Git moved without saying why is its agent's, however long ago", async (t) => {
  const fixture = await pushFixture(t);
  const { project, copy, push, start } = fixture;
  await start();
  for (const each of ["develop", "other"]) git(project, "branch", each);
  await push(["develop", "other"]);
  const worktree = join(copy, "..", "..", "compare");
  git(copy, "worktree", "add", "-q", "--detach", worktree, "develop");
  commitAs(worktree, "agent");
  git(
    copy,
    "update-ref",
    "refs/heads/develop",
    git(worktree, "rev-parse", "HEAD"),
  );
  assert.throws(
    () => git(project, "push", "-q", "--force", copy, "develop", "other"),
    /This push would remove commits made on this server/,
  );
  assert.match(
    (await push([], "develop")).problem ?? "",
    /An agent made commits/,
  );
  assert.equal((await push([], "other")).problem, undefined);
  // Git's own cleaning forgets what is older than 90 days.
  git(worktree, "switch", "-q", "other");
  execFileSync(
    "git",
    [
      ...["-c", "user.name=Agent", "-c", "user.email=agent@example.com"],
      ...["commit", "-q", "--allow-empty", "-m", "agent, long ago"],
    ],
    {
      cwd: worktree,
      env: {
        ...process.env,
        GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z",
        GIT_AUTHOR_DATE: "2020-01-01T00:00:00Z",
      },
    },
  );
  git(worktree, "switch", "-q", "--detach");
  git(copy, "gc", "-q");
  for (const each of ["develop", "other"])
    assert.match(
      (await push([], each)).problem ?? "",
      /An agent made commits/,
      each,
    );
});

// The server answered, then an agent moved what is about to be pushed.
test("what an agent does between the server's answer and the push is kept", async (t) => {
  for (const what of ["a worktree on it", "a commit on it"] as const) {
    const fixture = await pushFixture(t);
    const { project, copy, push, hooks } = fixture;
    await fixture.start();
    git(project, "branch", "develop");
    await push(["develop"]);
    git(project, "switch", "-q", "develop");
    await fixture.commit("newer here");
    git(project, "switch", "-q", "main");
    const worktree = join(copy, "..", "..", "compare");
    hooks.mirror = async () => {
      hooks.mirror = undefined;
      git(copy, "worktree", "add", "-q", worktree, "develop");
      if (what === "a worktree on it") return;
      commitAs(worktree, "agent: meanwhile");
      git(worktree, "checkout", "-q", "--detach");
    };
    const sync = await push([], "develop");
    assert.match(sync.problem ?? "", /vps did not take develop/, what);
    assert.equal(
      lastCommit(copy, "develop"),
      what === "a worktree on it" ? "one" : "agent: meanwhile",
    );
  }
});

test("a story waits rather than start from a branch that cannot be brought up to date, and says why", async (t) => {
  const fixture = await pushFixture(t);
  const { project, copy, push, commit } = fixture;
  const { branch, worktree } = await storyThere(fixture);
  // It has all that is here: it starts from what its agent did.
  assert.equal((await push([], branch)).problem, undefined);

  // The person's own commit, on top of the agent's.
  git(
    project,
    "fetch",
    "-q",
    copy,
    `refs/heads/${branch}:refs/heads/${branch}`,
  );
  git(project, "switch", "-q", branch);
  await commit("the person's fix");
  git(project, "switch", "-q", "main");
  const sync = await push([], branch);
  assert.match(
    sync.problem ?? "",
    /has commits here that vps does not have\. They cannot be sent while its story works there \(.*blame-story-1-x\): merge or discard that story first\./,
  );
  assert.match(sync.problem ?? "", otherBranch);
  assert.equal(sync.left?.[branch], sync.problem);
  // Only for a story that starts from it.
  assert.equal((await push([branch], "main")).problem, undefined);
  // It goes forward once the worktree is gone: nothing there is lost.
  git(copy, "worktree", "remove", "--force", "--force", worktree);
  assert.equal((await push([], branch)).problem, undefined);
  assert.equal(lastCommit(copy, branch), "the person's fix");

  // Both went on since: they are joined as it says, never dropped.
  git(copy, "worktree", "add", "-q", worktree, branch);
  commitAs(worktree, "agent: four");
  git(copy, "worktree", "remove", "--force", worktree);
  git(project, "switch", "-q", branch);
  await commit("the person's second fix");
  git(project, "switch", "-q", "main");
  const both = await push([], branch);
  assert.equal(toDrop(both.problem), undefined, "a story's are its work");
  runAsSaid(project, toKeep(both.problem));
  assert.equal((await push([], branch)).problem, undefined);
  const all = git(copy, "log", "--format=%s", branch).split("\n");
  assert.ok(all.includes("agent: four"));
  assert.ok(all.includes("the person's second fix"));
});

// Branch names that a shell reads otherwise: no part of them is ever run.
test("what to run goes back to where the folder is, whatever its branch is named", async (t) => {
  for (const name of [
    "feat(cart)/add",
    "a&b",
    "it's",
    "x$HOME",
    "v1;touch${IFS}ran",
    undefined,
  ]) {
    const { project, copy, push, start, commit } = await pushFixture(t);
    await start();
    git(project, "branch", "develop");
    await push([], "develop");
    const worktree = join(copy, "..", "..", "agent");
    git(copy, "worktree", "add", "-q", worktree, "develop");
    commitAs(worktree, "agent");
    git(worktree, "switch", "-q", "--detach");
    git(project, "switch", "-q", "develop");
    await commit("mine");
    if (name) git(project, "switch", "-q", "-c", name, "main");
    else git(project, "switch", "-q", "--detach", "main");
    const before = git(project, "rev-parse", "HEAD");
    runAsSaid(project, toKeep((await push([], "develop")).problem));
    assert.equal(git(project, "branch", "--show-current"), name ?? "");
    assert.equal(git(project, "rev-parse", "HEAD"), before, name);
    assert.equal(git(project, "status", "--porcelain"), "", name);
    assert.equal((await push([], "develop")).problem, undefined);
  }
});

// Taken from it, it could not end what it does: its branch is not dropped.
for (const [what, begin, end] of [
  [
    "rebases",
    (worktree: string) =>
      execFileSync("git", ["rebase", "-q", "-i", "HEAD~1"], {
        cwd: worktree,
        stdio: "ignore",
        env: { ...process.env, GIT_SEQUENCE_EDITOR: "echo break >>" },
      }),
    ["rebase", "--continue"],
  ],
  [
    "bisects",
    (worktree: string) => git(worktree, "bisect", "start", "HEAD", "HEAD~2"),
    ["bisect", "reset"],
  ],
] as const)
  test(`a branch of the project that an agent ${what} is neither sent nor dropped`, async (t) => {
    const fixture = await pushFixture(t);
    const { project, copy, push, commit } = fixture;
    await fixture.start();
    git(project, "branch", "develop");
    await push([], "develop");
    const worktree = join(copy, "..", "..", "agent");
    git(copy, "worktree", "add", "-q", worktree, "develop");
    for (const value of ["one", "two"]) commitAs(worktree, `agent: ${value}`);
    begin(worktree);
    assert.equal(git(worktree, "branch", "--show-current"), "");
    git(project, "switch", "-q", "develop");
    await commit("mine");
    git(project, "switch", "-q", "main");
    const { problem } = await push([], "develop");
    assert.match(problem ?? "", /while a worktree there is on it \(.*agent\)/);
    assert.equal(toDrop(problem), undefined);
    assert.equal(toKeep(problem), undefined);
    assert.match(problem ?? "", /end any rebase or bisect there/);
    git(worktree, ...end);
    assert.equal(git(worktree, "branch", "--show-current"), "develop");
    assert.equal(lastCommit(copy, "develop"), "agent: two");
  });

test("a branch a worktree is on is not sent, and the person is told how to free it", async (t) => {
  const fixture = await pushFixture(t);
  const { project, copy, push, commit } = fixture;
  const { branch, worktree } = await storyThere(fixture);
  git(project, "branch", "develop");
  await push([], "develop");
  git(project, "switch", "-q", "develop");
  await commit("newer develop");
  git(project, "switch", "-q", "main");

  // A story's worktree that its agent left on it: its own branch is named
  // as its folder is.
  const named = join(copy, "..", "..", "worktrees", "story-1-x");
  git(copy, "worktree", "unlock", worktree);
  git(copy, "worktree", "move", worktree, named);
  git(named, "switch", "-q", "develop");
  const on = (await push([], "develop")).problem ?? "";
  assert.match(
    on,
    /Nothing can be sent to it while a worktree there is on it \(.*story-1-x\): ask the agent that works there to end any rebase or bisect there \(git bisect reset\), then to go back to its own branch/,
  );
  assert.match(on, otherBranch);
  runAsSaid(named, /\((git switch blame\/story-1-x)\)/.exec(on)?.[1]);
  assert.equal(git(named, "branch", "--show-current"), branch);
  assert.equal((await push([], "develop")).problem, undefined);
  assert.equal(lastCommit(copy, "develop"), "newer develop");

  // One whose folder is gone. One that was only moved keeps its link.
  const compare = join(copy, "..", "..", "compare");
  const moved = join(copy, "..", "..", "moved");
  git(copy, "worktree", "add", "-q", compare, "develop");
  await rename(compare, moved);
  git(project, "switch", "-q", "develop");
  await commit("newest develop");
  git(project, "switch", "-q", "main");
  const gone = (await push([], "develop")).problem ?? "";
  git(copy, "worktree", "repair", moved);
  assert.equal(git(moved, "branch", "--show-current"), "develop");
  await rm(moved, { recursive: true });
  assert.doesNotMatch(gone, /git switch/, "it is not a story's");
  runAsSaid(
    copy,
    /If that folder is gone, run this on vps: (.+?)\. Or start/.exec(gone)?.[1],
  );
  assert.equal((await push([], "develop")).problem, undefined);
  assert.equal(lastCommit(copy, "develop"), "newest develop");
});

test("a branch the server cannot take stops only the stories that start from it", async (t) => {
  const fixture = await pushFixture(t);
  const { project, copy, push, commit, during } = fixture;
  await fixture.start();
  git(project, "branch", "release");
  await push(["release"]);
  git(project, "branch", "-m", "release", "release/2");
  await commit("two");
  // The server still has `release`, where `release/2` would go.
  for (const own of ["main", undefined]) {
    const sync = await push(["release/2"], own);
    assert.equal(sync.problem, undefined, own);
    assert.equal(lastCommit(copy, "main"), "two");
    assert.match(sync.left?.["release/2"] ?? "", /did not take release\/2/);
    assert.deepEqual(sync.branches, ["main"]);
  }
  // Its own story has the old one, which is not here any more, removed.
  const own = await push([], "release/2");
  assert.equal(own.problem, undefined);
  assert.deepEqual(own.left, {});
  assert.equal(lastCommit(copy, "release/2"), "one");
  assert.throws(() => git(copy, "rev-parse", "-q", "--verify", "release"));
  assert.deepEqual(await during(() => push(["release/2"])), nothing);

  // One an agent worked on stays, and the story says so.
  const worktree = join(copy, "..", "..", "agent");
  git(copy, "worktree", "add", "-q", worktree, "release/2");
  commitAs(worktree, "agent: on release/2");
  git(project, "branch", "-m", "release/2", "release");
  const blocked = await push([], "release");
  assert.match(
    blocked.problem ?? "",
    /^release cannot be sent to vps: release\/2 is in its way there, and agents worked on it\. Rename release on this computer\. /,
  );
  assert.match(blocked.problem ?? "", otherBranch);
  assert.equal(lastCommit(copy, "release/2"), "agent: on release/2");
  assert.equal((await push(["release"], "main")).problem, undefined);
});

// What the person set for their own pushes: one to the copy is Blame's.
for (const [what, set] of [
  [
    "a hook that refuses them",
    async (project: string) => {
      const hook = join(project, ".git", "hooks", "pre-push");
      await mkdir(join(project, ".git", "hooks"), { recursive: true });
      await writeFile(hook, "#!/bin/sh\necho refused >&2\nexit 1\n");
      await chmod(hook, 0o755);
    },
  ],
  [
    "a signature",
    async (project: string) => git(project, "config", "push.gpgSign", "true"),
  ],
  [
    "options",
    async (project: string) =>
      git(project, "config", "push.pushOption", "ci.skip"),
  ],
] as const)
  test(`a project is sent whatever the person's own pushes have: ${what}`, async (t) => {
    const { project, start, commit } = await pushFixture(t);
    await set(project);
    assert.deepEqual(await start(), pushed);
    await commit("two");
    assert.deepEqual(await start(), pushed);
  });

for (const [name, value] of [
  ["push.recurseSubmodules", "check"],
  ["push.recurseSubmodules", "on-demand"],
  ["submodule.recurse", "true"],
] as const)
  test(`a project is sent without its submodules, which stay unpublished, with ${name}=${value}`, async (t) => {
    const { project, copy, start } = await pushFixture(t);
    const origin = join(project, "..", "library.git");
    const library = join(project, "library");
    git(project, "init", "-q", "--bare", "-b", "main", origin);
    const first = join(project, "..", "first");
    git(project, "clone", "-q", origin, first);
    commitAs(first, "published");
    git(first, "push", "-q", "origin", "HEAD:main");
    git(
      project,
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      "-q",
      "-b",
      "main",
      origin,
      "library",
    );
    git(library, "checkout", "-q", "-B", "main", "--track", "origin/main");
    commitAs(library, "not published");
    git(project, "add", "-A");
    git(project, "commit", "-qm", "with its submodule");
    git(project, "config", name, value);
    assert.deepEqual(await start(), pushed);
    assert.equal(lastCommit(copy, "main"), "with its submodule");
    assert.equal(lastCommit(origin, "main"), "published");
  });

test("a project cloned without its history is sent, and a story's work comes back", async (t) => {
  const { project, copy, start, commit } = await pushFixture(t);
  await commit("two");
  const whole = `${project}-whole`;
  await rename(project, whole);
  git(whole, "clone", "-q", "--depth", "1", `file://${whole}`, project);
  git(project, "config", "user.name", "Me");
  git(project, "config", "user.email", "me@example.com");
  assert.equal(git(project, "rev-parse", "--is-shallow-repository"), "true");
  assert.deepEqual(await start(), pushed);
  await commit("three");
  assert.deepEqual(await start(), pushed);
  const worktree = join(copy, "..", "..", "story");
  git(copy, "worktree", "add", "-q", "-b", "blame/story-1-x", worktree, "main");
  commitAs(worktree, "agent");
  git(
    project,
    "fetch",
    "-q",
    "--no-tags",
    copy,
    "refs/heads/blame/story-1-x:refs/heads/blame/story-1-x",
  );
  assert.equal(lastCommit(project, "blame/story-1-x"), "agent");
});

// Where the folder is matters only to a story that follows it.
for (const [where, leave, why] of [
  [
    "on no branch",
    (project: string) => git(project, "switch", "-q", "--detach"),
    /^The project folder is on no branch\. Switch it to another branch\. Or/,
  ],
  [
    "on a branch with no commit",
    (project: string) => git(project, "switch", "-q", "--orphan", "empty"),
    /The project folder is on empty, which has no commit yet\. Switch it/,
  ],
  [
    "on a branch whose name Blame does not send",
    (project: string) => git(project, "switch", "-q", "-c", "fix#12"),
    /The project folder is on fix#12, a name Blame cannot send: .*\. Switch it/,
  ],
] as const)
  test(`with the project folder ${where}, a story that has its own branch is sent it`, async (t) => {
    const fixture = await pushFixture(t);
    const { project, copy, mirrors, push, start, commit, during } = fixture;
    await start();
    git(project, "switch", "-q", "-c", "release");
    await commit("release one");
    leave(project);
    const follower = await push([]);
    assert.match(follower.problem ?? "", why);
    assert.equal(follower.left?.[""], follower.problem);

    assert.deepEqual(await during(() => push([], "release")), sent);
    const sync = await push([], "release");
    assert.equal(sync.problem, undefined);
    assert.match(sync.left?.[""] ?? "", why, "it does not follow the folder");
    assert.equal(lastCommit(copy, "release"), "release one");
    // The one it followed before stays the one it follows.
    assert.equal((await mirrors.prepare({ projectId: "p1" })).branch, "main");
    assert.deepEqual(await during(() => push([], "release")), nothing);
    // So it is in a copy that is made for that story.
    await rm(copy, { recursive: true });
    assert.equal((await push([], "release")).problem, undefined);
    assert.equal(await mirrors.startBranch("p1", "release"), "release");
    assert.equal(lastCommit(copy), "release one");
  });

test("a story whose branch has a name Blame does not send says so", async (t) => {
  const { project, push, start } = await pushFixture(t);
  await start();
  git(project, "branch", "fix#12");
  const sync = await push([], "fix#12");
  assert.match(
    sync.problem ?? "",
    /^Blame cannot send fix#12: a branch's name can only have letters/,
  );
  assert.match(sync.problem ?? "", otherBranch);
});

// What a server of before answers: no `taken`, no way to ask what it has,
// and a copy on its branch.
test("with a server of before, no push takes a story's commits, and all else is sent", async (t) => {
  const fixture = await pushFixture(t);
  const { project, copy, mirrors, commit } = fixture;
  const { branch, worktree } = await storyThere(fixture);
  git(copy, "config", "receive.denyCurrentBranch", "updateInstead");
  await rm(join(copy, ".git", "hooks", "update"));
  git(copy, "checkout", "-q", "-f", "main");
  git(worktree, "checkout", "-q", "--detach", "HEAD~1");
  const asked: string[] = [];
  const { ServerCallError } = await import("../../server/server-protocol.ts");
  const old = (target: GitServer["target"]): GitServer => ({
    host: "vps",
    target,
    projectsDirectory: mirrors.directory,
    call: async () => undefined,
    async request<Result>(method: string, input: unknown) {
      asked.push(method);
      if (method === "server.projectMirror")
        return {
          path: copy,
          heads: Object.fromEntries(
            git(
              copy,
              "for-each-ref",
              "--format=%(refname:lstrip=2) %(objectname)",
              "refs/heads",
            )
              .split("\n")
              .map((line) => line.split(" ")),
          ),
          branch: git(copy, "branch", "--show-current"),
        } as Result;
      if (method === "server.projectMirrorCheckout") {
        const { branch: on } = input as { branch: string };
        git(copy, "checkout", "-q", "-f", on, "--");
        return { path: copy } as Result;
      }
      if (method === "server.projectVariables") return null as Result;
      throw new ServerCallError({ message: method, code: "unknown_method" });
    },
  });
  await commit("two");
  const sync = await pushProject(
    old({
      host: "vps",
      controlPath: join(copy, "..", "control"),
      ssh: join(project, "..", "ssh"),
    }),
    {
      projectPath: () => project,
      api: () => undefined,
      log: () => undefined,
      localCall: async () => undefined,
    },
    { projectId: "p1", targetBranch: branch, targetBranches: ["main"] },
  );
  assert.equal(sync.problem, undefined);
  assert.ok(asked.includes("server.projectMirrorHas"));
  assert.equal(lastCommit(copy, branch), "agent: three");
  assert.equal(lastCommit(copy, "main"), "two");
  assert.equal(git(copy, "branch", "--show-current"), "main");
});

test("a story's branch whose log is gone is its agent's", async (t) => {
  const fixture = await pushFixture(t);
  const { project, copy, push } = fixture;
  const { branch, worktree } = await storyThere(fixture);
  git(worktree, "checkout", "-q", "--detach", "HEAD~1");
  await rm(join(copy, ".git", "logs", "refs", "heads", "blame"), {
    recursive: true,
  });
  assert.equal((await push([branch], branch)).problem, undefined);
  assert.throws(
    () => git(project, "push", "-q", "--force", copy, branch),
    /This push would remove commits made on this server/,
  );
  assert.equal(lastCommit(copy, branch), "agent: three");
});

/** A released server: no check of its own, and it updates a clean worktree. */
async function asReleased(
  copy: string,
  hooks: Awaited<ReturnType<typeof pushFixture>>["hooks"],
  then: () => unknown = () => undefined,
) {
  hooks.old = true;
  hooks.mirror = async () => {
    await rm(join(copy, ".git", "hooks", "update"));
    git(copy, "config", "receive.denyCurrentBranch", "updateInstead");
    await then();
  };
}

test("with a server of before, what an agent commits before the push gets there is kept", async (t) => {
  const fixture = await pushFixture(t);
  const { project, copy, push, commit, hooks } = fixture;
  const { branch, worktree } = await storyThere(fixture);
  // Here, it has all the agent did then, and more.
  git(
    project,
    "fetch",
    "-q",
    copy,
    `refs/heads/${branch}:refs/heads/${branch}`,
  );
  git(project, "switch", "-q", branch);
  await commit("the person's fix");
  git(project, "switch", "-q", "main");
  git(worktree, "checkout", "-q", "--detach");
  await asReleased(copy, hooks, () => {
    git(worktree, "switch", "-q", branch);
    commitAs(worktree, "agent: meanwhile");
    git(worktree, "checkout", "-q", "--detach");
  });
  assert.match(
    (await push([], branch)).problem ?? "",
    /vps did not take blame\/story-1-x/,
  );
  assert.equal(lastCommit(copy, branch), "agent: meanwhile");
});

test("with a server of before, a branch in the way of another is never removed", async (t) => {
  const { project, copy, push, start, hooks } = await pushFixture(t);
  await start();
  git(project, "branch", "release");
  await push(["release"]);
  const worktree = join(copy, "..", "..", "agent");
  git(copy, "worktree", "add", "-q", worktree, "release");
  commitAs(worktree, "agent: on release");
  git(worktree, "switch", "-q", "--detach");
  git(project, "branch", "-m", "release", "release/2");
  await asReleased(copy, hooks);
  assert.match(
    (await push([], "release/2")).problem ?? "",
    /vps did not take release\/2/,
  );
  assert.equal(lastCommit(copy, "release"), "agent: on release");
});

test("a sync the server no longer waits for is not made", async (t) => {
  const { during, push, start, commit, slowSsh } = await pushFixture(t);
  await start();
  await commit("two");
  await slowSsh(0.5);
  const given = new AbortController();
  const made = await during(async () => {
    const first = push();
    const late = [
      push([], undefined, given.signal),
      push([], "main", given.signal),
    ];
    given.abort(new Error("gave up"));
    await first;
    for (const each of late) await assert.rejects(each, /gave up/);
  });
  assert.deepEqual(made, pushed, "the first one only");
  assert.equal((await push()).problem, undefined);
});
