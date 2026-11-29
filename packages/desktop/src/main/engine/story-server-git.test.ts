import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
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
