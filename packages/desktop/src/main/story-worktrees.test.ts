import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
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
  symlink,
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
// As a person's computer: there, some tools refuse bytes that are no text.
process.env.LANG ||= "en_US.UTF-8";
// A Git that fails when asked to, as a busy computer's may: once, or always.
const failing = join(scratch, "failing");
// What it does first the second time it lists the worktrees.
const onSecondList = join(scratch, "second-list");
// What it does first when it makes a story's branch.
const onNewBranch = join(scratch, "new-branch");
// One whose messages are translated, and that says which language it is asked.
const translated = join(scratch, "translated");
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
if [ -f "${onSecondList}" ] && [ "$1 $2" = "worktree list" ]; then
  if mkdir "${onSecondList}.first" 2>/dev/null; then :
  else . "${onSecondList}"; rm -f "${onSecondList}"; fi
fi
if [ -f "${onNewBranch}" ]; then
  case "$*" in "branch blame/"*) . "${onNewBranch}"; rm -f "${onNewBranch}";; esac
fi
if [ -f "${translated}" ]; then
  echo "$LANGUAGE" >> "${translated}"
  "${real}" "$@" 2>/dev/null || { echo "fatal : une erreur" >&2; exit 128; }
  exit
fi
exec "${real}" "$@"
`,
    { mode: 0o755 },
  );
}
const { createWorktree, removeGitWorktree } =
  await import("./story-worktrees.ts");
const {
  clearAnswer,
  commandsScript,
  findWorktree,
  linkScript,
  storyWorktreeLock,
} = await import("./workspaces/story-place.ts");
const { restoreScript } = await import("./workspaces/story-worktree-repair.ts");

test.after(() => rm(scratch, { recursive: true, force: true }));

// Each test has its own stories: what another one left running, as when it
// failed, would name the same ones. Their end is what names their branches.
let storyId = "";
let otherStoryId = "";
let thirdStoryId = "";
test.beforeEach(() => {
  const start = randomUUID().slice(0, -12);
  storyId = `${start}0a1b2c3d4e5f`;
  otherStoryId = `${start}9f8e7d6c5b4a`;
  thirdStoryId = `${start}00000000abcd`;
});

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

// Windows itself has no `sh`, and no groups of processes.
const posixOnly = { skip: process.platform === "win32" };
// Root may look anywhere.
const notRoot = {
  skip: process.platform === "win32" || process.getuid?.() === 0,
};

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
  const hook = join(root, ".git", "hooks", "post-checkout");
  // What Blame keeps in the worktree needs a folder of that name.
  await writeFile(hook, "#!/bin/sh\n: > .blame\n", { mode: 0o755 });
  const tried = story(root, "Add login");
  await assert.rejects(tried.startUnrecorded());
  const [stopped] = worktrees();
  await rm(join(stopped!, ".blame"));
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

test(
  "a worktree Git did not begin leaves nothing behind",
  posixOnly,
  async (t) => {
    const { root, branches, worktrees } = await project(t);
    t.after(() => rm(failing, { force: true }));
    const tried = story(root, "Add login");
    await writeFile(failing, "*|worktree add*");
    await assert.rejects(tried.startUnrecorded(), /try again/);
    assert.deepEqual([...branches(), ...worktrees()], []);
    const made = await tried.start();
    assert.equal(made.branch, "blame/story-US-004-add-login");
    assertComplete(made.worktree, made.branch);
  },
);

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

test("a try that recorded nothing starts from the project's current code", async (t) => {
  const { root, moveOn, worktrees } = await project(t);
  const tried = story(root, "Add login");
  const first = await tried.startUnrecorded();
  // Its folder lost, all the same.
  await rm(first.worktree, { recursive: true });
  tried.rename("Sign in with a passkey");
  assert.deepEqual(await tried.startUnrecorded(), first);
  assertComplete(first.worktree, first.branch);
  // It is never moved to it: the story gets another, which the next ones keep.
  const before = git(first.worktree, "rev-parse", "HEAD");
  tried.rename("Add login");
  const current = await moveOn();
  const next = await tried.startUnrecorded();
  assert.notEqual(next.worktree, first.worktree);
  assert.equal(git(next.worktree, "rev-parse", "HEAD"), current);
  assert.equal(git(first.worktree, "rev-parse", "HEAD"), before);
  tried.rename("Sign in with a passkey");
  for (let tries = 0; tries < 2; tries += 1)
    assert.deepEqual(await tried.start(), next);
  assert.deepEqual(worktrees().sort(), [first.worktree, next.worktree]);
});

// Git's fast-forward replaces a submodule's folder by what the current code
// has there, and deletes the work in it.
for (const kind of ["a submodule", "a repository put there"])
  test(
    `the work in ${kind} is kept when the project's current code has something else there`,
    posixOnly,
    async (t) => {
      const { root } = await project(t);
      const library = await project(t);
      const file = ["-c", "protocol.file.allow=always"];
      git(
        root,
        ...file,
        "submodule",
        "--quiet",
        "add",
        library.root,
        "library",
      );
      git(root, "commit", "-qm", "library");
      const tried = story(root, "Add login");
      const first = await tried.startUnrecorded();
      const inside = join(first.worktree, "library");
      if (kind === "a submodule")
        git(
          first.worktree,
          ...file,
          "submodule",
          "--quiet",
          "update",
          "--init",
        );
      else git(first.worktree, "clone", "-q", library.root, "library");
      await writeFile(
        join(git(inside, "rev-parse", "--absolute-git-dir"), "info", "exclude"),
        "*.db\n",
      ).catch(() => undefined);
      await writeFile(join(inside, ".gitignore"), "*.db\n.gitignore\n");
      await writeFile(join(inside, "work.db"), "work\n");
      assert.equal(
        git(first.worktree, "status", "--porcelain", "--", ".", ":!.blame"),
        "",
      );
      git(root, "rm", "-qf", "library");
      await symlink("app.txt", join(root, "library"));
      git(root, "add", "-A");
      git(root, "commit", "-qm", "a link there");
      const next = await tried.start();
      assert.equal(await readFile(join(inside, "work.db"), "utf8"), "work\n");
      assert.equal(git(inside, "log", "-1", "--format=%s"), "project");
      assert.notEqual(next.worktree, first.worktree);
      assertComplete(next.worktree, next.branch);
    },
  );

test("a project with a sparse checkout finds its unrecorded worktrees again", async (t) => {
  const { root, worktrees } = await project(t);
  for (const folder of ["in", "out"]) {
    await mkdir(join(root, folder));
    await writeFile(join(root, folder, "file.txt"), `${folder}\n`);
  }
  git(root, "add", "-A");
  git(root, "commit", "-qm", "folders");
  git(root, "sparse-checkout", "set", "in");
  const tried = story(root, "Add login");
  const first = await tried.startUnrecorded();
  assert.ok(!existsSync(join(first.worktree, "out")));
  for (const title of ["Add login", "Sign in with a passkey"]) {
    tried.rename(title);
    assert.deepEqual(await tried.startUnrecorded(), first);
  }
  // A change to one it does not leave out is still seen.
  git(first.worktree, "update-index", "--assume-unchanged", "app.txt");
  await writeFile(join(first.worktree, "app.txt"), "work\n");
  assert.notEqual((await tried.start()).worktree, first.worktree);
  assert.deepEqual(worktrees().length, 2);
});

/**
 * A try whose Git fills its worktree, until `finish`, `fail` or `kill`.
 * Without `named`, nothing that runs names its story.
 */
