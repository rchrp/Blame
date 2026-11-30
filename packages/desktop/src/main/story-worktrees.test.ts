import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test, { type TestContext } from "node:test";

// Main process sources import without extensions, as Vite resolves them.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".")) throw error;
      for (const candidate of [`${specifier}.ts`, `${specifier}/index.ts`])
        try {
          return next(candidate, context);
        } catch {}
      throw error;
    }
  },
});

// Real Git, in folders of the test: nothing here may reach a runtime VM or
// the person's own worktrees.
const scratch = await realpath(
  await mkdtemp(join(tmpdir(), "blame-story-worktrees-")),
);
process.env.LIMA_HOME = join(scratch, "lima");
process.env.BLAME_CLOUD_WORKTREE_ROOT = join(scratch, "worktrees");
const { createWorktree, removeGitWorktree } =
  await import("./story-worktrees.ts");
const { storyWorktreeLock } = await import("./workspaces/story-place.ts");

test.after(() => rm(scratch, { recursive: true, force: true }));

const storyId = "019a3f9c-2a1e-7b4d-9c1f-0a1b2c3d4e5f";
const otherStoryId = "019a3f9c-2b07-7e11-8a42-9f8e7d6c5b4a";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

async function project(t: TestContext, folder?: string) {
  const root =
    folder ?? (await realpath(await mkdtemp(join(scratch, "project-"))));
  await mkdir(root, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.com");
  await writeFile(join(root, "app.txt"), "app\n");
  await writeFile(join(root, "notes.txt"), "notes\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "project");
  return {
    root,
    async moveOn() {
      await writeFile(join(root, "app.txt"), "newer app\n");
      git(root, "commit", "-qam", "newer");
      return git(root, "rev-parse", "HEAD");
    },
    /** What the stories' starts made, and left, in this project. */
    branches: () =>
      git(root, "branch", "--format=%(refname:short)", "--list", "blame/*")
        .split("\n")
        .filter(Boolean),
    worktrees: () =>
      git(root, "worktree", "list", "--porcelain")
        .split("\n")
        .filter((line) => line.startsWith("worktree "))
        .map((line) => line.slice("worktree ".length))
        .filter((path) => path !== root),
  };
}

/** A story, and what it recorded of its tries. */
function story(root: string, title: string, id = storyId) {
  const record: {
    branch?: string | null;
    targetBranch?: string;
    worktree?: string | null;
  } = {};
  const start = () =>
    createWorktree({
      ...record,
      repositoryRoot: root,
      runtimeProfile: "vercel-compose",
      storyId: id,
      storyReference: "US-004",
      title,
    });
  return {
    record,
    rename(next: string) {
      title = next;
    },
    /** A try that failed before the story recorded its worktree. */
    startUnrecorded: start,
    /** A try that recorded its worktree, whatever became of it next. */
    async start() {
      const made = await start();
      record.branch = made.branch;
      record.worktree = made.worktree;
      return made;
    },
  };
}

function assertComplete(worktree: string, branch: string) {
  assert.equal(git(worktree, "branch", "--show-current"), branch);
  assert.equal(
    git(worktree, "status", "--porcelain", "--", ".", ":!.blame"),
    "",
  );
}

test("a story renamed between two tries keeps its branch and worktree", async (t) => {
  const { root, branches, worktrees } = await project(t);
  const tried = story(root, "Add login");
  const first = await tried.start();
  assert.equal(first.branch, "blame/story-US-004-add-login");
  assert.equal(basename(first.worktree), "story-US-004-add-login");
  for (const title of ["Sign in with a passkey", "Untitled user story", ""]) {
    tried.rename(title);
    assert.deepEqual(await tried.start(), first);
  }
  assert.deepEqual(branches(), [first.branch]);
  assert.deepEqual(worktrees(), [first.worktree]);
});

test("a try that recorded nothing is found again, renamed or not", async (t) => {
  const { root, branches, worktrees } = await project(t);
  const tried = story(root, "Add login");
  // The API did not answer, or Blame quit, between the worktree and its record.
  const first = await tried.startUnrecorded();
  assert.deepEqual(await tried.startUnrecorded(), first);
  tried.rename("Sign in with a passkey");
  assert.deepEqual(await tried.start(), first);
  assert.deepEqual(branches(), [first.branch]);
  assert.deepEqual(worktrees(), [first.worktree]);
});

test("a try stopped by its env files or a hook is finished by the next one", async (t) => {
  const { root, branches, worktrees } = await project(t);
  await writeFile(join(root, ".env"), "KEY=value\n");
  // What Blame keeps in the worktree needs a folder of that name.
  await writeFile(join(root, ".blame"), "not a folder\n");
  git(root, "add", ".blame");
  git(root, "commit", "-qm", "in the way");
  const tried = story(root, "Add login");
  await assert.rejects(tried.startUnrecorded());
  git(root, "rm", "-q", ".blame");
  git(root, "commit", "-qm", "no longer in the way");
  const hook = join(root, ".git", "hooks", "post-checkout");
  await writeFile(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const other = story(root, "Add login", otherStoryId);
  await assert.rejects(other.startUnrecorded());
  await rm(hook);
  const left = { branches: branches(), worktrees: worktrees() };
  assert.equal(left.worktrees.length, 2);
  tried.rename("Sign in with a passkey");
  other.rename("Sign in with a passkey");
  const made = [await tried.start(), await other.start()];
  assert.deepEqual(
    made.map(({ branch }) => branch),
    ["blame/story-US-004-add-login", "blame/story-US-004-add-login-7d6c5b4a"],
  );
  for (const { branch, worktree } of made) {
    assert.equal(git(worktree, "branch", "--show-current"), branch);
    assert.equal(
      git(worktree, "rev-parse", "HEAD"),
      git(root, "rev-parse", "main"),
    );
    assert.equal(await readFile(join(worktree, ".env"), "utf8"), "KEY=value\n");
  }
  assert.deepEqual({ branches: branches(), worktrees: worktrees() }, left);
});

test("a worktree Git could not fill leaves no branch behind", async (t) => {
  const { root, branches, worktrees } = await project(t);
  await writeFile(join(root, ".gitattributes"), "app.txt filter=large\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "large files");
  git(root, "config", "filter.large.clean", "cat");
  git(root, "config", "filter.large.required", "true");
  git(root, "config", "filter.large.smudge", "false");
  const tried = story(root, "Add login");
  await assert.rejects(tried.startUnrecorded());
  git(root, "config", "filter.large.smudge", "cat");
  tried.rename("Sign in with a passkey");
  const made = await tried.start();
  assertComplete(made.worktree, made.branch);
  assert.deepEqual(branches(), [made.branch]);
  assert.deepEqual(worktrees(), [made.worktree]);
});

test("a worktree whose files were lost is made again on its branch", async (t) => {
  const { root, branches, worktrees } = await project(t);
  const tried = story(root, "Add login");
  const first = await tried.start();
  git(first.worktree, "commit", "-q", "--allow-empty", "-m", "work");
  const work = git(first.worktree, "rev-parse", "HEAD");
  tried.rename("Sign in with a passkey");
  // Git still has it (the runtime VM's disk was lost, say).
  await rm(first.worktree, { recursive: true });
  assert.deepEqual(await tried.start(), first);
  assertComplete(first.worktree, first.branch);
  // Git no longer has it: its branch is all that is left.
  git(root, "worktree", "remove", "--force", "--force", first.worktree);
  assert.deepEqual(await tried.start(), first);
  assertComplete(first.worktree, first.branch);
  assert.equal(git(first.worktree, "rev-parse", "HEAD"), work);
  assert.deepEqual(branches(), [first.branch]);
  assert.deepEqual(worktrees(), [first.worktree]);
  assert.ok(existsSync(join(first.worktree, "app.txt")));
});

test("a story sent back or discarded starts again from the project's current code", async (t) => {
  const { root, moveOn } = await project(t);
  const tried = story(root, "Add login");
  const first = await tried.start();
  git(first.worktree, "commit", "-q", "--allow-empty", "-m", "work");
  const work = git(first.worktree, "rev-parse", "HEAD");
  const current = await moveOn();
  // What leaving In Progress or In Review does: its worktree, then its record.
  await removeGitWorktree(root, first.worktree, "cloud-mirror");
  Object.assign(tried.record, { branch: null, worktree: null });
  const again = await tried.start();
  assert.equal(again.branch, `${first.branch}-2c3d4e5f`);
  assert.equal(git(again.worktree, "rev-parse", "HEAD"), current);
  assert.equal(git(root, "rev-parse", first.branch), work);
});

test("a new story starts from its target branch's last commit, without uncommitted changes", async (t) => {
  const { root, moveOn } = await project(t);
  git(root, "branch", "release");
  const release = git(root, "rev-parse", "release");
  await moveOn();
  await writeFile(join(root, "notes.txt"), "uncommitted\n");
  const tried = story(root, "Add login");
  tried.record.targetBranch = "release";
  const made = await tried.start();
  assert.equal(made.targetBranch, "release");
  assert.equal(git(made.worktree, "rev-parse", "HEAD"), release);
  assertComplete(made.worktree, made.branch);
});

test("a try that recorded nothing goes on from the project's current code", async (t) => {
  const { root, branches, moveOn } = await project(t);
  const tried = story(root, "Add login");
  const first = await tried.startUnrecorded();
  const current = await moveOn();
  assert.deepEqual(await tried.startUnrecorded(), first);
  assert.equal(git(first.worktree, "rev-parse", "HEAD"), current);
  assert.equal(
    await readFile(join(first.worktree, "app.txt"), "utf8"),
    "newer app\n",
  );
  // Its folder lost, all the same.
  await rm(first.worktree, { recursive: true });
  const newest = git(root, "rev-parse", "HEAD");
  assert.deepEqual(await tried.start(), first);
  assert.equal(git(first.worktree, "rev-parse", "HEAD"), newest);
  assertComplete(first.worktree, first.branch);
  assert.deepEqual(branches(), [first.branch]);
});

// Windows has no `ps` (its runtime VM has one), and no groups of processes.
const posixOnly = { skip: process.platform === "win32" };

/** A try whose Git fills its worktree, until `finish` or `kill`. */
async function filling(t: TestContext, root: string) {
  await writeFile(join(root, ".gitattributes"), "notes.txt filter=slow\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "slow files");
  const go = join(root, ".git", "go");
  git(root, "config", "filter.slow.clean", "cat");
  git(
    root,
    "config",
    "filter.slow.smudge",
    // Not for ever: a try that does not wait for it would never end.
    `n=0; while [ ! -e "${go}" ]; do n=$((n+1)); [ $n -lt 200 ] || exit 1; sleep 0.05; done; cat`,
  );
  const branch = "blame/story-US-004-add-login";
  const worktree = join(
    process.env.BLAME_CLOUD_WORKTREE_ROOT!,
    basename(root),
    "story-US-004-add-login",
  );
  git(root, "branch", branch);
  const making = spawn(
    "git",
    [
      ...["worktree", "add", "--lock", "--reason"],
      ...[storyWorktreeLock(storyId), worktree, branch],
    ],
    { cwd: root, detached: true, stdio: "ignore" },
  );
  const ended = once(making, "exit");
  const finish = async () => {
    await writeFile(go, "");
    return ended;
  };
  t.after(() => finish().catch(() => undefined));
  while (!existsSync(join(worktree, "app.txt")))
    await new Promise((resolve) => setTimeout(resolve, 20));
  return {
    branch,
    worktree,
    finish,
    /** Git and all it started, as when Blame or the runtime VM is killed. */
    async kill() {
      process.kill(-making.pid!, "SIGKILL");
      await ended;
      await writeFile(go, "");
    },
  };
}

test(
  "a worktree Git was killed filling is made again in its place",
  posixOnly,
  async (t) => {
    const { root, branches, moveOn, worktrees } = await project(t);
    const first = await filling(t, root);
    await first.kill();
    // Not all its files, no index, and the lock of one: Git refuses to go on.
    const data = git(first.worktree, "rev-parse", "--absolute-git-dir");
    assert.ok(!existsSync(join(first.worktree, "notes.txt")));
    assert.ok(!existsSync(join(data, "index")));
    assert.ok(existsSync(join(data, "index.lock")));
    const current = await moveOn();
    const tried = story(root, "Sign in with a passkey");
    const next = await tried.start();
    assert.deepEqual(
      [next.branch, next.worktree],
      [first.branch, first.worktree],
    );
    assertComplete(next.worktree, next.branch);
    assert.equal(git(next.worktree, "rev-parse", "HEAD"), current);
    assert.equal(
      await readFile(join(next.worktree, "notes.txt"), "utf8"),
      "notes\n",
    );
    assert.deepEqual(branches(), [first.branch]);
    assert.deepEqual(worktrees(), [first.worktree]);
  },
);

test(
  "a worktree Git still fills is waited for, never made again",
  posixOnly,
  async (t) => {
    const { root, branches, worktrees } = await project(t);
    // A try Blame stopped waiting for, whose Git goes on.
    const first = await filling(t, root);
    const tried = story(root, "Sign in with a passkey");
    await assert.rejects(tried.start(), /Git is still making/);
    assert.deepEqual(worktrees(), [first.worktree]);
    assert.deepEqual(await first.finish(), [0, null]);
    const next = await tried.start();
    assert.deepEqual(
      [next.branch, next.worktree],
      [first.branch, first.worktree],
    );
    assertComplete(next.worktree, next.branch);
    assert.deepEqual(branches(), [first.branch]);
  },
);

// Sent back from another computer, a story has no record, but what it did
// may still be here.
for (const [what, work] of [
  [
    "a commit",
    async (worktree: string) => {
      git(worktree, "commit", "-q", "--allow-empty", "-m", "work");
    },
  ],
  [
    "a change",
    (worktree: string) => writeFile(join(worktree, "app.txt"), "work\n"),
  ],
  [
    "a staged change",
    async (worktree: string) => {
      git(worktree, "rm", "-q", "app.txt");
    },
  ],
  [
    "a new file",
    (worktree: string) => writeFile(join(worktree, "work.txt"), "work\n"),
  ],
  [
    "a repaired preview",
    async (worktree: string) => {
      await mkdir(join(worktree, ".blame", "initialization"));
      await writeFile(
        join(worktree, ".blame", "initialization", "preview-repair.json"),
        "{}",
      );
    },
  ],
  [
    "a new file, and no index",
    async (worktree: string) => {
      await writeFile(join(worktree, "work.txt"), "work\n");
      await rm(join(git(worktree, "rev-parse", "--absolute-git-dir"), "index"));
    },
  ],
] as const)
  test(`a worktree that holds ${what} is left as it is without a record`, async (t) => {
    const { root, moveOn, worktrees } = await project(t);
    const tried = story(root, "Add login");
    const first = await tried.startUnrecorded();
    await work(first.worktree);
    const state = () => [
      git(first.worktree, "rev-parse", "HEAD"),
      git(first.worktree, "status", "--porcelain", "--untracked-files=all"),
      git(root, "rev-parse", first.branch),
    ];
    const before = state();
    const current = await moveOn();
    const next = await tried.start();
    assert.equal(next.branch, `${first.branch}-2c3d4e5f`);
    assert.equal(git(next.worktree, "rev-parse", "HEAD"), current);
    assertComplete(next.worktree, next.branch);
    assert.deepEqual(state(), before);
    assert.deepEqual(worktrees().sort(), [first.worktree, next.worktree]);
    tried.rename("Sign in with a passkey");
    assert.deepEqual(await tried.start(), next);
  });

test("a recorded worktree that cannot be used is left as it is", async (t) => {
  const { root } = await project(t);
  const tried = story(root, "Add login");
  const loseIndex = async ({ worktree }: { worktree: string }) => {
    await writeFile(join(worktree, "app.txt"), "work\n");
    await rm(join(git(worktree, "rev-parse", "--absolute-git-dir"), "index"));
  };
  const first = await tried.start();
  await loseIndex(first);
  const second = await tried.start();
  assert.equal(second.branch, `${first.branch}-2c3d4e5f`);
  assertComplete(second.worktree, second.branch);
  // Both names its title gives are in use: it says which folder is in the way.
  await loseIndex(second);
  await assert.rejects(tried.start(), (error: Error) => {
    assert.match(error.message, /cannot be used for this story/);
    assert.ok(error.message.includes(second.worktree));
    return true;
  });
  tried.rename("Sign in with a passkey");
  const third = await tried.start();
  assertComplete(third.worktree, third.branch);
  // Nor is a folder Git no longer knows taken, or removed.
  await rm(join(root, ".git", "worktrees"), { recursive: true });
  await writeFile(join(third.worktree, "app.txt"), "work\n");
  tried.rename("Use a magic link");
  const fourth = await tried.start();
  assertComplete(fourth.worktree, fourth.branch);
  const made = [first, second, third, fourth];
  assert.equal(new Set(made.map(({ worktree }) => worktree)).size, 4);
  for (const { worktree } of [first, second, third])
    assert.equal(await readFile(join(worktree, "app.txt"), "utf8"), "work\n");
});

test("two stories never share a worktree", async (t) => {
  const { root, worktrees } = await project(t);
  const other = story(root, "Add login", otherStoryId);
  const theirs = await other.start();
  // Its agent gave its branch another name: nothing has the old one.
  git(theirs.worktree, "branch", "-m", "login");
  const tried = story(root, "Add login");
  const first = await tried.start();
  assert.notEqual(first.worktree, theirs.worktree);
  assertComplete(first.worktree, first.branch);
  assertComplete(theirs.worktree, "login");
  // Nor when its record says it is there (from another computer, say).
  const placed = story(
    root,
    "Add login",
    "019a3f9c-0000-7000-8000-00000000abcd",
  );
  Object.assign(placed.record, {
    branch: theirs.branch,
    worktree: theirs.worktree,
  });
  const own = await placed.start();
  assert.equal(own.branch, `${theirs.branch}-0000abcd`);
  assert.equal(new Set(worktrees()).size, 3);
  // Nor when both start at the same time: one of them is tried again.
  const left = story(root, "Sign in", otherStoryId);
  const right = story(root, "Sign in");
  const started = await Promise.allSettled([left.start(), right.start()]);
  const made = [];
  for (const [index, tried] of [left, right].entries())
    made.push(
      started[index]!.status === "fulfilled"
        ? started[index].value
        : await tried.start(),
    );
  assert.notEqual(made[0]!.worktree, made[1]!.worktree);
  for (const { branch, worktree } of made) assertComplete(worktree, branch);
});

for (const recorded of [true, false])
  test(`a folder another project took is not the story's any more, ${recorded ? "with" : "without"} a record`, async (t) => {
    const parent = await mkdtemp(join(scratch, "same-name-"));
    // Two projects whose folders have the same name share their worktrees'.
    const mine = await project(t, join(parent, "mine", basename(parent)));
    const other = await project(t, join(parent, "other", basename(parent)));
    const tried = story(mine.root, "Add login");
    const first = await (recorded ? tried.start() : tried.startUnrecorded());
    await rm(first.worktree, { recursive: true });
    const taker = story(other.root, "Add login", otherStoryId);
    const theirs = await taker.start();
    assert.equal(theirs.worktree, first.worktree);
    const head = git(theirs.worktree, "rev-parse", "HEAD");
    tried.rename("Sign in with a passkey");
    const next = await tried.start();
    assert.notEqual(next.worktree, theirs.worktree);
    const repository = (cwd: string) =>
      git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
    assert.equal(repository(next.worktree), join(mine.root, ".git"));
    assert.equal(repository(theirs.worktree), join(other.root, ".git"));
    assertComplete(theirs.worktree, theirs.branch);
    assert.equal(git(theirs.worktree, "rev-parse", "HEAD"), head);
  });

test("a worktree from before its lock named its story is kept when recorded", async (t) => {
  const { root, branches } = await project(t);
  const tried = story(root, "Add login");
  const first = await tried.start();
  git(root, "worktree", "unlock", first.worktree);
  git(
    root,
    ...["worktree", "lock", "--reason", "Managed by Blame", first.worktree],
  );
  await writeFile(join(first.worktree, "app.txt"), "work\n");
  tried.rename("Sign in with a passkey");
  assert.deepEqual(await tried.start(), first);
  assert.equal(
    await readFile(join(first.worktree, "app.txt"), "utf8"),
    "work\n",
  );
  assert.deepEqual(branches(), [first.branch]);
});

test("a record of Direct or of another computer names nothing here", async (t) => {
  const { root } = await project(t);
  // An earlier story's, from before the folder was added to Blame again.
  git(root, "branch", "blame/story-US-004-old");
  await writeFile(join(root, "app.txt"), "old story\n");
  git(root, "commit", "-qam", "current");
  for (const record of [
    { branch: "main", worktree: root },
    {
      branch: "blame/story-US-004-old",
      worktree: "/home/ubuntu/worktrees/project/story-US-004-old",
    },
    { branch: "blame/story-US-009-old", worktree: null },
    { branch: "blame/story-US-004-../../main", worktree: null },
  ]) {
    const tried = story(root, "Add login");
    Object.assign(tried.record, record);
    const made = await tried.start();
    assert.equal(made.branch, "blame/story-US-004-add-login");
    assert.equal(
      git(made.worktree, "rev-parse", "HEAD"),
      git(root, "rev-parse", "HEAD"),
    );
    await removeGitWorktree(root, made.worktree, "cloud-mirror");
    git(root, "branch", "-D", made.branch);
  }
  // With its title still, a name made unique elsewhere stays unique here.
  const moved = story(root, "Add login");
  Object.assign(moved.record, {
    branch: "blame/story-US-004-add-login-2c3d4e5f",
    worktree: "/home/ubuntu/worktrees/project/story-US-004-add-login-2c3d4e5f",
  });
  assert.equal(
    (await moved.start()).branch,
    "blame/story-US-004-add-login-2c3d4e5f",
  );
});
