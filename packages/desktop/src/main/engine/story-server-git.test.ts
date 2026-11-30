import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer, type AddressInfo } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { projectMirrors } from "../../server/project-mirrors.ts";
import {
  approveHere,
  fetchBundledBranch,
  pullRequestHere,
  type GitHere,
  type GitServer,
} from "./story-server-git.ts";
import { pushProject } from "./story-server-sync.ts";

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

/** What a message says to run. */
const whatToRun = (error: Error) =>
  /then try again: (git .+)$/.exec(error.message)?.[1];
const run = (cwd: string, command: string | undefined) => {
  assert.ok(command, "The message says what to run");
  execFileSync("sh", ["-c", command], {
    cwd,
    stdio: "ignore",
    env: { ...process.env, GIT_MERGE_AUTOEDIT: "no" },
  });
};

/**
 * A story in a server's copy of a project, and its pull request opened from
 * here. `flow` is what Blame's own steps do in the branch's worktree here.
 */
async function storyToBring(t: { after(fn: () => Promise<void>): void }) {
  const directory = await mkdtemp(join(tmpdir(), "blame-story-bring-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const ssh = join(directory, "ssh");
  await writeFile(ssh, '#!/bin/bash\nexec sh -c "${@: -1}"\n');
  await chmod(ssh, 0o755);
  const branch = "blame/story-1-x";
  const project = join(directory, "project");
  const copy = join(directory, "projects", "p1");
  const agent = join(directory, "agent");
  const commit = async (cwd: string, name: string) => {
    await writeFile(join(cwd, `${name.replaceAll(" ", "-")}.js`), `${name}\n`);
    git(cwd, "add", "-A");
    const me = ["-c", "user.name=Me", "-c", "user.email=me@example.com"];
    git(cwd, ...me, "commit", "-qm", name);
  };
  git(directory, "init", "-q", "-b", "main", project);
  git(project, "config", "user.name", "Me");
  git(project, "config", "user.email", "me@example.com");
  await commit(project, "one");
  git(directory, "clone", "-q", project, copy);
  // The agent commits here too, where this computer may have no name.
  git(copy, "config", "user.name", "Me");
  git(copy, "config", "user.email", "me@example.com");
  git(copy, "checkout", "-q", "--detach");
  git(copy, "worktree", "add", "-q", "-b", branch, agent, "main");
  await commit(agent, "agent one");
  let flow = async (_worktree: string): Promise<unknown> => ({ url: "x" });
  const server: GitServer = {
    host: "vps",
    target: { host: "vps", controlPath: join(directory, "control"), ssh },
    projectsDirectory: join(directory, "projects"),
    request: async () => assert.fail("Nothing is asked of the server"),
    call: async () => ({ head: git(agent, "rev-parse", "HEAD") }),
  };
  const here: GitHere = {
    projectPath: () => project,
    api: () => undefined,
    log: () => undefined,
    localCall: (_method, input) =>
      flow((input as { worktree: string }).worktree),
  };
  return {
    project,
    agent,
    branch,
    commit,
    open: (does?: typeof flow) => {
      flow = does ?? (async () => ({ url: "x" }));
      return pullRequestHere(server, here, {
        projectId: "p1",
        repositoryRoot: project,
        worktree: agent,
        storyBranch: branch,
        title: "t",
        summary: "s",
        model: { providerId: "anthropic", modelId: "claude" },
      } as never);
    },
    /** The person's own commit, on the branch here. */
    add: async (name: string) => {
      git(project, "switch", "-q", branch);
      await commit(project, name);
      git(project, "switch", "-q", "main");
    },
    has: (name: string) =>
      git(project, "log", "--format=%s", branch).split("\n").includes(name),
  };
}

test("a story's branch brought again keeps what the person added to it here", async (t) => {
  const { agent, branch, project, commit, open, add, has } =
    await storyToBring(t);
  await open();
  await add("my fix");
  // Nothing new there.
  await open();
  assert.ok(has("my fix"));
  // The agent went on: neither is dropped, nor are they merged unseen.
  await commit(agent, "agent two");
  const before = git(project, "rev-parse", branch);
  const error = await open().then(
    () => assert.fail("It was brought"),
    (reason: Error) => reason,
  );
  assert.match(error.message, /has commits on this computer that its agent/);
  assert.equal(git(project, "rev-parse", branch), before);
  // What it says to do works, from the branch the folder is on, and keeps
  // them all. That merge is the person's: it is brought as it is, then kept
  // by the next ones.
  const command = whatToRun(error);
  assert.ok(command, error.message);
  execFileSync("sh", ["-c", command], {
    cwd: project,
    stdio: "ignore",
    env: { ...process.env, GIT_MERGE_AUTOEDIT: "no" },
  });
  assert.equal(git(project, "branch", "--show-current"), "main");
  const brought: string[] = [];
  for (let i = 0; i < 2; i += 1) {
    await open(async (worktree) => {
      brought.push(git(worktree, "log", "--format=%s"));
      return { url: "x" };
    });
    assert.ok(has("my fix") && has("agent two"));
  }
  for (const log of brought) assert.match(log, /my fix[^]*|agent two/);
  git(agent, "pull", "-q", "--no-rebase", "--no-edit", project, branch);

  // Once the agent has the person's commit, it is all brought again.
  await add("another fix");
  git(agent, "pull", "-q", project, branch);
  await commit(agent, "agent three");
  await open();
  assert.ok(has("another fix") && has("agent three"));
});

test("a story's branch with nothing added here is brought as its agent left it, its history rewritten or not", async (t) => {
  const { agent, project, branch, commit, open, has } = await storyToBring(t);
  await open();
  await commit(agent, "agent two");
  await open();
  git(agent, "reset", "-q", "--hard", "main");
  await commit(agent, "agent again");
  await open();
  assert.ok(has("agent again") && !has("agent one"));
  // Deleted here, then brought again.
  git(project, "branch", "-q", "-D", branch);
  await open();
  assert.ok(has("agent again"));
  // Fewer commits than before.
  git(agent, "reset", "-q", "--hard", "main");
  await open();
  assert.equal(has("agent again"), false);
});

const refused = (open: () => Promise<unknown>) =>
  open().then(
    () => assert.fail("It was brought"),
    (reason: Error) => reason,
  );

test("from where the folder is, what to run keeps both sides of a story's branch", async (t) => {
  for (const where of [
    "main",
    "the story's branch",
    "a commit",
    "a conflict",
  ]) {
    const { agent, project, branch, commit, open, add, has } =
      await storyToBring(t);
    await open();
    await add("my fix");
    await commit(agent, "agent two");
    if (where === "a conflict") {
      await writeFile(join(project, "x"), "");
      git(project, "switch", "-q", branch);
      await writeFile(join(project, "both.js"), "mine\n");
      git(project, "add", "-A");
      git(project, "commit", "-qm", "mine");
      git(project, "switch", "-q", "main");
      await writeFile(join(agent, "both.js"), "agent's\n");
      await commit(agent, "agent three");
    }
    // Where the person is after they added to it: Git brings nothing then.
    if (where === "the story's branch") {
      git(project, "switch", "-q", branch);
      const error = await refused(open);
      assert.match(
        error.message,
        /is checked out on this computer, in .*project\. Switch that folder to another branch, then try again\. If it is gone, run this in the project folder instead: git worktree prune$/,
      );
      git(project, "switch", "-q", "main");
    }
    if (where === "a commit") git(project, "switch", "-q", "--detach");
    const before = git(project, "rev-parse", "HEAD");
    const on = git(project, "branch", "--show-current");
    const command = whatToRun(await refused(open));
    if (where === "a conflict") {
      assert.throws(() => run(project, command));
      await writeFile(join(project, "both.js"), "both\n");
      git(project, "add", "-A");
      git(project, "commit", "-qm", "joined");
      // What is left of it.
      run(project, command?.split(" && ").at(-1));
    } else run(project, command);
    assert.equal(git(project, "rev-parse", "HEAD"), before, where);
    assert.equal(git(project, "branch", "--show-current"), on, where);
    await open();
    assert.ok(has("my fix") && has("agent two"), where);
  }
});

test("what to run goes back to a branch of any name, and runs no part of it", async (t) => {
  for (const name of [
    "feat(cart)/add",
    "a&b",
    "it's",
    "x$HOME",
    "v1;touch${IFS}ran",
  ]) {
    const { agent, project, commit, open, add, has } = await storyToBring(t);
    await open();
    await add("my fix");
    await commit(agent, "agent two");
    git(project, "switch", "-q", "-c", name);
    run(project, whatToRun(await refused(open)));
    assert.equal(git(project, "branch", "--show-current"), name);
    assert.equal(git(project, "status", "--porcelain"), "", name);
    await open();
    assert.ok(has("my fix") && has("agent two"), name);
  }
});

test("a second flow on a branch waits for the first, whose work is never offered to be removed", async (t) => {
  const { agent, project, branch, commit, open, has } = await storyToBring(t);
  let first = "";
  await open(async (worktree) => {
    first = worktree;
    await writeFile(join(worktree, "unsaved"), "being resolved\n");
    const error = await refused(open);
    assert.equal(
      error.message,
      `An Approve & Merge or Open PR of ${branch} is already running on this computer. Wait until it ends.`,
    );
    assert.equal(
      await readFile(join(worktree, "unsaved"), "utf8"),
      "being resolved\n",
    );
    return { url: "x" };
  });
  assert.ok(first);
  assert.ok(!git(project, "worktree", "list").includes(first));
  await commit(agent, "agent two");
  await open();
  assert.ok(has("agent two"));
  // The branch's folder is gone: what it says frees it.
  const gone = `${project}-gone`;
  git(project, "worktree", "add", "-q", gone, branch);
  await rm(gone, { recursive: true });
  const { message } = await refused(open);
  run(project, /instead: (git .+)$/.exec(message)?.[1]);
  await open();
});

test("a flow that was cut short is said, with how to clear what it left", async (t) => {
  for (const gone of [false, true]) {
    const { agent, project, branch, commit, open, has } = await storyToBring(t);
    await open();
    // Blame stopped in its own worktree of the branch.
    const left = join(
      await realpath(tmpdir()),
      `blame-server-story-${gone}-it's`,
    );
    t.after(() => rm(left, { recursive: true, force: true }));
    await rm(left, { recursive: true, force: true });
    git(project, "worktree", "add", "-q", left, branch);
    if (gone) await rm(left, { recursive: true });
    await commit(agent, "agent two");
    const error = await refused(open);
    assert.match(
      error.message,
      /Approve & Merge or Open PR that was cut short/,
    );
    assert.match(error.message, /If none runs on this computer/);
    run(project, whatToRun(error));
    await open();
    assert.ok(has("agent two"), `gone: ${gone}`);
  }
});

test("a story's branch that a Blame of before brought is its agent's, until the person adds to it", async (t) => {
  const { agent, project, branch, commit, open, add, has } =
    await storyToBring(t);
  const forget = () =>
    git(project, "config", "--unset", `branch.${branch}.blameleft`);
  await open();
  forget();
  git(agent, "commit", "-q", "--amend", "-m", "agent one, amended");
  await open();
  assert.ok(has("agent one, amended") && !has("agent one"));
  forget();
  await add("my fix");
  git(agent, "commit", "-q", "--amend", "-m", "agent one, again");
  await assert.rejects(open(), /has commits on this computer/);
  assert.ok(has("my fix"));
  // Moved since by a tool that says nothing of it in the log.
  git(project, "branch", "-q", "-D", branch);
  await open();
  forget();
  const mine = git(
    project,
    "commit-tree",
    `${branch}^{tree}`,
    "-p",
    branch,
    "-m",
    "mine, said nowhere",
  );
  await writeFile(join(project, ".git", "refs", "heads", branch), `${mine}\n`);
  git(agent, "commit", "-q", "--amend", "-m", "agent one, once more");
  await assert.rejects(open(), /has commits on this computer/);
  assert.ok(has("mine, said nowhere"));
  // One of that name that Blame never brought.
  git(project, "branch", "-q", "-D", branch);
  git(project, "branch", branch, "main");
  await commit(project, "main moves");
  await add("mine from the start");
  await assert.rejects(open(), /has commits on this computer/);
  assert.ok(has("mine from the start"));
});

test("what Blame's own merge made of a story's branch here is not the person's, and theirs never becomes Blame's", async (t) => {
  const { agent, project, commit, open, add, has } = await storyToBring(t);
  // A merge of the target, then the rest of the flow failed.
  const merge = async (worktree: string) => {
    git(worktree, "merge", "-q", "--no-edit", "main");
    await commit(worktree, "chore exclude runtime environment files");
    throw new Error("the push was refused");
  };
  await commit(project, "main moves");
  await assert.rejects(open(merge), /the push was refused/);
  assert.ok(has("main moves"));
  await commit(agent, "agent two");
  await open();
  assert.ok(has("agent two") && !has("main moves"));

  // The same, with a commit of the person's under that merge.
  await add("my fix");
  await commit(project, "main moves again");
  await assert.rejects(open(merge), /the push was refused/);
  await commit(agent, "agent three");
  await assert.rejects(open(), /has commits on this computer/);
  assert.ok(has("my fix"));
});

test("a Cloud Sandbox story's branch comes from its bundle, checked, into the project here", async () => {
  const { execFileSync } = await import("node:child_process");
  const { createHash } = await import("node:crypto");
  const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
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
    // What the person added since is kept there too.
    git(here, "switch", "--quiet", "blame/story-1");
    await writeFile(join(here, "b.ts"), "mine\n");
    git(here, "add", ".");
    git(here, "commit", "--quiet", "-m", "my fix");
    git(here, "switch", "--quiet", "-");
    await fetchBundledBranch(here, "blame/story-1", { downloadUrl, sha256 });
    assert.equal(
      git(here, "log", "-1", "--format=%s", "blame/story-1"),
      "my fix",
    );
    await assert.rejects(
      fetchBundledBranch(here, "-bad", { downloadUrl, sha256 }),
      /not valid/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