async function filling(t: TestContext, root: string, { named = true } = {}) {
  await writeFile(join(root, ".gitattributes"), "notes.txt filter=slow\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "slow files");
  const go = join(root, ".git", "go");
  git(root, "config", "filter.slow.clean", "cat");
  git(root, "config", "filter.slow.required", "true");
  git(
    root,
    "config",
    "filter.slow.smudge",
    // Only the first to write it waits, and not for ever: a try that does not
    // wait for it would never end.
    `if mkdir "${go}.held" 2>/dev/null; then n=0; while [ ! -e "${go}" ]; do n=$((n+1)); [ $n -lt 200 ] || exit 1; sleep 0.05; done; [ ! -s "${go}" ] || exit 1; fi; cat`,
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
      ...["worktree", "add"],
      ...(named ? ["--lock", "--reason", storyWorktreeLock(storyId)] : []),
      ...[worktree, branch],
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
  if (!named)
    await writeFile(
      join(dataOf(worktree), "locked"),
      storyWorktreeLock(storyId),
    );
  return {
    branch,
    worktree,
    finish,
    /** It cannot fill it: Git removes all it made of it. */
    async fail() {
      await writeFile(go, "fail");
      return ended;
    },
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
  "a worktree Git was killed filling is left as it is, and the story gets another",
  posixOnly,
  async (t) => {
    const { root, moveOn, worktrees } = await project(t);
    const first = await filling(t, root);
    await first.kill();
    const data = dataOf(first.worktree);
    assert.ok(!existsSync(join(first.worktree, "notes.txt")));
    assert.ok(!existsSync(join(data, "index")));
    assert.ok(existsSync(join(data, "index.lock")));
    const kept = await filesOf(first.worktree);
    const current = await moveOn();
    const tried = story(root, "Add login");
    const next = await tried.start();
    assert.equal(next.branch, `${first.branch}-2c3d4e5f`);
    assert.equal(git(next.worktree, "rev-parse", "HEAD"), current);
    assertComplete(next.worktree, next.branch);
    // Untouched, and said where a person looks: in the story's own log.
    assert.deepEqual(await filesOf(first.worktree), kept);
    assert.ok(!existsSync(join(data, "index")));
    assert.match(
      await readFile(
        join(next.worktree, ".blame", "logs", "setup.log"),
        "utf8",
      ),
      new RegExp(`is not used.*${first.worktree}\\]`, "u"),
    );
    // The next ones keep to it, recorded or not.
    tried.rename("Sign in with a passkey");
    assert.deepEqual(await tried.start(), next);
    assert.deepEqual(worktrees().sort(), [first.worktree, next.worktree]);
  },
);

// Nothing may say that Git still runs: a check that was wrong costs nothing.
for (const end of ["fills it", "cannot fill it, and removes it"] as const)
  test(
    `a worktree that a Git no one sees still fills is never used: it ${end}`,
    posixOnly,
    async (t) => {
      const { root } = await project(t);
      const first = await filling(t, root, { named: false });
      const tried = story(root, "Add login");
      const next = await tried.start();
      assert.notEqual(next.worktree, first.worktree);
      await writeFile(join(next.worktree, "work.txt"), "work\n");
      const [code] = await (end === "fills it" ? first.finish() : first.fail());
      assert.equal(code === 0, end === "fills it");
      assert.equal(existsSync(first.worktree), end === "fills it");
      assert.equal(
        await readFile(join(next.worktree, "work.txt"), "utf8"),
        "work\n",
      );
      tried.rename("Sign in with a passkey");
      assert.deepEqual(await tried.start(), next);
    },
  );

/** A folder with every tool there is, but for one of them. */
async function toolsWithout(missing: string) {
  const tools = await mkdtemp(join(scratch, "tools-"));
  for (const folder of ["/usr/bin", "/bin"])
    for (const name of await readdir(folder))
      if (name !== missing)
        await symlink(join(folder, name), join(tools, name)).catch(
          () => undefined,
        );
  return tools;
}

for (const [what, broken] of [
  ["there is none", (t: string) => toolsWithout(t)],
  [
    "it fails",
    async (name: string) => {
      const tools = await toolsWithout(name);
      const failed = join(tools, "failed");
      await writeFile(
        join(tools, name),
        `#!/bin/sh
if mkdir "${failed}" 2>/dev/null; then echo "fork: try again" >&2; exit 1; fi
exec /bin/ps "$@"
`,
        { mode: 0o755 },
      );
      return tools;
    },
  ],
] as const)
  test(
    `a worktree Git still fills is safe with \`ps\` as it is: ${what}`,
    posixOnly,
    async (t) => {
      const { root } = await project(t);
      const path = process.env.PATH;
      t.after(() => {
        process.env.PATH = path;
      });
      const first = await filling(t, root);
      const tried = story(root, "Add login");
      process.env.PATH = await broken("ps");
      // Linux says what runs without it.
      const told = existsSync("/proc/self");
      if (told || what === "it fails") {
        await assert.rejects(
          tried.start(),
          told ? /Git is still making/ : /could not be listed/,
        );
        await assert.rejects(tried.start(), /Git is still making/);
        assert.deepEqual(await first.finish(), [0, null]);
        const next = await tried.start();
        assert.equal(next.worktree, first.worktree);
        assertComplete(next.worktree, next.branch);
        return;
      }
      // With nothing to say it, the story still starts: somewhere else.
      const next = await tried.start();
      assert.notEqual(next.worktree, first.worktree);
      await writeFile(join(next.worktree, "work.txt"), "work\n");
      await first.fail();
      assert.ok(!existsSync(first.worktree));
      assert.equal(
        await readFile(join(next.worktree, "work.txt"), "utf8"),
        "work\n",
      );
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
  "what a killed Git left filling its worktree never meets the story",
  posixOnly,
  async (t) => {
    const { root } = await project(t);
    const first = await filling(t, root);
    const tried = story(root, "Sign in with a passkey");
    await first.killGit();
    const next = await tried.start();
    assert.notEqual(next.worktree, first.worktree);
    for (const name of ["app.txt", "notes.txt"])
      await writeFile(join(next.worktree, name), "work\n");
    await first.finish();
    await until(() => existsSync(join(dataOf(first.worktree), "index")));
    for (const name of ["app.txt", "notes.txt"])
      assert.equal(await readFile(join(next.worktree, name), "utf8"), "work\n");
    assert.deepEqual(await tried.start(), next);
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
  // Git's status says nothing of these two.
  [
    "a change to a file Git assumes unchanged",
    async (worktree: string) => {
      git(worktree, "update-index", "--assume-unchanged", "notes.txt");
      await writeFile(join(worktree, "notes.txt"), "work\n");
    },
  ],
  [
    "a change to a file Git skips",
    async (worktree: string) => {
      git(worktree, "update-index", "--skip-worktree", "notes.txt");
      await writeFile(join(worktree, "notes.txt"), "work\n");
    },
  ],
  [
    "a bisection",
    async (worktree: string) => {
      git(worktree, "bisect", "start");
    },
  ],
  [
    "a merge to commit",
    async (worktree: string) => {
      git(worktree, "commit", "-q", "--allow-empty", "-m", "work");
      const work = git(worktree, "rev-parse", "HEAD");
      git(worktree, "reset", "-q", "--hard", "HEAD~");
      git(worktree, "merge", "-q", "--no-ff", "--no-commit", work);
    },
  ],
  [
    "a rebase to go on with",
    async (worktree: string) => {
      git(worktree, "commit", "-q", "--allow-empty", "-m", "work");
      git(worktree, "rebase", "-q", "--exec", "false || exit 1", "HEAD~");
    },
  ],
  [
    "patches to go on with",
    async (worktree: string) => {
      const patch = join(scratch, "work.patch");
      await writeFile(
        patch,
        `From 0000000000000000000000000000000000000000 Mon Sep 17 00:00:00 2001
From: Test <test@example.com>
Date: Mon, 1 Dec 2026 00:00:00 +0000
Subject: [PATCH] work

---
diff --git a/missing.txt b/missing.txt
index 1234567..7654321 100644
--- a/missing.txt
+++ b/missing.txt
@@ -1 +1 @@
-before
+after
`,
      );
      git(worktree, "am", "-q", patch);
    },
  ],
] as const)
  test(`a worktree that holds ${what} is left as it is without a record`, async (t) => {
    const { root, worktrees } = await project(t);
    const tried = story(root, "Add login");
    const first = await tried.startUnrecorded();
    // A rebase and patches stop on a failure, as they are meant to.
    await (async () => work(first.worktree))().catch(() => undefined);
    const state = async () => [
      git(first.worktree, "rev-parse", "HEAD"),
      git(first.worktree, "status", "--porcelain", "--untracked-files=all"),
      git(root, "rev-parse", first.branch),
      await filesOf(first.worktree),
      (await readdir(dataOf(first.worktree))).sort(),
    ];
    const before = await state();
    // The project is as it was: only what is there can keep it.
    const current = git(root, "rev-parse", "main");
    const next = await tried.start();
    assert.equal(next.branch, `${first.branch}-2c3d4e5f`);
    assert.equal(git(next.worktree, "rev-parse", "HEAD"), current);
    assertComplete(next.worktree, next.branch);
    assert.deepEqual(await state(), before);
    assert.deepEqual(worktrees().sort(), [first.worktree, next.worktree]);
    tried.rename("Sign in with a passkey");
    assert.deepEqual(await tried.start(), next);
  });

test("a worktree with work only in a submodule is left as it is without a record", async (t) => {
  const { root } = await project(t);
  const library = await project(t);
  const file = ["-c", "protocol.file.allow=always"];
  git(root, ...file, "submodule", "--quiet", "add", library.root, "library");
  // Git's status then says nothing of what is done in it.
  git(
    root,
    ...["config", "-f", ".gitmodules", "submodule.library.ignore", "all"],
  );
  git(root, "add", "-A");
  git(root, "commit", "-qm", "library");
  const tried = story(root, "Add login");
  const first = await tried.startUnrecorded();
  git(first.worktree, ...file, "submodule", "--quiet", "update", "--init");
  const inside = join(first.worktree, "library");
  await writeFile(join(inside, "work.txt"), "work\n");
  assert.equal(
    git(first.worktree, "status", "--porcelain", "--", ".", ":!.blame"),
    "",
  );
  const next = await tried.start();
  assert.notEqual(next.worktree, first.worktree);
  assert.equal(await readFile(join(inside, "work.txt"), "utf8"), "work\n");
});

// A power cut, or a Git that was killed. Nothing is repaired in place: each
// story gets another worktree, and the damaged one keeps all it has.
const damages: Array<
  [string, (worktree: string, data: string) => Promise<unknown>]
> = [
  ["no index", (_, data) => rm(join(data, "index"))],
  ["an empty index", (_, data) => writeFile(join(data, "index"), "")],
  ["no HEAD", (_, data) => rm(join(data, "HEAD"))],
  ["an empty HEAD", (_, data) => writeFile(join(data, "HEAD"), "")],
  [
    "a HEAD of zeroes",
    (_, data) => writeFile(join(data, "HEAD"), "\0".repeat(41)),
  ],
  [
    "a HEAD of bytes that are no text",
    (_, data) =>
      writeFile(join(data, "HEAD"), Buffer.from([0xff, 0xfe, 0x0a, 0xc3])),
  ],
  [
    "a .git of bytes that are no text",
    (worktree) =>
      writeFile(join(worktree, ".git"), Buffer.from([0xff, 0xfe, 0x0a, 0xc3])),
  ],
  ["no commondir", (_, data) => rm(join(data, "commondir"))],
  [
    "a commondir that leads nowhere",
    (_, data) => writeFile(join(data, "commondir"), "../../gone\n"),
  ],
  ["no .git", (worktree) => rm(join(worktree, ".git"))],
  ["an empty .git", (worktree) => writeFile(join(worktree, ".git"), "")],
  [
    "an empty .git folder",
    async (worktree) => {
      await rm(join(worktree, ".git"));
      await mkdir(join(worktree, ".git"));
    },
  ],
  [
    "a .git folder Git cannot use",
    async (worktree) => {
      await rm(join(worktree, ".git"));
      await mkdir(join(worktree, ".git"));
      await writeFile(join(worktree, ".git", "config"), "");
    },
  ],
];
for (const recorded of [true, false])
  for (const [what, damage] of damages)
    test(
      `a worktree with ${what} never holds its story back, ${recorded ? "with" : "without"} a record`,
      posixOnly,
      async (t) => {
        const { root } = await project(t);
        const tried = story(root, "Add login");
        const first = await (recorded
          ? tried.start()
          : tried.startUnrecorded());
        const data = dataOf(first.worktree);
        if (recorded)
          git(first.worktree, "commit", "-q", "--allow-empty", "-m", "work");
        const start = git(first.worktree, "rev-parse", "HEAD");
        await writeFile(join(first.worktree, "app.txt"), "work\n");
        await writeFile(join(first.worktree, "new.txt"), "work\n");
        await damage(first.worktree, data);
        const state = async () => [
          await filesOf(first.worktree),
          (await readdir(data)).sort(),
          git(root, "rev-parse", first.branch),
        ];
        const before = await state();
        const second = await tried.startUnrecorded();
        assert.equal(second.branch, `${first.branch}-2c3d4e5f`);
        assertComplete(second.worktree, second.branch);
        // Its other name is damaged in turn, and it has no record of it.
        await damage(second.worktree, dataOf(second.worktree));
        const third = await tried.start();
        assert.equal(third.branch, `${first.branch}-2c3d4e5f-2`);
        assertComplete(third.worktree, third.branch);
        // Its commits came along each time.
        for (const { worktree } of [second, third])
          assert.equal(
            git(
              root,
              "rev-parse",
              basename(worktree).replace(/^story/, "blame/story"),
            ),
            start,
          );
        assert.deepEqual(await state(), before);
        tried.rename("Sign in with a passkey");
        assert.deepEqual(await tried.start(), third);
      },
    );

for (const what of [
  "no index",
  "a HEAD of zeroes",
  "an index of zeroes",
  "an index of something else",
  "a file of its index that Git no longer has",
])
  test(
    `a worktree with no folder and ${what} never holds its story back`,
    posixOnly,
    async (t) => {
      const { root } = await project(t);
      const tried = story(root, "Add login");
      const first = await tried.start();
      git(first.worktree, "commit", "-q", "--allow-empty", "-m", "work");
      const work = git(first.worktree, "rev-parse", "HEAD");
      const data = dataOf(first.worktree);
      await writeFile(join(first.worktree, "new.txt"), `${randomUUID()}\n`);
      git(first.worktree, "add", "new.txt");
      await rm(first.worktree, { recursive: true });
      const index = await readFile(join(data, "index"));
      if (what === "a file of its index that Git no longer has") {
        const object = git(root, `--git-dir=${data}`, "rev-parse", ":new.txt");
        await rm(join(root, ".git/objects", object.slice(0, 2)), {
          recursive: true,
        });
      } else if (what === "an index of zeroes")
        await writeFile(join(data, "index"), Buffer.alloc(index.length));
      else if (what === "an index of something else")
        await writeFile(join(data, "index"), "something else\n".repeat(9));
      else
        await damages.find(([name]) => name === what)![1](first.worktree, data);
      const kept = (await readdir(data)).sort();
      const next = await tried.start();
      assert.notEqual(next.worktree, first.worktree);
      assertComplete(next.worktree, next.branch);
      assert.equal(git(next.worktree, "rev-parse", "HEAD"), work);
      assert.ok(!existsSync(first.worktree));
      assert.deepEqual((await readdir(data)).sort(), kept);
      assert.equal(git(root, "rev-parse", first.branch), work);
    },
  );

test("a story whose worktrees are all damaged says where they are, and makes no more", async (t) => {
  const { root, branches, worktrees } = await project(t);
  const tried = story(root, "Add login");
  for (let made = 0; made < 5; made += 1)
    await rm(join((await tried.start()).worktree, ".git"));
  const left = { branches: branches(), worktrees: worktrees() };
  assert.equal(left.worktrees.length, 5);
  await assert.rejects(tried.start(), (error: Error) => {
    for (const path of left.worktrees) assert.ok(error.message.includes(path));
    return true;
  });
  assert.deepEqual({ branches: branches(), worktrees: worktrees() }, left);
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
});

test("a worktree that could not be restored is by a later try", async (t) => {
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
        // Another one is tried, which fails too.
        assert.match(error.message, /smudge filter/);
        // Not the script that failed, which says nothing to a person.
        assert.doesNotMatch(error.message, /set -e/);
        return true;
      });
    // Nothing is left of what it tried.
    assert.deepEqual(await readdir(join(first.worktree, "..")), []);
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

for (const recorded of [false, true])
  for (const [what, fail] of [
    [
      "its files cannot be written",
      async (root: string) => {
        const once = join(root, ".git", "failed-once");
        const smudge = `mkdir "${once}" 2>/dev/null && exit 1; cat`;
        git(root, "config", "filter.large.smudge", smudge);
      },
    ],
    [
      "it cannot be read once it is back",
      () => writeFile(failing, "*|rev-parse --show-prefix*"),
    ],
  ] as const)
    test(
      `a worktree is restored though, once, ${what}, ${recorded ? "with" : "without"} a record`,
      posixOnly,
      async (t) => {
        const { root, branches, worktrees } = await project(t);
        t.after(() => rm(failing, { force: true }));
        await writeFile(join(root, ".gitattributes"), "app.txt filter=large\n");
        git(root, "add", "-A");
        git(root, "commit", "-qm", "large files");
        git(root, "config", "filter.large.clean", "cat");
        git(root, "config", "filter.large.required", "true");
        git(root, "config", "filter.large.smudge", "cat");
        const tried = story(root, "Add login");
        const first = await (recorded
          ? tried.start()
          : tried.startUnrecorded());
        await rm(first.worktree, { recursive: true });
        tried.rename("Sign in with a passkey");
        await fail(root);
        assert.deepEqual(await tried.start(), first);
        assert.ok(!existsSync(failing), "it failed");
        assertComplete(first.worktree, first.branch);
        assert.deepEqual(branches(), [first.branch]);
        assert.deepEqual(worktrees(), [first.worktree]);
      },
    );

for (const renamed of [false, true])
  test(`a folder Git no longer knows is left as it is, and said, ${renamed ? "renamed" : "with its title"}`, async (t) => {
    const { root } = await project(t);
    const tried = story(root, "Add login");
    const first = await tried.start();
    git(first.worktree, "commit", "-q", "--allow-empty", "-m", "work");
    const work = git(first.worktree, "rev-parse", "HEAD");
    await writeFile(join(first.worktree, "app.txt"), "work\n");
    // As when the project is cloned again: its worktrees' folders stay.
    await rm(join(root, ".git", "worktrees"), { recursive: true });
    if (renamed) tried.rename("Sign in with a passkey");
    const second = await tried.start();
    assert.notEqual(second.worktree, first.worktree);
    assertComplete(second.worktree, second.branch);
    assert.equal(
      await readFile(join(first.worktree, "app.txt"), "utf8"),
      "work\n",
    );
    assert.equal(git(root, "rev-parse", first.branch), work);
    assert.equal(git(second.worktree, "rev-parse", "HEAD"), work);
    const said = await readFile(
      join(second.worktree, ".blame", "logs", "setup.log"),
      "utf8",
    );
    assert.ok(said.includes(`${first.worktree} (branch ${first.branch})`));
    tried.rename("Use a magic link");
    assert.deepEqual(await tried.start(), second);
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
  const links = ["none", "an empty folder", "one Git passes over"];
  for (const [number, link] of links.entries())
    for (const recorded of [true, false]) {
      const tried = story(root, `Add login ${number} ${recorded}`);
      tried.record.targetBranch = "release";
      const first = await (recorded ? tried.start() : tried.startUnrecorded());
      if (!first.worktree.startsWith(`${root}/`))
        return t.skip("The worktrees of this mode are somewhere else");
      await rm(join(first.worktree, ".git"));
      if (link !== "none") await mkdir(join(first.worktree, ".git"));
      if (link === "one Git passes over") {
        // Without its refs, Git goes on to the project around it.
        await mkdir(join(first.worktree, ".git", "objects"));
        await writeFile(
          join(first.worktree, ".git", "HEAD"),
          "ref: refs/heads/main\n",
        );
        assert.equal(
          git(first.worktree, "rev-parse", "--absolute-git-dir"),
          join(root, ".git"),
        );
      }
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
for (const [what, file] of [
  ["an index", "index"],
  ["settings", "config.worktree"],
])
  test(`unrecorded worktrees with ${what} Git cannot read never hold their story back`, async (t) => {
    const { root } = await project(t);
    // Each worktree may then have settings of its own.
    git(root, "config", "extensions.worktreeConfig", "true");
    const tried = story(root, "Add login");
    const made = [await tried.startUnrecorded()];
    for (let copy = 0; copy < 2; copy += 1) {
      const unreadable = join(dataOf(made.at(-1)!.worktree), file!);
      await writeFile(unreadable, "not one");
      const next = await tried.startUnrecorded();
      assert.ok(!made.some(({ worktree }) => worktree === next.worktree));
      assertComplete(next.worktree, next.branch);
      assert.equal(await readFile(unreadable, "utf8"), "not one");
      made.push(next);
    }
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
  git(first.worktree, "commit", "-q", "--allow-empty", "-m", "work");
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
  assert.equal(git(next.worktree, "log", "-1", "--format=%s"), "work");
  assert.deepEqual(await filesOf(first.worktree), kept);
  assert.equal(await readFile(join(first.worktree, ".git"), "utf8"), link);
});

for (const [what, stop] of [
  // Blame was stopped, or it never got the answer of the runtime VM.
  ["made its folder", (worktree: string) => mkdir(worktree)],
  [
    "began to fill it",
    async (worktree: string, root: string, branch: string) => {
      git(root, "worktree", "add", "-q", worktree, branch);
      await rm(join(dataOf(worktree), "index"));
    },
  ],
] as const)
  test(
    `a story keeps its commits when one that made its worktree again only ${what}`,
    posixOnly,
    async (t) => {
      const { root, moveOn } = await project(t);
      const tried = story(root, "Add login");
      const first = await tried.start();
      git(first.worktree, "commit", "-q", "--allow-empty", "-m", "work");
      const work = git(first.worktree, "rev-parse", "HEAD");
      git(root, "worktree", "remove", "--force", "--force", first.worktree);
      await stop(first.worktree, root, first.branch);
      await moveOn();
      const left = await readdir(first.worktree);
      // A try that stopped before its story recorded it, then one that did.
      const next = await tried.startUnrecorded();
      assert.notEqual(next.worktree, first.worktree);
      tried.rename("Sign in with a passkey");
      for (let tries = 0; tries < 2; tries += 1) {
        assert.deepEqual(await tried.start(), next);
        assert.equal(git(next.worktree, "rev-parse", "HEAD"), work);
        assertComplete(next.worktree, next.branch);
      }
      assert.deepEqual(await readdir(first.worktree), left);
      assert.equal(git(root, "rev-parse", first.branch), work);
    },
  );

test(
  "a story that moves starts from its commits, not on what has its other names",
  posixOnly,
  async (t) => {
    const { root, moveOn } = await project(t);
    const tried = story(root, "Add login");
    const first = await tried.start();
    git(first.worktree, "commit", "-q", "--allow-empty", "-m", "work");
    const work = git(first.worktree, "rev-parse", "HEAD");
    const own = `${first.branch}-2c3d4e5f`;
    const folder = (branch: string) =>
      join(first.worktree, "..", basename(branch));
    // Both are from before: a worktree that Git can use, then a branch alone.
    git(root, "worktree", "add", "-q", "-b", own, folder(own), "main");
    git(root, "branch", `${own}-2`, "main");
    // This one is where a try stopped, once its branch was made.
    git(root, "branch", `${own}-3`, first.branch);
    await moveOn();
    await rm(join(first.worktree, ".git"));
    const next = await tried.start();
    assert.equal(next.branch, `${own}-3`);
    assert.equal(git(next.worktree, "rev-parse", "HEAD"), work);
    assertComplete(next.worktree, next.branch);
  },
);

test(
  "a story never starts from another story's branch, though it recorded it",
  posixOnly,
  async (t) => {
    const { root } = await project(t);
    const theirs = await story(root, "Add login", otherStoryId).start();
    git(theirs.worktree, "commit", "-q", "--allow-empty", "-m", "their work");
    const tried = story(root, "Add login");
    Object.assign(tried.record, theirs);
    for (const damaged of [false, true]) {
      if (damaged) await rm(join(theirs.worktree, ".git"));
      const made = await tried.startUnrecorded();
      assert.notEqual(made.branch, theirs.branch);
      assert.equal(
        git(made.worktree, "rev-parse", "HEAD"),
        git(root, "rev-parse", "main"),
      );
    }
  },
);

test(
  "a story says where its earlier worktree is, though the try that left it failed",
  posixOnly,
  async (t) => {
    const { root } = await project(t);
    const tried = story(root, "Add login");
    const first = await tried.start();
    await writeFile(join(first.worktree, "app.txt"), "work\n");
    await rm(join(first.worktree, ".git"));
    const hook = join(root, ".git", "hooks", "post-checkout");
    await writeFile(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await assert.rejects(tried.start());
    // Until its story records the new one, each try says it, whatever fails next.
    await writeFile(hook, "#!/bin/sh\n", { mode: 0o755 });
    const said = async (worktree: string) =>
      (
        await readFile(join(worktree, ".blame", "logs", "setup.log"), "utf8")
      ).split(`It stays as it was, in ${first.worktree}`).length - 1;
    for (const times of [1, 2]) {
      const next = await tried.startUnrecorded();
      assert.notEqual(next.worktree, first.worktree);
      assert.equal(await said(next.worktree), times);
    }
    const next = await tried.start();
    await tried.start();
    assert.equal(await said(next.worktree), 3);
    // It says nothing of itself.
    const log = join(next.worktree, ".blame", "logs", "setup.log");
    assert.ok(!(await readFile(log, "utf8")).includes(`in ${next.worktree}\n`));
  },
);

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

test(
  "a worktree that may not be looked at is waited for",
  notRoot,
  async (t) => {
    const { root, worktrees } = await project(t);
    const tried = story(root, "Add login");
    const first = await tried.start();
    await writeFile(join(first.worktree, "app.txt"), "work\n");
    tried.rename("Sign in with a passkey");
    // The folder itself, the one it is in, then its index.
    for (const path of [
      first.worktree,
      join(first.worktree, ".."),
      join(dataOf(first.worktree), "index"),
    ]) {
      t.after(() => chmod(path, 0o755).catch(() => undefined));
      await chmod(path, 0o000);
      for (let tries = 0; tries < 2; tries += 1)
        await assert.rejects(tried.start());
      await chmod(path, 0o755);
    }
    assert.deepEqual(await tried.start(), first);
    assert.deepEqual(worktrees(), [first.worktree]);
    assert.equal(
      await readFile(join(first.worktree, "app.txt"), "utf8"),
      "work\n",
    );
  },
);

test("a folder is gone only from where one may look", notRoot, async (t) => {
  const parent = join(await mkdtemp(join(scratch, "looks-")), "parent");
  await mkdir(join(parent, "folder"), { recursive: true });
  t.after(() => chmod(parent, 0o755));
  const told = (name: string) =>
    execFileSync("sh", ["-c", linkScript, "sh", join(parent, name)], {
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  // Closed, then one whose names alone can be read.
  for (const mode of [0o000, 0o400]) {
    await chmod(parent, mode);
    for (const name of ["folder", "folder/inside"])
      assert.throws(() => told(name), `${name}, ${mode}`);
  }
  // One whose names alone cannot.
  await chmod(parent, 0o100);
  assert.equal(told("folder"), "no-link");
  assert.equal(told("missing"), "no-folder");
  assert.equal(told("missing/inside"), "no-folder");
});

test("a command that fails twice says no, if others work in between", async () => {
  const fails = () => Promise.reject(new Error("it fails"));
  assert.equal(await clearAnswer(fails, async () => undefined), undefined);
  await assert.rejects(
    clearAnswer(fails, () => Promise.reject(new Error("so do others"))),
    /so do others/,
  );
});

test(
  "a folder's link leads to what Git needs, or to nothing",
  posixOnly,
  async () => {
    const parent = await mkdtemp(join(scratch, "links-"));
    /** What Git keeps of a worktree, as these files are in it. */
    const kept = async (name: string, files: Record<string, string>) => {
      await mkdir(join(parent, name));
      for (const [file, content] of Object.entries(files))
        await writeFile(join(parent, name, file), content);
      return `gitdir: ${join(parent, name)}\n`;
    };
    const commit = "0123456789abcdef0123456789abcdef01234567";
    const branch = "ref: refs/heads/main\n";
    await mkdir(join(parent, "store", "objects"), { recursive: true });
    const commondir = "../store\n";
    const whole = await kept("whole", { HEAD: branch, commondir });
    const cases: Array<[string, string, string | undefined]> = [
      ["no-link", "none", undefined],
      ["no-link", "empty", ""],
      ["no-link", "not a link", "something else\n"],
      ["no-link", "zeroes", "\0".repeat(40)],
      ["no-link", "lost", `gitdir: ${join(parent, "gone")}\n`],
      [
        "no-link",
        "through a file",
        `gitdir: ${join(parent, "whole", "HEAD", "gone")}\n`,
      ],
      ["no-link", "no HEAD", await kept("headless", { commondir })],
      [
        "no-link",
        "no HEAD in it",
        await kept("empty HEAD", { HEAD: "", commondir }),
      ],
      [
        "no-link",
        "a HEAD of zeroes",
        await kept("zero HEAD", { HEAD: "\0".repeat(41), commondir }),
      ],
      ["no-link", "no objects", await kept("no objects", { HEAD: branch })],
      [
        "no-link",
        "lost objects",
        await kept("lost objects", { HEAD: branch, commondir: "../gone\n" }),
      ],
      ["linked", "absolute", whole],
      ["linked", "relative", "gitdir: ../whole\n"],
      [
        "linked",
        "on a commit",
        await kept("commit", { HEAD: `${commit}\n`, commondir }),
      ],
    ];
    const told = (folder: string) =>
      execFileSync("sh", ["-c", linkScript, "sh", folder], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    await mkdir(join(parent, "folders"));
    for (const [link, name, content] of cases) {
      const folder = join(parent, "folders", name);
      await mkdir(folder);
      await symlink(
        join(parent, "whole"),
        join(parent, "folders", "whole"),
      ).catch(() => undefined);
      if (content !== undefined) await writeFile(join(folder, ".git"), content);
      assert.equal(told(folder), link, name);
    }
    // A repository of its own is one; a folder named as one is not.
    await mkdir(join(parent, "own"));
    git(join(parent, "own"), "init", "-q");
    assert.equal(told(join(parent, "own")), "linked");
    await mkdir(join(parent, "named", ".git"), { recursive: true });
    assert.equal(told(join(parent, "named")), "no-link");
    assert.equal(told(join(parent, "missing")), "no-folder");
    // What its folder leads to may come back: nothing is told, but why.
    await symlink(join(parent, "unplugged"), join(parent, "link"));
    assert.throws(
      () =>
        execFileSync("sh", ["-c", linkScript, "sh", join(parent, "link")], {
          encoding: "utf8",
          stdio: "pipe",
        }),
      (error: { stderr: string }) => /not there/u.test(error.stderr),
    );
  },
);

for (const [what, name] of [
  // On macOS, Git may write the accent otherwise than its folder does.
  ["an accent", "cafe\u0301"],
  ["Hangul", "\u1112\u1161\u11ab"],
  ["a tab", "a\tb"],
] as const)
  test(
    `a project with ${what} in its name finds its worktrees again`,
    posixOnly,
    async (t) => {
      const parent = await mkdtemp(join(scratch, "named-"));
      const { root, worktrees } = await project(t, join(parent, name));
      const recorded = story(root, "Add login");
      const first = await recorded.start();
      git(first.worktree, "commit", "-q", "--allow-empty", "-m", "work");
      await writeFile(join(first.worktree, "app.txt"), "work\n");
      const unrecorded = story(root, "Sign out", otherStoryId);
      const second = await unrecorded.startUnrecorded();
      for (const title of ["Add login", "Sign in with a passkey"]) {
        recorded.rename(title);
        unrecorded.rename(`${title}, then out`);
        assert.deepEqual(await recorded.start(), first);
        assert.equal(
          (await unrecorded.startUnrecorded()).worktree.normalize(),
          second.worktree.normalize(),
        );
      }
      assert.equal(
        await readFile(join(first.worktree, "app.txt"), "utf8"),
        "work\n",
      );
      await rm(first.worktree, { recursive: true });
      assert.deepEqual(await recorded.start(), first);
      assertComplete(first.worktree, first.branch);
      assert.equal(git(first.worktree, "log", "-1", "--format=%s"), "work");
      assert.equal(worktrees().length, 2);
    },
  );

test(
  "a worktree whose HEAD is a link to its branch is used",
  posixOnly,
  async (t) => {
    const { root, worktrees } = await project(t);
    git(root, "config", "core.preferSymlinkRefs", "true");
    const tried = story(root, "Add login");
    const first = await tried.startUnrecorded();
    const head = join(dataOf(first.worktree), "HEAD");
    // Some versions of Git no longer make one.
    await rm(head);
    await symlink(`refs/heads/${first.branch}`, head);
    assertComplete(first.worktree, first.branch);
    for (const title of ["Add login", "Sign in with a passkey"]) {
      tried.rename(title);
      assert.deepEqual(await tried.startUnrecorded(), first);
      assert.deepEqual(await tried.start(), first);
    }
    assert.deepEqual(worktrees(), [first.worktree]);
  },
);

// Either may be temporary, and the folder may hold work: the story waits, and
// says what to do if it goes on.
for (const [what, damage, restored] of [
  [
    "settings Git cannot read",
    (worktree: string) =>
      writeFile(join(dataOf(worktree), "config.worktree"), "[[[\n"),
    false,
  ],
  [
    "a repository of its own that Git cannot use",
    async (worktree: string) => {
      await rm(join(worktree, ".git"));
      git(worktree, "init", "-q");
      git(worktree, "config", "core.repositoryformatversion", "99");
    },
    true,
  ],
] as const)
  test(
    `a recorded worktree with ${what} says what to do, which works`,
    posixOnly,
    async (t) => {
      const { root, worktrees } = await project(t);
      git(root, "config", "extensions.worktreeConfig", "true");
      const tried = story(root, "Add login");
      const first = await tried.start();
      git(first.worktree, "commit", "-q", "--allow-empty", "-m", "work");
      const work = git(first.worktree, "rev-parse", "HEAD");
      await writeFile(join(first.worktree, "app.txt"), "work\n");
      await damage(first.worktree);
      for (const title of ["Add login", "Sign in with a passkey"]) {
        tried.rename(title);
        await assert.rejects(tried.start(), (error: Error) => {
          for (const said of [first.worktree, "move that folder elsewhere"])
            assert.ok(error.message.includes(said), error.message);
          return true;
        });
      }
      const moved = `${first.worktree}-moved`;
      await rename(first.worktree, moved);
      const next = await tried.start();
      assert.equal(next.worktree === first.worktree, restored);
      assert.equal(git(next.worktree, "rev-parse", "HEAD"), work);
      assertComplete(next.worktree, next.branch);
      assert.equal(await readFile(join(moved, "app.txt"), "utf8"), "work\n");
      // Git still has all it kept of the first one.
      assert.ok(worktrees().includes(first.worktree));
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
test(
  "restores that run at the same time put one whole folder in place",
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
    const killed: string[] = [];
    for (let round = 0; round < 20; round += 1) {
      const index = await readFile(join(data, "index"));
      await rm(first.worktree, { recursive: true });
      await Promise.all(
        [0, 1, 2].map(async (copy) => {
          await new Promise((resolve) =>
            setTimeout(resolve, copy * Math.random() * 40),
          );
          const restore = spawn(
            "sh",
            ["-c", restoreScript, "restore", data, first.worktree],
            { stdio: "ignore" },
          );
          const ended = once(restore, "exit");
          // As when Blame, or the runtime VM, is killed.
          if (round % 3 === 2 && copy === 0) {
            setTimeout(() => restore.kill("SIGKILL"), Math.random() * 60);
            killed.push(`.blame-restore.${restore.pid}`);
          }
          await ended;
        }),
      );
      assert.deepEqual(await readFile(join(data, "index")), index);
      // It is there with all its files, or not there at all.
      if (existsSync(first.worktree)) {
        assertComplete(first.worktree, first.branch);
        assert.ok(existsSync(join(first.worktree, "file-149.txt")));
      }
      assert.deepEqual(await tried.start(), first);
      assertComplete(first.worktree, first.branch);
      assert.ok(
        !(await readdir(first.worktree)).some((name) =>
          name.includes("blame-restore"),
        ),
      );
    }
    // Only a killed one leaves its folder, next to the worktree.
    for (const name of await readdir(join(first.worktree, "..")))
      assert.ok(
        name === basename(first.worktree) ||
          killed.some((end) => name.endsWith(end)),
        name,
      );
  },
);

for (const all of [false, true])
  test(
    `what a killed restore left running never reaches the story's files: ${all ? "what it ran is killed too" : "only it is killed"}`,
    posixOnly,
    async (t) => {
      const { root } = await project(t);
      // Empty ones too: those are the ones a repair once removed.
      const names = ["a", "b", "c", "d"].flatMap((name) => [
        `${name}.txt`,
        `${name}-empty.txt`,
      ]);
      for (const name of names)
        await writeFile(
          join(root, name),
          name.includes("empty") ? "" : `${name}\n`,
        );
      await writeFile(join(root, ".gitattributes"), "b.txt filter=slow\n");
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
      await rm(first.worktree, { recursive: true });
      const restore = spawn(
        "sh",
        // By its real name, as a try runs it.
        [
          ...["-c", restoreScript, storyWorktreeLock(storyId)],
          ...[data, first.worktree],
        ],
        { detached: true, stdio: "ignore" },
      );
      const ended = once(restore, "exit");
      const running = () => {
        try {
          return process.kill(-restore.pid!, 0);
        } catch {
          return false;
        }
      };
      t.after(() => writeFile(go!, "").catch(() => undefined));
      await until(() => existsSync(held!));
      // While it runs, a try waits for it.
      await assert.rejects(tried.start(), /Git is still making/);
      if (all) process.kill(-restore.pid!, "SIGKILL");
      else restore.kill("SIGKILL");
      await ended;
      assert.deepEqual(await tried.start(), first);
      assertComplete(first.worktree, first.branch);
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

test("a restore that runs is waited for", posixOnly, async (t) => {
  const { root, worktrees } = await project(t);
  await writeFile(join(root, ".gitattributes"), "app.txt filter=slow\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "slow files");
  const tried = story(root, "Add login");
  const first = await tried.start();
  const [held, go] = ["held", "go"].map((name) => join(root, ".git", name));
  git(root, "config", "filter.slow.clean", "cat");
  git(
    root,
    "config",
    "filter.slow.smudge",
    `mkdir "${held}" 2>/dev/null; n=0; while [ ! -e "${go}" ]; do n=$((n+1)); [ $n -lt 200 ] || exit 1; sleep 0.05; done; cat`,
  );
  t.after(() => writeFile(go!, "").catch(() => undefined));
  await rm(first.worktree, { recursive: true });
  const restoring = tried.start();
  await until(() => existsSync(held!));
  await assert.rejects(tried.startUnrecorded(), /Git is still making/);
  await writeFile(go!, "");
  assert.deepEqual(await restoring, first);
  assertComplete(first.worktree, first.branch);
  assert.deepEqual(worktrees(), [first.worktree]);
});

test(
  "a restore adds nothing to a folder that is there",
  posixOnly,
  async (t) => {
    const mine = await project(t);
    const other = await project(t);
    const first = await story(mine.root, "Add login").start();
    const theirs = await story(other.root, "Add login", otherStoryId).start();
    const data = dataOf(first.worktree);
    const parent = join(theirs.worktree, "..");
    const link = join(parent, "link");
    await symlink(join(parent, "unplugged"), link);
    const claimed = join(parent, "claimed");
    await mkdir(claimed);
    // Each was not there when the restore was asked for.
    for (const folder of [theirs.worktree, link, claimed]) {
      const kept = await filesOf(theirs.worktree);
      const beside = await readdir(parent);
      const restore = spawn(
        "sh",
        ["-c", restoreScript, "restore", data, folder],
        { stdio: "ignore" },
      );
      const [code] = await once(restore, "exit");
      assert.notEqual(code, 0);
      assert.deepEqual(await filesOf(theirs.worktree), kept);
      assert.deepEqual(await readdir(parent), beside);
      assert.deepEqual(await readdir(claimed), []);
    }
  },
);

test(
  "a restore that puts nothing in place fails, and leaves nothing",
  posixOnly,
  async (t) => {
    const { root } = await project(t);
    const first = await story(root, "Add login").start();
    const data = dataOf(first.worktree);
    const parent = await mkdtemp(join(scratch, "restores-"));
    const restore = async (env = process.env) => {
      const folder = join(parent, "worktree");
      const restoring = spawn(
        "sh",
        ["-c", restoreScript, "restore", data, folder],
        { env, stdio: "ignore" },
      );
      return (await once(restoring, "exit"))[0] as number;
    };
    // Some versions of `mv` do not say that they did nothing.
    const quiet = await mkdtemp(join(scratch, "mv-"));
    await writeFile(join(quiet, "mv"), "#!/bin/sh\n", { mode: 0o755 });
    const PATH = `${quiet}:${process.env.PATH}`;
    assert.notEqual(await restore({ ...process.env, PATH }), 0);
    assert.deepEqual(await readdir(parent), []);
    // Without its index, it would have no files.
    await rm(join(data, "index"));
    assert.notEqual(await restore(), 0);
    assert.deepEqual(await readdir(parent), []);
  },
);

test("a new branch that gained a commit is kept when its worktree cannot be made", async (t) => {
  const { root, branches } = await project(t);
  await writeFile(join(root, ".gitattributes"), "app.txt filter=commits\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "attributes");
  const work = git(
    root,
    "commit-tree",
    "-p",
    "HEAD",
    "-m",
    "work",
    "HEAD^{tree}",
  );
  const branch = "blame/story-US-004-add-login";
  git(root, "config", "filter.commits.clean", "cat");
  git(root, "config", "filter.commits.required", "true");
  git(
    root,
    "config",
    "filter.commits.smudge",
    `git --git-dir="${join(root, ".git")}" update-ref refs/heads/${branch} ${work}; exit 1`,
  );
  await assert.rejects(story(root, "Add login").start());
  assert.deepEqual(branches(), [branch]);
  assert.equal(git(root, "rev-parse", branch), work);
});

test(
  "a translated Git starts stories, again too",
  { skip: process.platform === "win32" },
  async (t) => {
    const { root } = await project(t);
    const language = process.env.LANGUAGE;
    process.env.LANGUAGE = "fr";
    t.after(async () => {
      if (language === undefined) delete process.env.LANGUAGE;
      else process.env.LANGUAGE = language;
      await rm(translated, { force: true });
    });
    await writeFile(translated, "");
    const recorded = story(root, "Add login");
    const first = await recorded.start();
    recorded.rename("Sign in with a passkey");
    assert.deepEqual(await recorded.start(), first);
    const unrecorded = story(root, "Sign out", otherStoryId);
    const second = await unrecorded.startUnrecorded();
    assert.deepEqual(await unrecorded.startUnrecorded(), second);
    // What it says is read in English elsewhere: it is asked for English.
    const asked = (await readFile(translated, "utf8")).trim().split("\n");
    assert.deepEqual([...new Set(asked)], ["en"]);
  },
);

test("a story whose branch is checked out in the project says so, and keeps its commits", async (t) => {
  const { root, branches } = await project(t);
  const tried = story(root, "Add login");
  const first = await tried.start();
  git(first.worktree, "commit", "-q", "--allow-empty", "-m", "work");
  const work = git(first.worktree, "rev-parse", "HEAD");
  git(root, "worktree", "remove", "--force", "--force", first.worktree);
  git(root, "checkout", "-q", first.branch);
  for (const title of ["Add login", "Sign in with a passkey"]) {
    tried.rename(title);
    await assert.rejects(tried.start(), (error: Error) => {
      assert.ok(error.message.includes(first.branch));
      assert.ok(error.message.includes(root));
      return true;
    });
  }
  assert.deepEqual(branches(), [first.branch]);
  git(root, "checkout", "-q", "main");
  assert.deepEqual(await tried.start(), first);
  assert.equal(git(first.worktree, "rev-parse", "HEAD"), work);
});

test(
  "a worktree whose folder leads to a disk that is not there is waited for",
  posixOnly,
  async (t) => {
    const { root, worktrees } = await project(t);
    const tried = story(root, "Add login");
    const first = await tried.start();
    const disk = join(await mkdtemp(join(scratch, "disk-")), "worktree");
    await rename(first.worktree, disk);
    await symlink(disk, first.worktree);
    await writeFile(join(disk, "app.txt"), "work\n");
    tried.rename("Sign in with a passkey");
    await rename(disk, `${disk}-unplugged`);
    for (let tries = 0; tries < 2; tries += 1)
      await assert.rejects(tried.start(), (error: Error) => {
        assert.ok(error.message.includes(first.worktree));
        assert.match(error.message, /a place that is not there/);
        return true;
      });
    await rename(`${disk}-unplugged`, disk);
    assert.deepEqual(await tried.start(), first);
    assert.equal(await readFile(join(disk, "app.txt"), "utf8"), "work\n");
    assert.equal(worktrees().length, 1);
  },
);

test("a story whose branch a lost worktree has starts once it is pruned, as it says", async (t) => {
  const { root } = await project(t);
  const tried = story(root, "Add login");
  const first = await tried.start();
  git(first.worktree, "commit", "-q", "--allow-empty", "-m", "work");
  git(root, "worktree", "remove", "--force", "--force", first.worktree);
  // The person's own, on a disk that is no longer there.
  const theirs = join(await mkdtemp(join(scratch, "theirs-")), "worktree");
  git(root, "worktree", "add", "-q", "--lock", theirs, first.branch);
  await rm(theirs, { recursive: true });
  await assert.rejects(tried.start(), (error: Error) => {
    for (const said of [theirs, "git worktree unlock", "git worktree prune"])
      assert.ok(error.message.includes(said), said);
    return true;
  });
  git(root, "worktree", "unlock", theirs);
  git(root, "worktree", "prune");
  assert.deepEqual(await tried.start(), first);
  assert.equal(git(first.worktree, "log", "-1", "--format=%s"), "work");
});

test(
  "one wrong answer about a recorded worktree gives its story no other",
  posixOnly,
  async (t) => {
    const { root, worktrees } = await project(t);
    const tried = story(root, "Add login");
    const first = await tried.start();
    await writeFile(join(first.worktree, "app.txt"), "work\n");
    // Older ones are not found again by their lock.
    git(root, "worktree", "unlock", first.worktree);
    git(
      root,
      ...["worktree", "lock", "--reason", "Managed by Blame", first.worktree],
    );
    tried.rename("Sign in with a passkey");
    // At the first look, its link is not there; Git works, and it is back.
    const link = join(first.worktree, ".git");
    await rename(link, `${link}-away`);
    t.after(() => rm(onSecondList, { force: true }));
    await writeFile(onSecondList, `mv "${link}-away" "${link}"\n`);
    assert.deepEqual(await tried.start(), first);
    assert.ok(!existsSync(onSecondList), "its link was away at first");
    assert.equal(
      await readFile(join(first.worktree, "app.txt"), "utf8"),
      "work\n",
    );
    assert.deepEqual(worktrees(), [first.worktree]);
  },
);

// The runtime VM's agent reads what a command prints as text, or fails.
test(
  "what runs is listed as text, whatever it was run with",
  { skip: !existsSync("/proc/self") },
  async (t) => {
    const lock = storyWorktreeLock(storyId);
    const odd = spawn(
      "sh",
      ["-c", `exec sh -c 'sleep 20; :' "$(printf '\\377\\376')" "${lock}"`],
      { detached: true, stdio: "ignore" },
    );
    const ended = once(odd, "exit");
    t.after(async () => {
      process.kill(-odd.pid!, "SIGKILL");
      await ended;
    });
    const listed = () => execFileSync("sh", ["-c", commandsScript]);
    await until(() => listed().includes(lock));
    new TextDecoder("utf-8", { fatal: true }).decode(listed());
  },
);

test(
  "a list of what runs that is empty is no answer",
  { skip: !existsSync("/proc/self") },
  async () => {
    const tools = await mkdtemp(join(scratch, "tools-"));
    const listed = () =>
      spawnSync("/bin/sh", ["-c", commandsScript], {
        encoding: "utf8",
        env: { PATH: `${tools}:${process.env.PATH}` },
      });
    assert.equal(listed().status, 0);
    assert.ok(listed().stdout.includes("/proc/"));
    await writeFile(join(tools, "cat"), "#!/bin/sh\nexit 126\n", {
      mode: 0o755,
    });
    assert.notEqual(listed().status, 0);
  },
);

// Git finds an empty folder free: two of them at once mixed their files, or
// one removed the other's.
for (const where of [
  "two projects whose folders have the same name",
  "one project",
])
  test(`stories of ${where} that start together never share a worktree`, async (t) => {
    for (let round = 0; round < 12; round += 1) {
      const parent = await mkdtemp(join(scratch, "together-"));
      const mine = await project(t, join(parent, "mine", basename(parent)));
      const other =
        where === "one project"
          ? mine
          : await project(t, join(parent, "other", basename(parent)));
      for (const { root } of new Set([mine, other])) {
        for (let file = 0; file < 40; file += 1)
          await writeFile(join(root, `file-${file}.txt`), `${root}\n`);
        git(root, "add", "-A");
        git(root, "commit", "-qm", "files");
      }
      const tried = [
        story(mine.root, "Untitled user story"),
        story(other.root, "Untitled user story", otherStoryId),
      ];
      const made = await Promise.all(
        tried.map(async (each, index) => {
          await new Promise((resolve) =>
            setTimeout(resolve, index * Math.random() * 6),
          );
          // One of them may have to be tried again.
          return each.start().catch(() => undefined);
        }),
      );
      for (const [index, each] of tried.entries())
        made[index] ??= await each.start();
      assert.notEqual(made[0]!.worktree, made[1]!.worktree);
      for (const [index, { root }] of [mine, other].entries()) {
        const { branch, worktree } = made[index]!;
        assertComplete(worktree, branch);
        assert.equal(
          git(
            worktree,
            "rev-parse",
            "--path-format=absolute",
            "--git-common-dir",
          ),
          join(root, ".git"),
        );
        assert.equal(
          await readFile(join(worktree, "file-39.txt"), "utf8"),
          `${root}\n`,
        );
      }
    }
  });

test(
  "a folder that another start makes first is left to it",
  posixOnly,
  async (t) => {
    const { root, branches, worktrees } = await project(t);
    // Where one of its name was is free.
    const { branch, worktree } = await story(
      root,
      "Add login",
      otherStoryId,
    ).start();
    git(root, "worktree", "remove", "--force", "--force", worktree);
    git(root, "branch", "-q", "-D", branch);
    const tried = story(root, "Add login");
    t.after(() => rm(onNewBranch, { force: true }));
    await writeFile(onNewBranch, `mkdir "${worktree}"\n`);
    await assert.rejects(tried.start(), /There is already a folder in/);
    assert.ok(!existsSync(onNewBranch), "it was made");
    assert.deepEqual(await readdir(worktree), []);
    assert.deepEqual([...branches(), ...worktrees()], []);
    const made = await tried.start();
    assert.notEqual(made.worktree, worktree);
    assertComplete(made.worktree, made.branch);
    assert.deepEqual(await readdir(worktree), []);
  },
);

test("a story with no record never takes a branch that is checked out", async (t) => {
  const { root } = await project(t);
  const branch = "blame/story-US-004-add-login";
  const own = `${branch}-${storyId.slice(-8)}`;
  git(root, "branch", branch);
  const theirs = join(await mkdtemp(join(scratch, "theirs-")), "worktree");
  git(root, "worktree", "add", "-q", "-b", own, theirs);
  const made = await story(root, "Add login").start();
  assert.equal(made.branch, `${own}-2`);
  assertComplete(made.worktree, made.branch);
});

test("a story whose branch another story's worktree has keeps its commits too", async (t) => {
  const { root } = await project(t);
  const other = await story(root, "Sign out", otherStoryId).start();
  const tried = story(root, "Add login");
  const first = await tried.start();
  git(first.worktree, "commit", "-q", "--allow-empty", "-m", "work");
  git(root, "worktree", "remove", "--force", "--force", first.worktree);
  // Its agent looks at what this story did.
  git(other.worktree, "checkout", "-q", first.branch);
  for (const title of ["Add login", "Sign in with a passkey"]) {
    tried.rename(title);
    await assert.rejects(tried.start(), (error: Error) => {
      assert.ok(error.message.includes(other.worktree));
      return true;
    });
  }
  git(other.worktree, "checkout", "-q", other.branch);
  const next = await tried.start();
  assert.deepEqual(next, first);
  assert.equal(git(next.worktree, "log", "-1", "--format=%s"), "work");
});

// On macOS, the project's disk does not tell them apart, but the runtime
// VM's does: the old folder is still there, with what is in it.
for (const recorded of [true, false])
  test(
    `a project renamed by case only keeps its worktrees, ${recorded ? "with" : "without"} a record`,
    posixOnly,
    async (t) => {
      const parent = await mkdtemp(join(scratch, "case-"));
      const name = basename(parent);
      const [before, after] = ["Project", "project"].map((start) =>
        join(parent, `${start}-${name}`),
      );
      await project(t, before);
      const tried = story(before!, "Add login");
      const first = await (recorded ? tried.start() : tried.startUnrecorded());
      if (recorded) await writeFile(join(first.worktree, "app.txt"), "work\n");
      await rename(before!, after!);
      // The old name still leads to it, as on a disk with no case.
      if (!existsSync(before!)) await symlink(after!, before!);
      const renamed = story(after!, "Sign in with a passkey");
      Object.assign(renamed.record, tried.record);
      const next = await renamed.start();
      assert.equal(next.worktree, first.worktree);
      assert.equal(
        await readFile(join(next.worktree, "app.txt"), "utf8"),
        recorded ? "work\n" : "app\n",
      );
      assert.deepEqual(await renamed.start(), next);
      const roots = await readdir(join(first.worktree, "..", ".."));
      assert.equal(
        roots.filter((root) => root.toLowerCase().endsWith(name.toLowerCase()))
          .length,
        1,
      );
    },
  );

test(
  "worktrees whose folder is behind a link are found again",
  posixOnly,
  async (t) => {
    const { root, branches, worktrees } = await project(t);
    const folder = join(process.env.BLAME_CLOUD_WORKTREE_ROOT!, basename(root));
    const real = await mkdtemp(join(scratch, "real-"));
    await mkdir(join(folder, ".."), { recursive: true });
    await symlink(real, folder);
    const tried = story(root, "Add login");
    const first = await tried.startUnrecorded();
    assert.deepEqual(worktrees(), [join(real, basename(first.worktree))]);
    assert.deepEqual(await tried.start(), first);
    tried.rename("Sign in with a passkey");
    for (let tries = 0; tries < 2; tries += 1)
      assert.deepEqual(await tried.start(), first);
    await rm(join(real, basename(first.worktree)), { recursive: true });
    assert.deepEqual(await tried.start(), first);
    assertComplete(first.worktree, first.branch);
    assert.deepEqual(branches(), [first.branch]);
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
  ["where HEAD is", "*rev-parse HEAD*"],
  ["its settings", "*config --type=bool*"],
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
  // One with no lock gets its story's.
  git(root, "worktree", "unlock", first.worktree);
  assert.deepEqual(await tried.start(), first);
  assert.ok(
    git(root, "worktree", "list", "--porcelain")
      .split("\n")
      .includes(`locked ${storyWorktreeLock(storyId)}`),
  );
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
