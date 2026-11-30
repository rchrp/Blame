import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { projectMirrors } from "./project-mirrors.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const me = ["-c", "user.name=Me", "-c", "user.email=me@example.com"];

/** A project, and the copy of it on a server that an app's push made. */
async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const directory = await mkdtemp(join(tmpdir(), "blame-mirrors-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const data = join(directory, "server");
  const mirrors = projectMirrors(data);
  const project = join(directory, "project");
  git(directory, "init", "-q", "-b", "main", project);
  const commit = async (value: string) => {
    await writeFile(join(project, "index.js"), `${value}\n`);
    git(project, "add", "-A");
    git(project, ...me, "commit", "-qm", value);
  };
  await commit("one");
  const push = (...branches: string[]) =>
    git(
      project,
      "push",
      "-q",
      "--force",
      mirrors.pathOf("p"),
      ...branches.map((each) => `refs/heads/${each}:refs/heads/${each}`),
    );
  const prepare = () => mirrors.prepare({ projectId: "p" });
  return {
    directory,
    mirrors,
    project,
    commit,
    push,
    prepare,
    copy: mirrors.pathOf("p"),
    /** The server, started again. */
    restarted: () => projectMirrors(data),
    async made() {
      await prepare();
      push("main");
      await mirrors.checkout({ projectId: "p", branch: "main" });
    },
  };
}

test("a project's copy takes the app's pushes, the branch it follows and the identity its stories commit with", async (t) => {
  const { mirrors, project, copy, commit, push, prepare, directory } =
    await fixture(t);
  const made = await mirrors.prepare({
    projectId: "p",
    identity: { name: "Me", email: "me@example.com" },
  });
  assert.deepEqual(made, { path: copy, heads: {}, taken: {}, branch: null });
  assert.equal(mirrors.projectOf(copy), "p");
  assert.equal(mirrors.projectOf(join(copy, "src")), undefined);
  push("main");
  await mirrors.checkout({ projectId: "p", branch: "main" });
  assert.equal(git(copy, "config", "user.email"), "me@example.com");

  // It is on no branch, which takes the next push whatever its files are.
  assert.equal(git(copy, "branch", "--show-current"), "");
  await writeFile(join(copy, "index.js"), "changed\n");
  await commit("two");
  push("main");
  const head = git(project, "rev-parse", "main");
  assert.deepEqual(await prepare(), {
    path: copy,
    heads: { main: head },
    taken: {},
    branch: "main",
  });
  await mirrors.checkout({ projectId: "p", branch: "main" });
  assert.equal(await readFile(join(copy, "index.js"), "utf8"), "two\n");
  assert.equal(git(copy, "rev-parse", "HEAD"), head);

  // What its agents' worktrees are on, or what they moved, is theirs.
  git(copy, "branch", "release/1", "main");
  const at = (name: string) => join(directory, name);
  git(copy, "worktree", "add", "-q", "-b", "story/1", at("a b"), "main");
  git(copy, "worktree", "add", "-q", "--detach", at("c"), "main");
  git(at("c"), "switch", "-q", "-c", "left");
  git(at("c"), ...me, "commit", "-q", "--allow-empty", "-m", "agent");
  git(at("c"), "switch", "-q", "--detach");
  git(project, "branch", "sent");
  push("sent");
  const { realpath } = await import("node:fs/promises");
  assert.deepEqual((await prepare()).taken, {
    "release/1": { moved: true },
    "story/1": { folder: await realpath(at("a b")), moved: true },
    left: { moved: true },
  });
  // Another app's push to a branch that a worktree is on, not an agent's.
  git(at("a b"), "switch", "-q", "sent");
  assert.deepEqual((await prepare()).taken.sent, {
    folder: await realpath(at("a b")),
  });

  // Whether it has a commit of the project's.
  const has = (branch: string, value: string) =>
    mirrors.has({ projectId: "p", branch, commit: value });
  assert.equal(await has("main", head), true);
  assert.equal(await has("main", git(project, "rev-parse", "main~1")), true);
  assert.equal(await has("gone", head), false);
  await commit("three");
  assert.equal(await has("main", git(project, "rev-parse", "main")), false);
  await assert.rejects(has("main", "--all"), /not valid/);

  assert.throws(() => mirrors.pathOf("../escape"), /not valid/);
  await assert.rejects(
    mirrors.checkout({ projectId: "p", branch: "--upload-pack=x" }),
    /not valid/,
  );
  await assert.rejects(
    mirrors.checkout({ projectId: "p", branch: "not-sent" }),
  );
  assert.equal((await prepare()).branch, "main");
});

test("a copy an older server left on its branch is taken off it, and still follows it", async (t) => {
  const { mirrors, project, copy, restarted, commit, push, prepare, made } =
    await fixture(t);
  await made();
  // As it left it: on its branch, taking pushes to it, and nothing kept.
  git(copy, "config", "receive.denyCurrentBranch", "updateInstead");
  git(copy, "checkout", "-q", "-f", "main");
  await rm(join(copy, ".git", "blame-sync.json"));
  await rm(join(copy, ".git", "hooks", "update"));
  // With no app since this server started.
  assert.equal(await restarted().startBranch("p", null), "main");
  assert.equal((await prepare()).branch, "main");
  assert.equal(git(copy, "branch", "--show-current"), "");
  assert.equal(await mirrors.startBranch("p", null), "main");
  await commit("two");
  push("main");
  assert.equal(
    git(copy, "rev-parse", "main"),
    git(project, "rev-parse", "main"),
  );

  // The empty first commit it made where nothing could be sent is replaced.
  await rm(copy, { recursive: true });
  await mkdir(copy, { recursive: true });
  git(copy, "init", "-q", "-b", "main");
  git(
    copy,
    "-c",
    "user.name=Blame",
    "-c",
    "user.email=blame@local",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "chore: initialize repository",
  );
  assert.deepEqual((await prepare()).taken, {});
  push("main");
  assert.equal(git(copy, "log", "-1", "--format=%s", "main"), "two");
});

test("what a killed Git left in a copy is removed once it is old, and says what to do when it cannot be", async (t) => {
  const { copy, directory, commit, push, prepare, made } = await fixture(t);
  await made();
  const worktree = join(directory, "story");
  git(copy, "worktree", "add", "-q", "-b", "blame/story-1-x", worktree);
  const inGit = (name: string) => join(copy, ".git", name);
  const age = (file: string, minutes: number) =>
    utimes(file, new Date(), new Date(Date.now() - minutes * 60_000));
  const locks = [
    "index.lock",
    "HEAD.lock",
    "config.lock",
    "packed-refs.lock",
    "refs/heads/main.lock",
    "refs/heads/blame/story-1-x.lock",
  ].map(inGit);
  const agents = inGit("worktrees/story/index.lock");
  for (const lock of [...locks, agents]) {
    await writeFile(lock, "");
    await age(lock, 11);
  }
  await prepare();
  for (const lock of locks) assert.equal(existsSync(lock), false, lock);
  assert.equal(existsSync(agents), true, "an agent's own is left alone");
  await commit("two");
  push("main");
  // One that a Git may still hold stays.
  await writeFile(locks[4]!, "");
  await age(locks[4]!, 9);
  await prepare();
  assert.equal(existsSync(locks[4]!), true);
  await rm(locks[4]!);
  // HEAD's is only Blame's own, which takes a minute at most.
  for (const [minutes, stays] of [
    [1, true],
    [3, false],
  ] as const) {
    await writeFile(inGit("HEAD.lock"), "");
    await age(inGit("HEAD.lock"), minutes);
    await prepare().catch(() => undefined);
    assert.equal(existsSync(inGit("HEAD.lock")), stays, `${minutes} minutes`);
  }

  for (const damaged of ["", "\0\0\0\0"]) {
    await writeFile(inGit("HEAD"), damaged);
    await prepare();
    assert.match(await readFile(inGit("HEAD"), "utf8"), /^ref: refs\/heads\//);
  }
  await writeFile(inGit("packed-refs.new"), "");
  await age(inGit("packed-refs.new"), 11);
  await prepare();
  assert.equal(existsSync(inGit("packed-refs.new")), false);

  // A branch Git cannot read, which makes it refuse every push. What the
  // message says to run puts it back, or takes it away.
  for (const branch of ["main", "blame/story-1-x"]) {
    const last = git(copy, "rev-parse", branch);
    await writeFile(inGit(`refs/heads/${branch}`), "");
    const error = await prepare().then(
      () => assert.fail("It was not said"),
      (reason: Error) => reason,
    );
    assert.match(error.message, /^A branch of this project is damaged on the/);
    const command = /On the server, put its last commit back with: (.+)$/.exec(
      error.message,
    );
    execFileSync("sh", ["-c", command?.[1] ?? "exit 1"]);
    assert.equal(git(copy, "rev-parse", branch), last);
    await prepare();
  }
  await writeFile(inGit("refs/heads/unknown"), "garbage");
  const unknown = await prepare().then(
    () => assert.fail("It was not said"),
    (reason: Error) =>
      /On the server, delete it with: (.+)$/.exec(reason.message),
  );
  execFileSync("sh", ["-c", unknown?.[1] ?? "exit 1"]);
  await commit("three");
  await prepare();
  push("main");

  // Where the crash cut what said it, an agent's commits are not at stake:
  // the person is shown where to look, and told to delete nothing.
  const ref = inGit("refs/heads/blame/story-1-x");
  const whole = await readFile(ref, "utf8");
  const branchLog = inGit("logs/refs/heads/blame/story-1-x");
  const headLog = inGit("worktrees/story/logs/HEAD");
  for (const [log, cut] of [
    [branchLog, (text: string) => text.slice(0, -20)],
    [branchLog, (text: string) => `${text.slice(0, -20)}\0\0\0\n`],
    [branchLog, () => ""],
    // A whole entry: what is left is older than the other log's.
    [
      headLog,
      (text: string) =>
        `${text}${text.replace(/ [0-9a-f]{40} /, ` ${"1".repeat(40)} `).split("\n")[0]}\n`,
    ],
  ] as const) {
    const before = await readFile(log, "utf8");
    await writeFile(log, cut(before));
    await writeFile(ref, "");
    await assert.rejects(prepare(), (error: Error) => {
      assert.doesNotMatch(error.message, /\b(rm|echo)\b/);
      assert.ok(error.message.includes(branchLog), error.message);
      assert.ok(error.message.includes(headLog), error.message);
      assert.match(error.message, /Delete nothing/);
      return true;
    });
    await writeFile(log, before);
    await writeFile(ref, whole);
    await prepare();
  }
});

test("one log alone does not say where an agent's damaged branch was", async (t) => {
  const { copy, directory, prepare, made } = await fixture(t);
  await made();
  const worktree = join(directory, "story");
  const branch = "blame/story-1-x";
  git(copy, "worktree", "add", "-q", "-b", branch, worktree);
  git(worktree, ...me, "commit", "-q", "--allow-empty", "-m", "agent");
  git(worktree, "switch", "-q", "--detach");
  await writeFile(join(copy, ".git", "refs", "heads", branch), "");
  await assert.rejects(prepare(), (error: Error) => {
    assert.doesNotMatch(error.message, /\b(rm|echo)\b/);
    assert.match(error.message, /Delete nothing/);
    return true;
  });
});

test("the copy's own check of each push works wherever the copy is", async (t) => {
  const { directory, project } = await fixture(t);
  for (const name of ["a [b] c", "what? *", "back\\slash", "it's"]) {
    const mirrors = projectMirrors(join(directory, name));
    const copy = mirrors.pathOf("p");
    for (let i = 0; i < 2; i += 1) {
      await mirrors.prepare({ projectId: "p" });
      git(copy, "config", "core.hooksPath", ".husky/_");
    }
    git(project, "push", "-q", copy, "main");
    const worktree = join(directory, `${name} worktree`);
    git(
      copy,
      "worktree",
      "add",
      "-q",
      "-b",
      "blame/story-1-x",
      worktree,
      "main",
    );
    git(worktree, ...me, "commit", "-q", "--allow-empty", "-m", "agent");
    git(worktree, "switch", "-q", "--detach");
    assert.throws(
      () => git(project, "push", "-q", "--force", copy, "main:blame/story-1-x"),
      /This push would remove commits made on this server/,
      name,
    );
    assert.equal(git(worktree, "config", "core.hooksPath"), ".husky/_");
  }
});

// Git looks at the worktrees, then runs it, then moves the branch.
test("the check of a push sees a worktree that came on its branch since Git looked", async (t) => {
  const { copy, directory, commit, project, made } = await fixture(t);
  await made();
  git(copy, "branch", "develop", "main");
  const worktree = join(directory, "story");
  git(copy, "worktree", "add", "-q", "--detach", worktree, "main");
  await commit("two");
  const check = () =>
    execFileSync(
      join(copy, ".git", "hooks", "update"),
      [
        "refs/heads/main",
        git(copy, "rev-parse", "main"),
        git(project, "rev-parse", "main"),
      ],
      {
        cwd: join(copy, ".git"),
        env: { ...process.env, GIT_DIR: "." },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  check();
  git(worktree, "switch", "-q", "main");
  assert.throws(check, /A worktree on this server is on this branch/);
  git(worktree, "switch", "-q", "develop");
  check();
});

test("what is left of a bisect that ended keeps no branch", async (t) => {
  const { copy, directory, prepare, made } = await fixture(t);
  await made();
  const worktree = join(directory, "story");
  git(copy, "worktree", "add", "-q", "--detach", worktree, "main");
  const left = join(copy, ".git", "worktrees", "story", "BISECT_START");
  await writeFile(left, "main\n");
  assert.deepEqual((await prepare()).taken, {});
  await writeFile(join(left, "..", "BISECT_LOG"), "git bisect start\n");
  const { realpath } = await import("node:fs/promises");
  assert.deepEqual((await prepare()).taken, {
    main: { folder: await realpath(worktree) },
  });
});

test("with no app, a story does not start from commits an agent left on a branch of the project", async (t) => {
  const { mirrors, copy, directory, restarted, project, push, made } =
    await fixture(t);
  await made();
  git(project, "branch", "develop");
  push("develop");
  const worktree = join(directory, "story");
  git(copy, "worktree", "add", "-q", "-b", "blame/story-1-x", worktree, "main");
  const unseen = (own: string | null) => restarted().unseen("p", own);
  for (const own of [null, "main", "develop", "blame/story-1-x", "gone"])
    assert.equal(await unseen(own), undefined, String(own));

  git(worktree, "switch", "-q", "develop");
  git(worktree, ...me, "commit", "-q", "--allow-empty", "-m", "agent");
  git(worktree, "switch", "-q", "blame/story-1-x");
  assert.match(
    (await unseen("develop")) ?? "",
    /^An agent made commits on develop on the server\. Open Blame/,
  );
  // The folder's branch is a story's when it follows none of its own.
  await mirrors.checkout({ projectId: "p", branch: "develop" });
  assert.match((await unseen(null)) ?? "", /commits on develop/);
  assert.equal(await unseen("main"), undefined);

  // An app told of its commit, which the person has: they kept it.
  const agent = git(copy, "rev-parse", "develop");
  mirrors.synced("p", "develop", {
    branches: ["develop"],
    left: {},
    seen: { develop: agent },
  });
  assert.equal(await unseen("develop"), undefined);
  // Not those since.
  git(worktree, "switch", "-q", "develop");
  git(worktree, ...me, "commit", "-q", "--allow-empty", "-m", "agent again");
  assert.match((await unseen("develop")) ?? "", /commits on develop/);
});

test("a copy that was cut short while it was made is made again", async (t) => {
  const { copy, prepare, push } = await fixture(t);
  await mkdir(join(copy, ".git"), { recursive: true });
  await prepare();
  push("main");
  assert.deepEqual(Object.keys((await prepare()).heads), ["main"]);
});

test("the identity a story commits with follows the app's, its letters' case too", async (t) => {
  const { mirrors, copy } = await fixture(t);
  for (const name of ["me", "Me", "Someone Else"]) {
    const identity = { name, email: "me@example.com" };
    await mirrors.prepare({ projectId: "p", identity });
    assert.equal(git(copy, "config", "user.name"), name);
  }
});

// As it keeps them off it in the worktrees of the project folder.
test("between syncs, Git keeps agents off the branch the project folder is on", async (t) => {
  const { mirrors, copy, directory, project, push, prepare, made } =
    await fixture(t);
  await made();
  const on = () => git(copy, "branch", "--show-current");
  const worktree = join(directory, "story");
  git(copy, "worktree", "add", "-q", "-b", "blame/story-1-x", worktree, "main");
  const switchTo = (branch: string) => git(worktree, "switch", "-q", branch);

  const [first, second] = [mirrors.begin("p", null), mirrors.begin("p", "x")];
  await prepare();
  assert.equal(on(), "", "on none while apps push");
  await first();
  assert.equal(on(), "", "nor while another one's sync goes on");
  push("main");
  await second();
  assert.equal(on(), "main");
  assert.throws(() => switchTo("main"), /already (used by|checked out)/);

  // The folder's branch changed.
  git(project, "branch", "develop");
  const third = mirrors.begin("p", null);
  await prepare();
  push("develop");
  await mirrors.checkout({ projectId: "p", branch: "develop" });
  await third();
  assert.equal(on(), "develop");
  switchTo("main");
  assert.throws(() => switchTo("develop"), /already (used by|checked out)/);

  // The folder is on a story's branch, which the person reviews. Its agent is
  // off it: it must be able to go back.
  git(project, "branch", "blame/story-1-x");
  git(worktree, "switch", "-q", "--detach");
  const reviewed = mirrors.begin("p", null);
  await prepare();
  await mirrors.checkout({ projectId: "p", branch: "blame/story-1-x" });
  await reviewed();
  assert.equal(on(), "");
  switchTo("blame/story-1-x");
  const back = mirrors.begin("p", null);
  await prepare();
  await mirrors.checkout({ projectId: "p", branch: "develop" });
  await back();
  assert.equal(on(), "develop");

  // An agent went to it during a sync: the copy does not join it there.
  const fourth = mirrors.begin("p", null);
  await prepare();
  switchTo("develop");
  await fourth();
  assert.equal(on(), "");
  assert.equal(await mirrors.startBranch("p", null), "develop");
});

test("a copy whose branches Git keeps in tables is not taken for a damaged one", async (t) => {
  const { copy, prepare, push } = await fixture(t);
  await mkdir(copy, { recursive: true });
  try {
    git(copy, "init", "-q", "--ref-format=reftable");
  } catch {
    return t.skip("This Git has no such format");
  }
  await prepare();
  push("main");
  const { heads, taken } = await prepare();
  assert.deepEqual([Object.keys(heads), taken], [["main"], {}]);
});

test("the steps on a copy are done one at a time, and one that fails stops no other", async (t) => {
  const { mirrors, prepare, made, directory } = await fixture(t);
  await made();
  // Git locks its settings for each one. Together, some fail, by chance:
  // here, a Git that says when it starts and ends, and takes a moment.
  const real = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
  const bin = join(directory, "bin");
  const said = join(directory, "said");
  await mkdir(bin);
  await writeFile(
    join(bin, "git"),
    `#!/bin/sh
echo start >>'${said}'
sleep 0.01
'${real}' "$@"
status=$?
echo end >>'${said}'
exit $status
`,
    { mode: 0o755 },
  );
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    const steps = Array.from({ length: 6 }, (_each, at) =>
      at % 3 === 2
        ? mirrors.checkout({
            projectId: "p",
            branch: at === 5 ? "none" : "main",
          })
        : mirrors.prepare({
            projectId: "p",
            identity: { name: `Me ${at}`, email: "me@example.com" },
          }),
    );
    const ended = await Promise.allSettled(steps);
    assert.deepEqual(
      ended.flatMap(({ status }, at) => (status === "rejected" ? [at] : [])),
      [5],
    );
  } finally {
    process.env.PATH = path;
  }
  const lines = (await readFile(said, "utf8")).trim().split("\n");
  assert.ok(lines.length > 40, `this Git ran (${lines.length})`);
  for (const [at, line] of lines.entries())
    assert.equal(line, at % 2 ? "end" : "start", `two at once at ${at}`);
  assert.equal((await prepare()).branch, "main");
});

test("a story starts from its own branch or the folder's, once something was sent", async (t) => {
  const { mirrors, copy, project, directory, push, prepare } = await fixture(t);
  const start = (own: string | null = null) => mirrors.startBranch("p", own);
  assert.equal(await start("main"), null, "no copy");
  // A folder that is no copy, in a repository: not a copy either.
  git(directory, "init", "-q");
  git(directory, ...me, "commit", "-q", "--allow-empty", "-m", "around");
  await mkdir(copy, { recursive: true });
  assert.equal(await start("main"), null);
  await prepare();
  assert.equal(await start("main"), null, "nothing sent");

  // Its first sync sent a story's own branch, and no folder's to follow.
  git(project, "branch", "release");
  push("release");
  await assert.rejects(start(), /Choose the branch this story starts from/);
  assert.equal(await start("release"), "release");
  // A start would make an empty first commit in a project with none.
  assert.equal(git(copy, "log", "-1", "--format=%s", "HEAD"), "one");

  push("main");
  await mirrors.checkout({ projectId: "p", branch: "main" });
  assert.equal(await start(), "main");
  assert.equal(await start("release"), "release");
  // Said as it is: the start says that it does not exist.
  assert.equal(await start("gone"), "gone");
});

test("a branch whose sync failed, or did not finish, is held until one of it works, whatever other stories do", async (t) => {
  const { mirrors, copy, restarted, made } = await fixture(t);
  const held = (own: string | null) => restarted().held("p", own);
  // With no copy yet, there is nothing to start from anyway.
  await mirrors.begin("p", null)();
  mirrors.failed("p", null, "refused");
  assert.equal(existsSync(copy), false);
  await made();

  // Begun, then the server stopped: its folder's branch is concerned too.
  // This server runs it, and waits for how it ends.
  const ended = mirrors.begin("p", null);
  for (const own of [null, "main"]) {
    assert.match(held(own) ?? "", /did not finish/);
    assert.equal(mirrors.held("p", own), undefined);
  }
  assert.equal(held("release"), undefined);
  await ended();
  assert.equal(held(null), undefined);
  const kept = join(copy, ".git", "blame-sync.json");
  assert.equal((await stat(kept)).mode & 0o777, 0o600);

  // Two at once: neither one's end says anything of the other.
  const [first, second] = [
    mirrors.begin("p", "main"),
    mirrors.begin("p", "main"),
  ];
  await first();
  assert.equal(mirrors.held("p", "main"), undefined);
  assert.match(held("main") ?? "", /did not finish/);
  mirrors.failed("p", "main", "refused");
  await second();
  assert.equal(held("main"), "refused");
  mirrors.synced("p", "main", { branches: ["main"], left: {} });

  // Stopped in a sync: it is held, even after another try with no app.
  mirrors.begin("p", "main");
  const started = restarted();
  for (let i = 0; i < 2; i += 1) {
    const end = started.begin("p", "main");
    assert.match(started.held("p", "main") ?? "", /did not finish/);
    await end();
  }
  assert.match(held("main") ?? "", /did not finish/);
  // Only a sync of it says otherwise, and one that does ends it all.
  const other = restarted();
  other.synced("p", "release", { branches: ["release"], left: {} });
  assert.match(restarted().held("p", "main") ?? "", /did not finish/);
  other.synced("p", "release", { branches: ["release", "main"], left: {} });
  assert.equal(held("main"), undefined);
  assert.equal(held(null), undefined);

  mirrors.failed("p", "release", "no route");
  mirrors.failed("p", null, "refused");
  // Another story's sync says nothing of the one that failed.
  mirrors.synced("p", "main", { branches: ["main"], left: {} });
  assert.equal(held("release"), "no route");
  assert.equal(held("main"), undefined);
  assert.equal(held(null), undefined);
  // One that begins keeps why the last one failed.
  const release = mirrors.begin("p", "release");
  assert.equal(held("release"), "no route");
  await release();
  assert.equal(held("release"), "no route");
  mirrors.synced("p", "release", {
    branches: ["release", "main"],
    left: { "": "on no branch", develop: "checked out there" },
  });
  assert.equal(held("release"), undefined);
  assert.equal(held(null), "on no branch");
  assert.equal(held("develop"), "checked out there");
  // It ended, but not for its own story.
  mirrors.synced("p", "fix#12", {
    branches: ["main"],
    left: {},
    problem: "its name",
  });
  assert.equal(held("fix#12"), "its name");
  assert.equal(held(null), undefined);

  // Names that are also those of every object, which none of it holds.
  for (const name of ["constructor", "toString"])
    assert.equal(held(name), undefined, name);
  // An app of before, which does not say: all it knows of was sent.
  mirrors.synced("p", null, { branches: ["main"] });
  for (const own of ["fix#12", "develop", null])
    assert.equal(held(own), undefined);

  // A state that cannot be read holds nothing: it is written at once.
  await writeFile(kept, "{");
  assert.equal(held("main"), undefined);
});
