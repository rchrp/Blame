import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { projectMirrors } from "./project-mirrors.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

test("a project's copy takes the app's pushes, its branch and the identity its stories commit with", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-mirrors-"));
  try {
    const mirrors = projectMirrors(join(directory, "server"));
    const project = join(directory, "project");
    execFileSync("git", ["init", "-q", "-b", "main", project]);
    await writeFile(join(project, "index.js"), "export const shop = 1\n");
    git(project, "add", "-A");
    git(
      project,
      "-c",
      "user.name=Me",
      "-c",
      "user.email=me@example.com",
      "commit",
      "-qm",
      "one",
    );

    const { path } = await mirrors.prepare({
      projectId: "project-1",
      identity: { name: "Me", email: "me@example.com" },
    });
    assert.equal(mirrors.projectOf(path), "project-1");
    assert.equal(mirrors.projectOf(join(path, "src")), undefined);
    git(project, "push", "-q", "--force", path, "main:refs/heads/main");
    await mirrors.checkout({ projectId: "project-1", branch: "main" });
    assert.equal(git(path, "branch", "--show-current"), "main");
    assert.equal(git(path, "config", "user.email"), "me@example.com");

    // The branch it is on moves with the next push, its files with it.
    await writeFile(join(project, "index.js"), "export const shop = 2\n");
    git(
      project,
      "-c",
      "user.name=Me",
      "-c",
      "user.email=me@example.com",
      "commit",
      "-qam",
      "two",
    );
    git(project, "push", "-q", "--force", path, "main:refs/heads/main");
    assert.equal(
      await readFile(join(path, "index.js"), "utf8"),
      "export const shop = 2\n",
    );
    // Prepared again, it is the same copy, and says what it has.
    const head = git(project, "rev-parse", "main");
    assert.deepEqual(await mirrors.prepare({ projectId: "project-1" }), {
      path,
      heads: { main: head },
      branch: "main",
      taken: [],
    });
    assert.equal(git(path, "log", "--format=%s", "-1"), "two");
    // Files that are not its branch's are not said to be.
    git(path, "branch", "release/1");
    await writeFile(join(path, "index.js"), "changed\n");
    const changed = await mirrors.prepare({ projectId: "project-1" });
    assert.deepEqual(changed.heads, { main: head, "release/1": head });
    assert.equal(changed.branch, null);
    await mirrors.checkout({ projectId: "project-1", branch: "main" });
    const restored = await mirrors.prepare({ projectId: "project-1" });
    assert.equal(restored.branch, "main");

    // The branches its stories' worktrees are on, whatever their folders'
    // names, and not its own; said as well while its files are changed.
    git(path, "worktree", "add", "-q", "-b", "story/1", join(directory, "a b"));
    git(path, "worktree", "add", "-q", "-b", "story-2", join(directory, "c"));
    git(path, "worktree", "add", "-q", "--detach", join(directory, "d"));
    const { taken } = await mirrors.prepare({ projectId: "project-1" });
    assert.deepEqual(taken.sort(), ["story-2", "story/1"]);
    await writeFile(join(path, "index.js"), "changed again\n");
    const busy = await mirrors.prepare({ projectId: "project-1" });
    assert.equal(busy.branch, null);
    assert.deepEqual(busy.taken.sort(), ["story-2", "story/1"]);
    await mirrors.checkout({ projectId: "project-1", branch: "main" });
    // So are they when the rest cannot be read, and everything else is sent.
    const index = join(path, ".git", "index");
    const kept = await readFile(index);
    await writeFile(index, "not an index");
    const unread = await mirrors.prepare({ projectId: "project-1" });
    assert.deepEqual(Object.keys(unread).sort(), ["path", "taken"]);
    assert.deepEqual(unread.taken.sort(), ["story-2", "story/1"]);
    await writeFile(index, kept);

    assert.throws(() => mirrors.pathOf("../escape"), /not valid/);
    await assert.rejects(
      mirrors.checkout({ projectId: "project-1", branch: "--upload-pack=x" }),
      /not valid/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a copy can be started from once it has a commit, and not while its last sync failed", async () => {
  const directory = await mkdtemp(join(tmpdir(), "blame-mirrors-"));
  try {
    const mirrors = projectMirrors(directory);
    const path = mirrors.pathOf("p");
    assert.equal(await mirrors.usable("p"), false);
    // With no copy, a failure has nothing to be kept with.
    mirrors.syncEnded("p", "refused");
    assert.equal(await mirrors.usable("p"), false);
    // A folder that is no copy, in one that has commits: not a copy either.
    git(directory, "init", "-q");
    git(
      directory,
      "-c",
      "user.name=Me",
      "-c",
      "user.email=me@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "around",
    );
    await mkdir(path, { recursive: true });
    assert.equal(await mirrors.usable("p"), false);

    await mirrors.prepare({
      projectId: "p",
      identity: { name: "Me", email: "me@example.com" },
    });
    assert.equal(await mirrors.usable("p"), false);
    git(path, "commit", "-q", "--allow-empty", "-m", "one");
    assert.equal(await mirrors.usable("p"), true);

    // Kept for a server that starts again, for its user only.
    mirrors.syncEnded("p", "no space left");
    await assert.rejects(projectMirrors(directory).usable("p"), {
      message: "no space left",
    });
    const kept = join(path, ".git", "blame-sync-failed");
    assert.equal((await stat(kept)).mode & 0o777, 0o600);
    // Written on a full disk, its reason may be missing: it still failed.
    await writeFile(kept, "");
    await assert.rejects(mirrors.usable("p"), /could not be sent/);
    mirrors.syncEnded("p");
    mirrors.syncEnded("p");
    assert.equal(await projectMirrors(directory).usable("p"), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
