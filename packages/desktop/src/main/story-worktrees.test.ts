import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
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
// A Git that fails when asked to, as a busy computer's may: once, or always.
const failing = join(scratch, "failing");
if (process.platform !== "win32") {
  const real = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
  process.env.BLAME_GIT_PATH = join(scratch, "git");
  await writeFile(
    process.env.BLAME_GIT_PATH,
    `#!/bin/sh
if [ -f "${failing}" ]; then
  case "$PWD|$*" in
    $(cat "${failing}"))
      [ -f "${failing}.always" ] || rm -f "${failing}"
      echo "fork: try again" >&2
      exit 1;;
  esac
fi
exec "${real}" "$@"
`,
    { mode: 0o755 },
  );
}
const { createWorktree, removeGitWorktree } =
  await import("./story-worktrees.ts");
const { findWorktree, linkFromFiles, linkScript, storyWorktreeLock } =
  await import("./workspaces/story-place.ts");
const { repairScript } = await import("./workspaces/story-worktree-repair.ts");

test.after(() => rm(scratch, { recursive: true, force: true }));

// Each run has its own: another one's Git would name the same stories. Their
// end is what names their branches.
const run = randomUUID().slice(0, -12);
const storyId = `${run}0a1b2c3d4e5f`;
const otherStoryId = `${run}9f8e7d6c5b4a`;
const thirdStoryId = `${run}00000000abcd`;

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

/** Each of a worktree's own files, and what is in it. */
async function filesOf(worktree: string) {
  const files: Record<string, string> = {};
  for (const entry of await readdir(worktree, {
    recursive: true,
    withFileTypes: true,
  })) {
    const path = join(entry.parentPath, entry.name);
    if (
      entry.isFile() &&
      entry.name !== ".git" &&
      !path.includes("/.blame/logs/")
    )
      files[path] = await readFile(path, "utf8");
  }
  return files;
}

