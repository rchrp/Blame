import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { agentProjectState, importAgentProject } from "./agent-project.js";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// A project with history on its target branch, bundled as the app does.
async function project() {
  const root = await mkdtemp(join(tmpdir(), "blame-agent-project-"));
  const repository = join(root, "repository");
  await mkdir(repository);
  git(repository, "init", "--quiet", "--initial-branch=develop");
  git(repository, "config", "user.email", "demo@example.com");
  git(repository, "config", "user.name", "Demo");
  await writeFile(join(repository, "index.ts"), "export const a = 1\n");
  git(repository, "add", ".");
  git(repository, "commit", "--quiet", "-m", "first");
  await writeFile(join(repository, "index.ts"), "export const a = 2\n");
  git(repository, "commit", "--quiet", "-am", "second");
  const bundle = join(root, "project.bundle");
  git(repository, "bundle", "create", "--quiet", bundle, "develop");
  const content = await readFile(bundle);
  const me = { uid: process.getuid!(), gid: process.getgid!() };
  const paths = {
    workspace: join(root, "workspace"),
    marker: join(root, "runtime", "agent-project.json"),
    bundle: join(root, "runtime", "agent-project.bundle"),
    agentGitConfig: join(root, "agent-home", ".gitconfig"),
  };
  const request = {
    downloadUrl: "https://s3.example.test/project.bundle",
    sha256: createHash("sha256").update(content).digest("hex"),
    size: content.length,
    storyId: "story-1",
    gitName: "Demo Person",
    gitEmail: "demo@example.com",
    targetBranch: "develop",
    branch: "blame/story-US-001-greeting",
  };
  const dependencies = {
    paths,
    identities: async () => ({ project: me, agent: me }),
    download: async () => content,
  };
  return { root, repository, paths, request, dependencies };
}

