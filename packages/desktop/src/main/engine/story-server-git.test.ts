import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createServer, type AddressInfo } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { projectMirrors } from "../../server/project-mirrors.ts";
import {
  approveHere,
  pushProject,
  type GitHere,
  type GitServer,
} from "./story-server-git.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// A story on a server: the project pushed to its copy there, the story's
// work committed there, its branch brought here and merged by this
// computer's own flow, then the story done on the server. SSH is a fake
// that runs Git's command on this computer.
test("a server's story leaves with its work, and joins the project here", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-story-git-"));
  const api = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    response.end(
      JSON.stringify({
        data: {
          id: "s1",
          projectId: "p1",
          status: "in-review",
          title: "Shop name",
          summary: "Rename the shop",
          branch: "story-1-shop",
          targetBranch: "main",
          worktree: join(directory, "server", "worktrees", "story-1"),
        },
      }),
    );
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  try {
    const ssh = join(directory, "ssh");
    await writeFile(ssh, '#!/bin/bash\nexec sh -c "${@: -1}"\n');
    await chmod(ssh, 0o755);
    const project = join(directory, "project");
    await mkdir(project);
    git(project, "init", "-q", "-b", "main");
    git(project, "config", "user.name", "Me");
    git(project, "config", "user.email", "me@example.com");
    await writeFile(join(project, "shop.js"), "export const shop = 1\n");
    git(project, "add", "-A");
    git(project, "commit", "-qm", "one");

    const mirrors = projectMirrors(join(directory, "server"));
    const calls: Array<{ method: string; input: unknown }> = [];
    let variables: unknown;
    const server: GitServer = {
      host: "vps",
      target: { host: "vps", controlPath: join(directory, "control"), ssh },
      projectsDirectory: mirrors.directory,
      async request<Result>(method: string, input: unknown) {
        if (method === "server.projectMirror")
          return (await mirrors.prepare(input as never)) as Result;
        if (method === "server.projectMirrorCheckout")
          return (await mirrors.checkout(input as never)) as Result;
        if (method === "server.projectVariables") {
          variables = input;
          return null as Result;
        }
        throw new Error(method);
      },
      async call(method, input) {
        calls.push({ method, input });
        const { worktree } = input as { worktree?: string };
        // The agent's work, committed on the server.
        if (method === "commitStoryWork") {
          git(worktree!, "add", "-A");
          git(worktree!, "commit", "-qm", "rename the shop");
          return { head: git(worktree!, "rev-parse", "HEAD") };
        }
        return { id: "s1", status: "done" };
      },
    };
    const here: GitHere = {
      projectPath: (projectId) => (projectId === "p1" ? project : undefined),
      api: () => ({
        url: `http://127.0.0.1:${(api.address() as AddressInfo).port}/api/v1`,
        token: "t",
      }),
      log: () => undefined,
      async localCall(method, input) {
        calls.push({ method, input });
        // This computer's Approve & Merge: here, the branch fast-forwarded.
        const { worktree, storyBranch } = input as {
          worktree: string;
          storyBranch: string;
        };
        assert.equal(git(worktree, "branch", "--show-current"), storyBranch);
        git(project, "merge", "-q", "--ff-only", storyBranch);
        return {
          baseCommit: "base",
          mergeCommit: git(project, "rev-parse", "HEAD"),
        };
      },
    };

    const pushed = await pushProject(server, here, {
      projectId: "p1",
      targetBranches: ["main", "gone-branch"],
    });
    assert.deepEqual(pushed.branches, ["main"]);
    const copy = mirrors.pathOf("p1");
    assert.equal(git(copy, "log", "--format=%s", "-1"), "one");
    assert.equal(git(copy, "config", "user.email"), "me@example.com");
    assert.deepEqual(variables, { projectId: "p1", variables: [] });

    // The story's worktree on the server, with its agent's edit.
    const worktree = join(directory, "server", "worktrees", "story-1");
    git(copy, "worktree", "add", "-q", "-b", "story-1-shop", worktree, "main");
    await writeFile(join(worktree, "shop.js"), "export const shop = 2\n");

    const outcome = await approveHere(server, here, {
      storyId: "s1",
      push: false,
      model: { providerId: "anthropic", modelId: "claude" },
    });
    assert.equal(
      await readFile(join(project, "shop.js"), "utf8"),
      "export const shop = 2\n",
    );
    assert.equal(git(project, "log", "--format=%s", "-1"), "rename the shop");
    assert.deepEqual(
      calls.map(({ method }) => method),
      ["commitStoryWork", "approveAndMerge", "storyComplete"],
    );
    assert.equal(
      (calls[2]!.input as { mergeCommit: string }).mergeCommit,
      git(project, "rev-parse", "HEAD"),
    );
    assert.equal(outcome.repositoryRoot, project);
    // The merge's own worktree here is gone.
    assert.equal(git(project, "worktree", "list").split("\n").length, 1);
  } finally {
    api.close();
    await rm(directory, { recursive: true, force: true });
  }
});