/** Waits for something that should come at once: it never comes after that. */
async function until(check: () => boolean | Promise<boolean>) {
  for (const end = Date.now() + 15_000; !(await check());) {
    assert.ok(Date.now() < end, `It never came: ${check}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const dataOf = (worktree: string) =>
  git(worktree, "rev-parse", "--absolute-git-dir");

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
  await until(() => existsSync(join(worktree, "app.txt")));
  return {
    branch,
    worktree,
    finish,
    /** Git alone: what fills the worktree goes on. */
    async killGit() {
      making.kill("SIGKILL");
      await ended;
    },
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

test(
  "a worktree still filled once its Git was killed is waited for",
  posixOnly,
  async (t) => {
    const { root, branches, worktrees } = await project(t);
    const first = await filling(t, root);
    const tried = story(root, "Sign in with a passkey");
    await first.killGit();
    await assert.rejects(tried.start(), /Git is still making/);
    await first.finish();
    // The command Git ran goes on to the end, or left its worktree unfinished.
    let next: Awaited<ReturnType<typeof tried.start>> | undefined;
    for (let tries = 0; !next && tries < 100; tries += 1) {
      next = await tried.start().catch(() => undefined);
      if (!next) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.deepEqual(
      [next?.branch, next?.worktree],
      [first.branch, first.worktree],
    );
    assertComplete(first.worktree, first.branch);
    assert.deepEqual(branches(), [first.branch]);
    assert.deepEqual(worktrees(), [first.worktree]);
  },
);

test(
  "a worktree whose hook still runs is waited for, though it is filled",
  posixOnly,
  async (t) => {
    const { root, branches } = await project(t);
    const go = join(root, ".git", "go");
    const branch = "blame/story-US-004-add-login";
    const worktree = join(
      process.env.BLAME_CLOUD_WORKTREE_ROOT!,
      basename(root),
      "story-US-004-add-login",
    );
    // Installs the project's dependencies, say.
    await writeFile(
      join(root, ".git", "hooks", "post-checkout"),
      `#!/bin/sh
n=0; while [ ! -e "${go}" ]; do n=$((n+1)); [ $n -lt 200 ] || exit 1; sleep 0.05; done
`,
      { mode: 0o755 },
    );
    git(root, "branch", branch);
    const making = spawn(
      "git",
      [
        ...["worktree", "add", "--lock", "--reason"],
        ...[storyWorktreeLock(storyId), worktree, branch],
      ],
      { cwd: root, stdio: "ignore" },
    );
    const ended = once(making, "exit");
    t.after(async () => {
      await writeFile(go, "").catch(() => undefined);
      await ended;
    });
    const place = { mode: "cloud-mirror" as const, repositoryRoot: root };
    const ready = async () =>
      existsSync(join(worktree, ".git")) &&
      (await findWorktree({ ...place, worktree }))?.state === "ready";
    await until(ready);
    const tried = story(root, "Sign in with a passkey");
    await assert.rejects(tried.start(), /Git is still making/);
    await writeFile(go, "");
    assert.deepEqual(await ended, [0, null]);
    const next = await tried.start();
    assert.deepEqual([next.branch, next.worktree], [branch, worktree]);
    assert.deepEqual(branches(), [branch]);
  },
);

for (const recorded of [true, false])
  test(
    `the files Git was killed writing are written, ${recorded ? "with" : "without"} a record`,
    posixOnly,
    async (t) => {
      const { root, worktrees } = await project(t);
      await writeFile(join(root, "empty.txt"), "");
      await mkdir(join(root, "a folder"));
      await writeFile(join(root, "a folder", "it's [one].txt"), "one\n");
      git(root, "add", "-A");
      git(root, "commit", "-qm", "more files");
      const tried = story(root, "Add login");
      const first = await (recorded ? tried.start() : tried.startUnrecorded());
      const data = dataOf(first.worktree);
      await rm(join(data, "index"));
      await writeFile(join(data, "index.lock"), "");
      // Made, and not written yet.
      await writeFile(join(first.worktree, "app.txt"), "");
      await writeFile(join(first.worktree, "a folder", "it's [one].txt"), "");
      await rm(join(first.worktree, "notes.txt"));
      tried.rename("Sign in with a passkey");
      assert.deepEqual(await tried.start(), first);
      assertComplete(first.worktree, first.branch);
      assert.equal(
        await readFile(join(first.worktree, "app.txt"), "utf8"),
        "app\n",
      );
      assert.deepEqual(worktrees(), [first.worktree]);
    },
  );

test(
  "what fills another worktree never holds a story back",
  posixOnly,
  async (t) => {
    const { root } = await project(t);
    const tried = story(root, "Add login");
    const first = await tried.start();
    // Another project's, or one that never ends.
    const other = spawn(
      process.execPath,
      [
        ...["-e", "setTimeout(() => undefined, 60_000)"],
        "reset --hard --no-recurse-submodules",
      ],
      {
        env: { ...process.env, GIT_WORK_TREE: `${scratch}/another` },
        stdio: "ignore",
      },
    );
    const ended = once(other, "exit");
    t.after(async () => {
      other.kill("SIGKILL");
      await ended;
    });
    await once(other, "spawn");
    await rm(join(dataOf(first.worktree), "index"));
    tried.rename("Sign in with a passkey");
    assert.deepEqual(await tried.start(), first);
    assertComplete(first.worktree, first.branch);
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
    "a pushed commit",
    async (worktree: string) => {
      git(worktree, "commit", "-q", "--allow-empty", "-m", "work");
      git(worktree, "update-ref", "refs/remotes/origin/story", "HEAD");
    },
  ],
  [
    "a commit another branch has",
    async (worktree: string) => {
      git(worktree, "commit", "-q", "--allow-empty", "-m", "work");
      git(worktree, "branch", "elsewhere");
    },
  ],
  [
    "the removal of all its files",
    async (worktree: string) => {
      git(worktree, "rm", "-rq", ".");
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

for (const recorded of [true, false])
  test(`a worktree that lost its index keeps its files, ${recorded ? "with" : "without"} a record`, async (t) => {
    const { root } = await project(t);
    const tried = story(root, "Add login");
    const first = await (recorded ? tried.start() : tried.startUnrecorded());
    // Every name it has is its branch's: only what is in them says more.
    await rm(join(first.worktree, ".blame"), { recursive: true });
    await writeFile(join(first.worktree, "app.txt"), "work\n");
    const kept = await filesOf(first.worktree);
    await rm(join(dataOf(first.worktree), "index"));
    tried.rename("Sign in with a passkey");
    const next = await tried.start();
    // It goes on where its story worked, else leaves it alone.
    assert.equal(next.worktree === first.worktree, recorded);
    assert.deepEqual(
      { ...(await filesOf(first.worktree)), ...kept },
      await filesOf(first.worktree),
    );
    assert.equal(
      git(first.worktree, "status", "--porcelain", "--", ":!.blame"),
      "M app.txt",
    );
    if (!recorded) assertComplete(next.worktree, next.branch);
  });

for (const recorded of [true, false])
  test(`a worktree whose files are no longer in its index keeps them, ${recorded ? "with" : "without"} a record`, async (t) => {
    const { root } = await project(t);
    const tried = story(root, "Add login");
    const first = await (recorded ? tried.start() : tried.startUnrecorded());
    git(first.worktree, "clean", "-fdxq");
    await writeFile(join(first.worktree, "app.txt"), "work\n");
    git(first.worktree, "rm", "-rq", "--cached", ".");
    const status = () =>
      git(first.worktree, "status", "--porcelain", "--", ".", ":!.blame");
    const before = status();
    const next = await tried.start();
    assert.equal(next.worktree === first.worktree, recorded);
    assert.equal(status(), before);
    assert.equal(
      await readFile(join(first.worktree, "app.txt"), "utf8"),
      "work\n",
    );
  });

test("an unrecorded worktree with a new file, and no index, keeps it", async (t) => {
  const { root } = await project(t);
  const tried = story(root, "Add login");
  const first = await tried.startUnrecorded();
  await writeFile(join(first.worktree, "work.txt"), "work\n");
  const kept = await filesOf(first.worktree);
  await rm(join(dataOf(first.worktree), "index"));
  const next = await tried.start();
  assert.notEqual(next.worktree, first.worktree);
  assert.deepEqual(await filesOf(first.worktree), kept);
});

test("a worktree with no branch to speak of is kept when recorded", async (t) => {
  const { root } = await project(t);
  const tried = story(root, "Add login");
  const first = await tried.start();
  // On a branch with no commit yet, and nothing in its index.
  git(first.worktree, "checkout", "-q", "--orphan", "fresh");
  git(first.worktree, "rm", "-rqf", ".");
  tried.rename("Sign in with a passkey");
  assert.deepEqual(await tried.start(), first);
  assert.equal(git(first.worktree, "branch", "--show-current"), "fresh");
});

test("what was only in the index of a worktree whose folder is gone comes back with it", async (t) => {
  const { root, worktrees } = await project(t);
  const tried = story(root, "Add login");
  const first = await tried.start();
  await writeFile(join(first.worktree, "work.txt"), "work\n");
  git(first.worktree, "add", "work.txt");
  git(first.worktree, "checkout", "-q", "--detach");
  git(
    first.worktree,
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "on no branch",
    "--only",
  );
  const head = git(first.worktree, "rev-parse", "HEAD");
  await rm(first.worktree, { recursive: true });
  // What an earlier repair left when it was stopped.
  await mkdir(`${first.worktree}.blame-repair.99999999`);
  await writeFile(
    join(`${first.worktree}.blame-repair.99999999`, "app.txt"),
    "ap",
  );
  tried.rename("Sign in with a passkey");
  assert.deepEqual(await tried.start(), first);
  assert.equal(git(first.worktree, "rev-parse", "HEAD"), head);
  assert.equal(
    git(first.worktree, "status", "--porcelain", "--", ":!.blame"),
    "A  work.txt",
  );
  assert.equal(
    await readFile(join(first.worktree, "work.txt"), "utf8"),
    "work\n",
  );
  assert.deepEqual(worktrees(), [first.worktree]);
  assert.ok(!existsSync(`${first.worktree}.blame-repair.99999999`));
});

test("a worktree that could not be repaired is repaired by a later try", async (t) => {
  const { root, branches, worktrees } = await project(t);
  await writeFile(join(root, ".gitattributes"), "app.txt filter=large\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "large files");
  git(root, "config", "filter.large.clean", "cat");
  git(root, "config", "filter.large.required", "true");
  git(root, "config", "filter.large.smudge", "cat");
  for (const recorded of [false, true]) {
    const tried = story(root, "Add login");
    const first = await (recorded ? tried.start() : tried.startUnrecorded());
    await rm(first.worktree, { recursive: true });
    git(root, "config", "filter.large.smudge", "false");
    for (let tries = 0; tries < 2; tries += 1)
      await assert.rejects(tried.start(), (error: Error) => {
        // Without a record, another one is tried, which fails too.
        assert.match(
          error.message,
          recorded ? /could not be repaired/ : /smudge filter/,
        );
        // Not the script that failed, which says nothing to a person.
        assert.doesNotMatch(error.message, /set -e/);
        return true;
      });
    assert.ok(!existsSync(first.worktree));
    git(root, "config", "filter.large.smudge", "cat");
    tried.rename("Sign in with a passkey");
    const next = await tried.start();
    assert.deepEqual(
      [next.branch, next.worktree],
      [first.branch, first.worktree],
    );
    assertComplete(first.worktree, first.branch);
    assert.deepEqual(branches(), [first.branch]);
    assert.deepEqual(worktrees(), [first.worktree]);
  }
});

test("a folder that cannot be the story's worktree is left as it is", async (t) => {
  const { root } = await project(t);
  const tried = story(root, "Add login");
  const lose = async ({ worktree }: { worktree: string }) => {
    await writeFile(join(worktree, "app.txt"), "work\n");
    await rm(join(worktree, ".git"));
  };
  const first = await tried.start();
  await lose(first);
  const second = await tried.start();
  assert.equal(second.branch, `${first.branch}-2c3d4e5f`);
  assertComplete(second.worktree, second.branch);
  // Both names its title gives are in use: it says which folder is in the way.
  await lose(second);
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

test("a worktree that lost its link is never taken for the project it is in", async (t) => {
  const { root, moveOn } = await project(t);
  const outside = process.env.BLAME_CLOUD_WORKTREE_ROOT!;
  process.env.BLAME_CLOUD_WORKTREE_ROOT = join(root, "worktrees");
  t.after(() => {
    process.env.BLAME_CLOUD_WORKTREE_ROOT = outside;
  });
  await writeFile(join(root, ".git", "info", "exclude"), "worktrees/\n");
  // The project could be brought to the target's code: it is behind it.
  const current = git(root, "rev-parse", "HEAD");
  git(root, "checkout", "-qb", "release");
  await moveOn();
  git(root, "checkout", "-q", "main");
  for (const [number, link] of ["none", "an empty folder"].entries())
    for (const recorded of [true, false]) {
      const tried = story(root, `Add login ${number} ${recorded}`);
      tried.record.targetBranch = "release";
      const first = await (recorded ? tried.start() : tried.startUnrecorded());
      await rm(join(first.worktree, ".git"));
      if (link !== "none") await mkdir(join(first.worktree, ".git"));
      const next = await tried.start();
      assert.notEqual(next.worktree, first.worktree);
      assertComplete(next.worktree, next.branch);
      assert.equal(git(root, "branch", "--show-current"), "main");
      assert.equal(git(root, "rev-parse", "main"), current);
      assert.equal(git(root, "status", "--porcelain"), "");
      await removeGitWorktree(root, next.worktree, "cloud-mirror");
    }
});

// Files Git does not say are changed: one it ignores, an env file, and one it
// was told not to look at.
test("the project's current code never replaces a file of the worktree", async (t) => {
  const { root } = await project(t);
  for (const [name, hide] of [
    ["cache.db", "ignored"],
    [".env.test", "env"],
    ["notes.txt", "assumed"],
  ] as const) {
    const tried = story(root, `Keep ${name}`);
    const first = await tried.startUnrecorded();
    if (hide === "ignored")
      await writeFile(join(root, ".git", "info", "exclude"), "cache.db\n");
    if (hide === "assumed")
      git(first.worktree, "update-index", "--assume-unchanged", name);
    await writeFile(join(first.worktree, name), "work\n");
    await writeFile(join(root, name), "the project's\n");
    git(root, "add", "-f", name);
    git(root, "commit", "-qm", name);
    const current = git(root, "rev-parse", "HEAD");
    const next = await tried.start();
    assert.equal(
      await readFile(join(first.worktree, name), "utf8"),
      "work\n",
      hide,
    );
    assert.notEqual(next.worktree, first.worktree, hide);
    assert.equal(git(next.worktree, "rev-parse", "HEAD"), current);
  }
});

// As a power cut leaves it: Git never writes an empty index.
for (const recorded of [true, false])
  test(`a worktree with an empty index file gets its index back, ${recorded ? "with" : "without"} a record`, async (t) => {
    const { root } = await project(t);
    const tried = story(root, "Add login");
    const first = await (recorded ? tried.start() : tried.startUnrecorded());
    const data = dataOf(first.worktree);
    await writeFile(join(data, "index"), "");
    // What a repair killed as it read the branch leaves, by any name.
    await writeFile(join(data, "blame-index.99999999"), "");
    await writeFile(join(data, "blame-index.99999999.lock"), "");
    tried.rename("Sign in with a passkey");
    assert.deepEqual(await tried.start(), first);
    assertComplete(first.worktree, first.branch);
    assert.deepEqual(
      (await readdir(data)).filter((name) => name.startsWith("blame-")),
      [],
    );
  });

test("an unrecorded worktree Git cannot read never holds its story back", async (t) => {
  const { root } = await project(t);
  const tried = story(root, "Add login");
  const first = await tried.startUnrecorded();
  const index = join(dataOf(first.worktree), "index");
  await writeFile(index, "not an index");
  const next = await tried.start();
  assert.notEqual(next.worktree, first.worktree);
  assertComplete(next.worktree, next.branch);
  assert.equal(await readFile(index, "utf8"), "not an index");
});

test("a conflict survives the loss of its folder", async (t) => {
  const { root, moveOn } = await project(t);
  const tried = story(root, "Add login");
  const first = await tried.start();
  await writeFile(join(first.worktree, "app.txt"), "story\n");
  git(first.worktree, "commit", "-qam", "story");
  await moveOn();
  assert.throws(() => git(first.worktree, "merge", "main"));
  await rm(first.worktree, { recursive: true });
  tried.rename("Sign in with a passkey");
  assert.deepEqual(await tried.start(), first);
  assert.match(git(first.worktree, "status", "--porcelain"), /^UU app\.txt$/m);
  assert.equal(
    await readFile(join(first.worktree, "notes.txt"), "utf8"),
    "notes\n",
  );
});

// Its link leads nowhere, and nothing says the folder is not another's.
test("a story whose project was moved gets a new worktree, and keeps the old one's files", async (t) => {
  const parent = await mkdtemp(join(scratch, "moved-"));
  const before = join(parent, "before", basename(parent));
  await project(t, before);
  const tried = story(before, "Add login");
  const first = await tried.start();
  await writeFile(join(first.worktree, "app.txt"), "work\n");
  const kept = await filesOf(first.worktree);
  const link = await readFile(join(first.worktree, ".git"), "utf8");
  await rename(join(parent, "before"), join(parent, "after"));
  const moved = story(
    join(parent, "after", basename(parent)),
    "Sign in with a passkey",
  );
  Object.assign(moved.record, tried.record);
  const next = await moved.start();
  assert.notEqual(next.worktree, first.worktree);
  assertComplete(next.worktree, next.branch);
  assert.deepEqual(await filesOf(first.worktree), kept);
  assert.equal(await readFile(join(first.worktree, ".git"), "utf8"), link);
});

test("a folder another project took stays its own once that project is moved", async (t) => {
  const parent = await mkdtemp(join(scratch, "taken-"));
  const name = basename(parent);
  const mine = await project(t, join(parent, "mine", name));
  await project(t, join(parent, "other", name));
  const tried = story(mine.root, "Add login");
  const first = await tried.start();
  await rm(first.worktree, { recursive: true });
  const taker = story(join(parent, "other", name), "Add login", otherStoryId);
  const theirs = await taker.start();
  assert.equal(theirs.worktree, first.worktree);
  await writeFile(join(theirs.worktree, "app.txt"), "their work\n");
  const kept = await filesOf(theirs.worktree);
  const link = await readFile(join(theirs.worktree, ".git"), "utf8");
  await rename(join(parent, "other"), join(parent, "elsewhere"));
  tried.rename("Sign in with a passkey");
  const next = await tried.start();
  assert.notEqual(next.worktree, theirs.worktree);
  assert.deepEqual(await filesOf(theirs.worktree), kept);
  assert.equal(await readFile(join(theirs.worktree, ".git"), "utf8"), link);
});

test("an empty link to Git never holds a recorded story back", async (t) => {
  const { root } = await project(t);
  const tried = story(root, "Add login");
  const first = await tried.start();
  await writeFile(join(first.worktree, "app.txt"), "work\n");
  await writeFile(join(first.worktree, ".git"), "");
  const next = await tried.start();
  assert.notEqual(next.worktree, first.worktree);
  assertComplete(next.worktree, next.branch);
  assert.equal(
    await readFile(join(first.worktree, "app.txt"), "utf8"),
    "work\n",
  );
});

test(
  "a worktree that may not be looked at is waited for",
  // Root may look anywhere.
  { skip: process.platform === "win32" || process.getuid?.() === 0 },
  async (t) => {
    const { root, worktrees } = await project(t);
    const tried = story(root, "Add login");
    const first = await tried.start();
    await writeFile(join(first.worktree, "app.txt"), "work\n");
    tried.rename("Sign in with a passkey");
    // The folder itself, then the one it is in.
    for (const folder of [first.worktree, join(first.worktree, "..")]) {
      t.after(() => chmod(folder, 0o755).catch(() => undefined));
      await chmod(folder, 0o000);
      for (let tries = 0; tries < 2; tries += 1)
        await assert.rejects(tried.start());
      await chmod(folder, 0o755);
    }
    assert.deepEqual(await tried.start(), first);
    assert.deepEqual(worktrees(), [first.worktree]);
    assert.equal(
      await readFile(join(first.worktree, "app.txt"), "utf8"),
      "work\n",
    );
  },
);

// Windows itself has no `sh`: it reads the files.
test(
  "a folder's link to Git is told the same from its files",
  posixOnly,
  async () => {
    const parent = await mkdtemp(join(scratch, "links-"));
    const git = join(parent, "git");
    await mkdir(git);
    await writeFile(join(git, "file"), "");
    const cases: Array<[string, string, string | undefined]> = [
      ["no-link", "none", undefined],
      ["no-link", "empty", ""],
      ["no-link", "not a link", "something else\n"],
      ["no-link", "zeroes", "\0".repeat(40)],
      ["no-link", "lost", `gitdir: ${join(parent, "gone")}\n`],
      ["no-link", "through a file", `gitdir: ${join(git, "file", "gone")}\n`],
      ["linked", "absolute", `gitdir: ${git}\n`],
      ["linked", "relative", "gitdir: ../git\n"],
    ];
    const told = async (folder: string) => [
      execFileSync("sh", ["-c", linkScript, "sh", folder], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim(),
      await linkFromFiles(folder),
    ];
    for (const [link, name, content] of cases) {
      const folder = join(parent, name);
      await mkdir(folder);
      if (content !== undefined) await writeFile(join(folder, ".git"), content);
      assert.deepEqual(await told(folder), [link, link], name);
    }
    await mkdir(join(parent, "repository", ".git"), { recursive: true });
    assert.deepEqual(await told(join(parent, "repository")), [
      "linked",
      "linked",
    ]);
    assert.deepEqual(await told(join(parent, "missing")), [
      "no-folder",
      "no-folder",
    ]);
  },
);

test("a worktree with relative links is found again once its folder is gone", async (t) => {
  const { root, worktrees } = await project(t);
  git(root, "config", "worktree.useRelativePaths", "true");
  const tried = story(root, "Add login");
  const first = await tried.start();
  const link = await readFile(join(dataOf(first.worktree), "gitdir"), "utf8");
  if (!link.startsWith("..")) return t.skip("This Git has no relative links");
  git(first.worktree, "commit", "-q", "--allow-empty", "-m", "work");
  const work = git(first.worktree, "rev-parse", "HEAD");
  await rm(first.worktree, { recursive: true });
  tried.rename("Sign in with a passkey");
  assert.deepEqual(await tried.start(), first);
  assert.equal(git(first.worktree, "rev-parse", "HEAD"), work);
  assertComplete(first.worktree, first.branch);
  assert.deepEqual(worktrees(), [first.worktree]);
});

// In the runtime VM, a command that takes long is run again next to itself.
for (const lost of ["folder", "index", "folder and index"])
  test(
    `repairs that run at the same time leave a whole worktree, its ${lost} lost`,
    posixOnly,
    async (t) => {
      const { root } = await project(t);
      for (let file = 0; file < 150; file += 1)
        await writeFile(join(root, `file-${file}.txt`), `${file}\n`);
      git(root, "add", "-A");
      git(root, "commit", "-qm", "files");
      const tried = story(root, "Add login");
      const first = await tried.start();
      const data = dataOf(first.worktree);
      const place = {
        mode: "cloud-mirror" as const,
        repositoryRoot: root,
        worktree: first.worktree,
      };
      // The last round kills none: it removes what the others left.
      for (let round = 0; round < 13; round += 1) {
        if (lost !== "index") await rm(first.worktree, { recursive: true });
        else
          for (let file = 0; file < 150; file += 2)
            await rm(join(first.worktree, `file-${file}.txt`));
        if (lost !== "folder") {
          await rm(join(data, "index"));
          await writeFile(join(data, "index.lock"), "");
        }
        await Promise.all(
          [0, 1, 2].map(async (copy) => {
            await new Promise((resolve) =>
              setTimeout(resolve, copy * Math.random() * 40),
            );
            const repair = spawn(
              "sh",
              ["-c", repairScript, "repair", data, first.worktree],
              { stdio: "ignore" },
            );
            // As when Blame, or the runtime VM, is killed.
            const killed =
              round % 3 === 2 && copy === 0
                ? setTimeout(() => repair.kill("SIGKILL"), Math.random() * 60)
                : undefined;
            await once(repair, "exit");
            clearTimeout(killed);
          }),
        );
        // What counts as ready has all its files. If not, a try repairs it.
        if ((await findWorktree(place))?.state === "ready")
          assertComplete(first.worktree, first.branch);
        assert.deepEqual(await tried.start(), first);
        assertComplete(first.worktree, first.branch);
        assert.ok(!existsSync(join(data, "index.lock")));
      }
      const siblings = await readdir(join(first.worktree, ".."));
      assert.deepEqual(siblings, [basename(first.worktree)]);
    },
  );

test(
  "what a killed repair left running never replaces what is written since",
  posixOnly,
  async (t) => {
    const { root } = await project(t);
    const names = ["a", "b", "c", "d", "e", "f"].map((name) => `${name}.txt`);
    for (const name of names) await writeFile(join(root, name), `${name}\n`);
    await writeFile(join(root, ".gitattributes"), "a.txt filter=slow\n");
    git(root, "add", "-A");
    git(root, "commit", "-qm", "files");
    const tried = story(root, "Add login");
    const first = await tried.start();
    const data = dataOf(first.worktree);
    // Only the first one to write it waits.
    const [held, go] = ["held", "go"].map((name) => join(root, ".git", name));
    git(root, "config", "filter.slow.clean", "cat");
    git(
      root,
      "config",
      "filter.slow.smudge",
      `if mkdir "${held}" 2>/dev/null; then n=0; while [ ! -e "${go}" ]; do n=$((n+1)); [ $n -lt 200 ] || exit 1; sleep 0.05; done; fi; cat`,
    );
    await rm(join(data, "index"));
    for (const name of names) await writeFile(join(first.worktree, name), "");
    const repair = spawn(
      "sh",
      ["-c", repairScript, "repair", data, first.worktree],
      { detached: true, stdio: "ignore" },
    );
    const ended = once(repair, "exit");
    const running = () => {
      try {
        return process.kill(-repair.pid!, 0);
      } catch {
        return false;
      }
    };
    t.after(() => writeFile(go!, "").catch(() => undefined));
    await until(() => existsSync(held!));
    repair.kill("SIGKILL");
    await ended;
    assert.ok(running(), "what it ran goes on");
    assert.deepEqual(await tried.start(), first);
    for (const name of names)
      await writeFile(join(first.worktree, name), "work\n");
    await writeFile(go!, "");
    await until(() => !running());
    for (const name of names)
      assert.equal(
        await readFile(join(first.worktree, name), "utf8"),
        "work\n",
        name,
      );
  },
);

test(
  "a repair adds nothing to a folder another project took",
  posixOnly,
  async (t) => {
    const mine = await project(t);
    const other = await project(t);
    const first = await story(mine.root, "Add login").start();
    const theirs = await story(other.root, "Add login", otherStoryId).start();
    const data = dataOf(first.worktree);
    // It was this story's when the repair was asked for.
    await rm(join(data, "index"));
    await rm(join(theirs.worktree, "notes.txt"));
    const kept = await filesOf(theirs.worktree);
    const link = await readFile(join(theirs.worktree, ".git"), "utf8");
    const repair = spawn(
      "sh",
      ["-c", repairScript, "repair", data, theirs.worktree],
      { stdio: "ignore" },
    );
    const [code] = await once(repair, "exit");
    assert.notEqual(code, 0);
    assert.deepEqual(await filesOf(theirs.worktree), kept);
    assert.equal(await readFile(join(theirs.worktree, ".git"), "utf8"), link);
    assert.ok(!existsSync(join(data, "index")));
  },
);

test(
  "a repair fails when it cannot tell what is missing, and removes only its own",
  posixOnly,
  async (t) => {
    const { root } = await project(t);
    const first = await story(root, "Add login").start();
    const data = dataOf(first.worktree);
    await rm(first.worktree, { recursive: true });
    const notItsOwn = ["notes", "12x", "99999999.bak"].map(
      (end) => `${first.worktree}.blame-repair.${end}`,
    );
    for (const folder of notItsOwn) await mkdir(folder);
    // A `grep` killed as it runs, and no file written.
    const tools = await mkdtemp(join(scratch, "tools-"));
    await writeFile(join(tools, "grep"), "#!/bin/sh\nexit 137\n", {
      mode: 0o755,
    });
    await writeFile(
      join(tools, "git"),
      `#!/bin/sh
case "$*" in *checkout-index*) exit 1;; esac
exec "${process.env.BLAME_GIT_PATH}" "$@"
`,
      { mode: 0o755 },
    );
    const repair = spawn(
      "sh",
      ["-c", repairScript, "repair", data, first.worktree],
      {
        env: { ...process.env, PATH: `${tools}:${process.env.PATH}` },
        stdio: "ignore",
      },
    );
    const [code] = await once(repair, "exit");
    assert.notEqual(code, 0);
    assert.ok(!existsSync(first.worktree));
    for (const folder of notItsOwn) assert.ok(existsSync(folder), folder);
  },
);

test(
  "a recorded worktree is waited for, however often it cannot be read",
  { skip: process.platform === "win32" },
  async (t) => {
    const { root, branches, worktrees } = await project(t);
    t.after(async () => {
      await rm(failing, { force: true });
      await rm(`${failing}.always`, { force: true });
    });
    const tried = story(root, "Add login");
    const first = await tried.start();
    await writeFile(join(first.worktree, "app.txt"), "work\n");
    tried.rename("Sign in with a passkey");
    await writeFile(`${failing}.always`, "");
    for (const pattern of ["*|rev-parse --show-prefix*", "*|worktree list*"]) {
      await writeFile(failing, pattern);
      for (let tries = 0; tries < 3; tries += 1)
        await assert.rejects(tried.start(), /try again/);
    }
    await rm(`${failing}.always`);
    await rm(failing);
    assert.deepEqual(await tried.start(), first);
    assert.equal(
      await readFile(join(first.worktree, "app.txt"), "utf8"),
      "work\n",
    );
    assert.deepEqual(branches(), [first.branch]);
    assert.deepEqual(worktrees(), [first.worktree]);
  },
);

// A command that could not run says nothing: it must not cost a story the
// worktree it worked in, or give it another one.
for (const [command, pattern] of [
  ["the list of worktrees", "*|worktree list*"],
  ["where a worktree is", "*|rev-parse --show-prefix*"],
  ["whether a branch is there", "*|for-each-ref*"],
  ["what changed", "*status --porcelain*"],
  ["the fast-forward", "*merge --ff-only*"],
] as const)
  test(
    `one failure to read ${command} gives no story another worktree`,
    { skip: process.platform === "win32" },
    async (t) => {
      const { root, branches, worktrees } = await project(t);
      t.after(() => rm(failing, { force: true }));
      const recorded = story(root, "Add login");
      const first = await recorded.start();
      git(first.worktree, "commit", "-q", "--allow-empty", "-m", "work");
      await writeFile(join(first.worktree, "app.txt"), "work\n");
      const unrecorded = story(root, "Sign out", otherStoryId);
      const second = await unrecorded.startUnrecorded();
      const branchOnly = story(root, "Reset password", thirdStoryId);
      const third = await branchOnly.start();
      git(root, "worktree", "remove", "--force", "--force", third.worktree);
      const left = branches();
      for (const tried of [recorded, unrecorded, branchOnly])
        tried.rename("Another title");
      for (const [tried, made] of [
        [recorded, first],
        [branchOnly, third],
        [unrecorded, second],
      ] as const) {
        await writeFile(failing, pattern);
        // It fails, or goes on: the next one looks again.
        const next = await tried.start().catch(() => tried.start());
        await rm(failing, { force: true });
        assert.deepEqual(
          [next.branch, next.worktree],
          [made.branch, made.worktree],
        );
      }
      assert.equal(
        await readFile(join(first.worktree, "app.txt"), "utf8"),
        "work\n",
      );
      assert.deepEqual(branches(), left);
      assert.equal(worktrees().length, 3);
    },
  );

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
  const placed = story(root, "Add login", thirdStoryId);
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