test("the project's target branch, with its history, becomes the story's branch in the workspace", async () => {
  const { root, repository, paths, request, dependencies } = await project();
  try {
    await mkdir(paths.workspace);
    await writeFile(join(paths.workspace, "stale"), "from before");
    const imported = await importAgentProject(request, dependencies);
    assert.equal(imported.imported, true);
    assert.equal(imported.head, git(repository, "rev-parse", "develop"));
    assert.equal(
      git(paths.workspace, "branch", "--show-current"),
      "blame/story-US-001-greeting",
    );
    assert.equal(
      git(paths.workspace, "log", "--format=%s").split("\n").length,
      2,
    );
    // No remote: the agent pushes to the project's own one.
    assert.equal(git(paths.workspace, "remote"), "");
    assert.equal(
      await readFile(join(paths.workspace, "index.ts"), "utf8"),
      "export const a = 2\n",
    );
    await assert.rejects(stat(join(paths.workspace, "stale")));
    // The files are the runtime group's to write; .git is not.
    const mode = async (path: string) => (await stat(path)).mode & 0o7777;
    assert.equal((await mode(paths.workspace)) & 0o2070, 0o2070);
    assert.equal(
      (await mode(join(paths.workspace, "index.ts"))) & 0o060,
      0o060,
    );
    assert.equal((await mode(join(paths.workspace, ".git"))) & 0o022, 0);
    assert.equal(
      (await mode(join(paths.workspace, ".git", "HEAD"))) & 0o022,
      0,
    );
    const gitConfig = await readFile(paths.agentGitConfig, "utf8");
    assert.match(gitConfig, new RegExp(`directory = ${paths.workspace}`));
    assert.match(
      gitConfig,
      /\[user\]\n\tname = Demo Person\n\temail = demo@example.com/,
    );
    assert.deepEqual(await agentProjectState(paths), {
      storyId: "story-1",
      branch: "blame/story-US-001-greeting",
      targetBranch: "develop",
      head: imported.head,
    });
    // The bundle is not kept.
    await assert.rejects(stat(paths.bundle));

    // A second import keeps the agent's work; another story's is refused.
    await writeFile(join(paths.workspace, "index.ts"), "export const a = 3\n");
    const again = await importAgentProject(request, dependencies);
    assert.equal(again.imported, false);
    assert.equal(
      await readFile(join(paths.workspace, "index.ts"), "utf8"),
      "export const a = 3\n",
    );
    await assert.rejects(
      importAgentProject({ ...request, storyId: "story-2" }, dependencies),
      { runnerCode: "AGENT_PROJECT_OTHER_STORY" },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a bundle that does not match, or a bad branch, leaves the workspace as it was", async () => {
  const { root, paths, request, dependencies } = await project();
  try {
    await mkdir(paths.workspace);
    await writeFile(join(paths.workspace, "kept"), "x");
    // A bundle says its branch; only GitHub has a default one to take.
    await assert.rejects(
      importAgentProject({ ...request, targetBranch: undefined }, dependencies),
      { runnerCode: "INVALID_AGENT_PROJECT" },
    );
    await assert.rejects(
      importAgentProject({ ...request, sha256: "0".repeat(64) }, dependencies),
      { runnerCode: "AGENT_PROJECT_HASH_MISMATCH" },
    );
    for (const branch of ["-delete", "../escape", "a..b", "x.lock", ""])
      await assert.rejects(
        importAgentProject({ ...request, branch }, dependencies),
        { runnerCode: "INVALID_AGENT_PROJECT" },
      );
    await assert.rejects(
      importAgentProject({ ...request, targetBranch: "missing" }, dependencies),
      { runnerCode: "AGENT_PROJECT_GIT_FAILED" },
    );
    assert.equal(await readFile(join(paths.workspace, "kept"), "utf8"), "x");
    assert.equal(await agentProjectState(paths), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the story's branch since the import goes back as a small bundle the person's computer can fetch", async () => {
  const { exportAgentProject } = await import("./agent-project.js");
  const { root, repository, paths, request, dependencies } = await project();
  try {
    await importAgentProject(request, {
      ...dependencies,
      paths: { ...paths, exported: join(root, "runtime", "export.bundle") },
    });
    const exportPaths = {
      ...paths,
      exported: join(root, "runtime", "export.bundle"),
    };
    git(paths.workspace, "config", "user.email", "agent@example.com");
    git(paths.workspace, "config", "user.name", "Agent");
    await writeFile(join(paths.workspace, "index.ts"), "export const a = 3\n");
    git(paths.workspace, "commit", "--quiet", "-am", "greet people");
    const exported = await exportAgentProject(
      { branch: "blame/story-US-001-greeting" },
      { ...dependencies, paths: exportPaths },
    );
    assert.equal(exported.head, git(paths.workspace, "rev-parse", "HEAD"));
    assert.match(exported.sha256, /^[a-f0-9]{64}$/);
    // The person's repository has the target branch: it fetches the story's.
    git(
      repository,
      "fetch",
      "--quiet",
      join(root, "runtime", "export.bundle"),
      "+refs/heads/blame/story-US-001-greeting:refs/heads/blame/story-US-001-greeting",
    );
    assert.equal(
      git(
        repository,
        "log",
        "-1",
        "--format=%s",
        "blame/story-US-001-greeting",
      ),
      "greet people",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("with no app, a project on GitHub is cloned with a read token: a bad repository or token is refused first", async () => {
  const { root, paths, request, dependencies } = await project();
  try {
    const { downloadUrl: _url, sha256: _sha, size: _size, ...rest } = request;
    for (const github of [
      { repository: "owner/repo; rm -rf /", token: "ghs_" + "a".repeat(36) },
      { repository: "../repo", token: "ghs_" + "a".repeat(36) },
      { repository: "owner/repo", token: "short" },
      {
        repository: "owner/repo",
        token: "ghs_with spaces and more characters",
      },
    ])
      await assert.rejects(
        importAgentProject({ ...rest, github }, dependencies),
        { runnerCode: "INVALID_AGENT_PROJECT" },
      );
    assert.equal(await agentProjectState(paths), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