// A project, its copy on a server, and SSH as a fake that runs Git's command
// on this computer after `delay` seconds and counts each run.
async function pushFixture(t: { after(fn: () => Promise<void>): void }) {
  const directory = await mkdtemp(join(tmpdir(), "blame-story-push-"));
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
        return (hooks.silent ? { path: prepared.path } : prepared) as Result;
      }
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
  ) =>
    pushProject(server, here, {
      projectId: "p1",
      targetBranch,
      targetBranches,
    });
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
/** The branches sent, the copy staying on its own. */
const sent = { pushes: 1, checkouts: 0 };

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

  // A branch a story starts from, which the copy has not, then has.
  git(project, "branch", "release");
  assert.deepEqual(await start(["release"]), pushed, "another branch");
  assert.deepEqual(await start(["release"]), nothing);

  // The project folder on another branch: so is the copy.
  git(project, "switch", "-q", "release");
  assert.deepEqual(await start(), pushed, "the folder's own branch");
  assert.equal(git(copy, "branch", "--show-current"), "release");
  assert.deepEqual(await start(), nothing);

  // Files of the copy that are not its branch's, then commits only it has.
  await writeFile(join(copy, "shop.js"), "changed\n");
  assert.deepEqual(await start(), pushed, "changed files");
  git(copy, "config", "user.name", "x");
  git(copy, "config", "user.email", "x@example.com");
  git(copy, "commit", "-q", "--allow-empty", "-m", "ahead");
  assert.deepEqual(await start(), pushed, "ahead of the project");
  assert.deepEqual(await start(), nothing);

  hooks.silent = true;
  assert.deepEqual(await start(), pushed, "a server that does not say");
});

