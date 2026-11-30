import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

    assert.throws(() => mirrors.pathOf("../escape"), /not valid/);
    await assert.rejects(
      mirrors.checkout({ projectId: "project-1", branch: "--upload-pack=x" }),
      /not valid/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