test("what changes while the server answers is pushed", async (t) => {
  const { project, copy, start, commit, hooks } = await pushFixture(t);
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
  assert.equal(git(copy, "branch", "--show-current"), "release");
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

// A server asks another app, or uses its copy as it is.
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

// Git refuses a push to the branch a copy is on while its files are in the
// way: at each try, unless something changes.
test("a copy whose files are changed takes new commits", async (t) => {
  const { project, copy, start, commit } = await pushFixture(t);
  await start();
  await writeFile(join(copy, "shop.js"), "changed\n");
  await commit("two");
  assert.deepEqual(await start(), pushed);
  assert.equal(git(copy, "branch", "--show-current"), "main");
  assert.deepEqual(await start(), nothing);

  // Windows line endings where the project says otherwise: Git never takes
  // these files as unchanged, even just checked out.
  git(project, "config", "core.autocrlf", "false");
  await writeFile(join(project, "notes.txt"), "one\r\ntwo\r\n");
  await commit("windows");
  await writeFile(join(project, ".gitattributes"), "*.txt text\n");
  git(project, "add", ".gitattributes");
  git(project, "commit", "-qm", "attributes");
  assert.deepEqual(await start(), pushed);
  for (const value of ["three", "four"]) {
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

test("a copy takes the project after a sync cut short", async (t) => {
  const { project, copy, mirrors, push, start, commit } = await pushFixture(t);
  // What the server does with a sync that failed.
  const failed = async () => {
    const error = await push().then(
      () => assert.fail("The push was not refused"),
      (reason: Error) => reason,
    );
    assert.match(error.message, /\[remote rejected\] main -> main/);
    mirrors.syncEnded("p1", error.message);
  };
  // Cut during the first one: a file is there, the copy has no commit yet.
  await mirrors.prepare({ projectId: "p1" });
  git(copy, "symbolic-ref", "HEAD", "refs/heads/main");
  await writeFile(join(copy, "shop.js"), "half");
  await failed();
  assert.deepEqual(await start(), pushed);
  mirrors.syncEnded("p1");
  assert.equal(git(copy, "status", "--porcelain"), "");

  // Cut during a later one: a new file is there, which no branch has.
  await writeFile(join(project, "cart.js"), "cart\n");
  await commit("two");
  await writeFile(join(copy, "cart.js"), "ca");
  await failed();
  assert.deepEqual(await start(), pushed);
  assert.equal(await readFile(join(copy, "cart.js"), "utf8"), "cart\n");
  assert.equal(git(copy, "branch", "--show-current"), "main");

  // Until a sync that works is known, the copy is checked out again, even
  // with nothing to push: its files may not be its branch's.
  assert.equal((await mirrors.prepare({ projectId: "p1" })).branch, null);
  assert.equal((await start()).checkouts, 1);
  mirrors.syncEnded("p1");
  assert.deepEqual(await start(), nothing);
  assert.equal(git(copy, "branch", "--show-current"), "main");
});

// Its branch came here for a pull request, then its agent went on: a push
// of what is here would take its commits and files away.
test("a push never replaces the work of a story on the server", async (t) => {
  const fixture = await pushFixture(t);
  const { project, copy, push, start, commit, during } = fixture;
  await start();
  const worktree = join(copy, "..", "story-1");
  git(copy, "worktree", "add", "-q", "-b", "story-1", worktree, "main");
  git(project, "fetch", "-q", copy, "+refs/heads/story-1:refs/heads/story-1");
  await writeFile(join(worktree, "work.js"), "work\n");
  git(worktree, "add", "-A");
  git(
    worktree,
    "-c",
    "user.name=Agent",
    "-c",
    "user.email=agent@example.com",
    "commit",
    "-qm",
    "the agent's work",
  );
  const untouched = async () => {
    assert.equal(git(worktree, "log", "-1", "--format=%s"), "the agent's work");
    assert.equal(git(worktree, "status", "--porcelain"), "");
    assert.equal(await readFile(join(worktree, "work.js"), "utf8"), "work\n");
  };

  // Another story starts from that branch: from what it is there.
  await commit("two");
  assert.deepEqual(
    await during(() => push([], "story-1")),
    pushed,
    "the rest is sent",
  );
  assert.equal(git(copy, "log", "-1", "--format=%s", "main"), "two");
  await untouched();
  assert.deepEqual(
    await during(() => push(["main", "story-1"], "story-1")),
    nothing,
    "a branch left alone is not one the copy lacks",
  );

  // The folder is on it, to try it: a story that follows the folder cannot
  // start, as the copy cannot be on it too. The rest is sent all the same:
  // a server of before starts the story whatever is said.
  await commit("three");
  git(project, "switch", "-q", "story-1");
  const refused = () =>
    assert.rejects(
      push(),
      /The project folder is on story-1, which a story on the server works on/,
    );
  assert.deepEqual(await during(refused), sent);
  assert.equal(git(copy, "log", "-1", "--format=%s", "main"), "three");
  assert.deepEqual(await during(refused), nothing);
  // One with a branch of its own starts from it as it is here.
  git(project, "switch", "-q", "main");
  await commit("four");
  git(project, "switch", "-q", "story-1");
  assert.deepEqual(await during(() => push([], "main")), sent);
  assert.equal(git(copy, "log", "-1", "--format=%s", "main"), "four");
  assert.deepEqual(await during(() => push([], "main")), nothing);
  // So does one that starts from what that story did: nothing to send.
  assert.deepEqual(await during(() => push([], "story-1")), nothing);
  assert.equal(git(copy, "branch", "--show-current"), "main");
  await untouched();

  // Its worktree gone, the branch is the project's again.
  git(copy, "worktree", "remove", worktree);
  git(project, "switch", "-q", "main");
  assert.deepEqual(await start(["story-1"]), pushed);
});

// Where the folder is matters only to a story that follows it.
for (const [where, leave, why] of [
  [
    "on no branch",
    (project: string) => git(project, "switch", "-q", "--detach"),
    /The project folder is on no branch/,
  ],
  [
    "on a branch with no commit",
    (project: string) => git(project, "switch", "-q", "--orphan", "empty"),
    /The project folder's branch, empty, cannot be sent/,
  ],
] as const)
  test(`with the project folder ${where}, a story that has its own branch is sent it`, async (t) => {
    const fixture = await pushFixture(t);
    const { project, copy, mirrors, push, start, commit, during } = fixture;
    const head = (branch: string) =>
      git(copy, "log", "-1", "--format=%s", branch);
    await start();
    git(project, "switch", "-q", "-c", "release");
    await commit("release one");
    leave(project);
    assert.deepEqual(
      await during(() => assert.rejects(push([]), why)),
      nothing,
    );

    // The copy stays on its branch: with no app, a story with none of its
    // own still starts from there.
    assert.deepEqual(await during(() => push([], "release")), sent);
    assert.equal(head("release"), "release one");
    assert.equal(git(copy, "branch", "--show-current"), "main");
    assert.deepEqual(await during(() => push([], "release")), nothing);

    // Off it, after a sync that failed, or with no commit yet, it goes to
    // the story's: it must be on one.
    mirrors.syncEnded("p1", "refused");
    assert.deepEqual(await during(() => push([], "release")), pushed);
    assert.equal(git(copy, "branch", "--show-current"), "release");
    mirrors.syncEnded("p1");
    assert.deepEqual(await during(() => push([], "release")), nothing);
    await rm(copy, { recursive: true });
    assert.deepEqual(await during(() => push([], "release")), pushed);
    assert.equal(git(copy, "branch", "--show-current"), "release");
    assert.equal(git(copy, "status", "--porcelain"), "");
    assert.equal(await mirrors.usable("p1"), true);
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

test("a Cloud Sandbox story's branch comes from its bundle, checked, into the project here", async () => {
  const { execFileSync } = await import("node:child_process");
  const { createHash } = await import("node:crypto");
  const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { fetchBundledBranch } = await import("./story-server-git.ts");
  const root = await mkdtemp(join(tmpdir(), "blame-cloud-branch-test-"));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  try {
    const here = join(root, "here");
    const sandbox = join(root, "sandbox");
    execFileSync("git", ["init", "--quiet", "--initial-branch=main", here]);
    git(here, "config", "user.email", "demo@example.com");
    git(here, "config", "user.name", "Demo");
    await writeFile(join(here, "a.ts"), "1\n");
    git(here, "add", ".");
    git(here, "commit", "--quiet", "-m", "first");
    execFileSync("git", ["clone", "--quiet", here, sandbox]);
    git(sandbox, "config", "user.email", "agent@example.com");
    git(sandbox, "config", "user.name", "Agent");
    git(sandbox, "checkout", "--quiet", "-b", "blame/story-1");
    await writeFile(join(sandbox, "a.ts"), "2\n");
    git(sandbox, "commit", "--quiet", "-am", "the story's work");
    const bundle = join(root, "story.bundle");
    git(
      sandbox,
      "bundle",
      "create",
      "--quiet",
      bundle,
      "blame/story-1",
      "^main",
    );
    const content = await readFile(bundle);
    const downloadUrl = `data:application/octet-stream;base64,${content.toString("base64")}`;
    const sha256 = createHash("sha256").update(content).digest("hex");
    await assert.rejects(
      fetchBundledBranch(here, "blame/story-1", {
        downloadUrl,
        sha256: "0".repeat(64),
      }),
      /checksum/,
    );
    await fetchBundledBranch(here, "blame/story-1", { downloadUrl, sha256 });
    assert.equal(
      git(here, "log", "-1", "--format=%s", "blame/story-1"),
      "the story's work",
    );
    await assert.rejects(
      fetchBundledBranch(here, "-bad", { downloadUrl, sha256 }),
      /not valid/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
