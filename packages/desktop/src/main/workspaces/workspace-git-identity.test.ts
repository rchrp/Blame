import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  githubRepository,
  readGitRepositoryIdentity,
  repositoryAddress,
} from "./workspace-git-identity.ts";

const run = promisify(execFile);
const identityEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "Blame",
  GIT_AUTHOR_EMAIL: "blame@example.com",
  GIT_COMMITTER_NAME: "Blame",
  GIT_COMMITTER_EMAIL: "blame@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

async function git(cwd: string, ...args: string[]) {
  return (await run("git", args, { cwd, env: identityEnv })).stdout;
}

async function repository(t: { after(fn: () => Promise<void>): void }) {
  const dir = await mkdtemp(join(tmpdir(), "blame-identity-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  await git(dir, "init", "-q", "-b", "main");
  return dir;
}

async function commit(cwd: string, file: string) {
  await writeFile(join(cwd, file), file);
  await git(cwd, "add", file);
  await git(cwd, "commit", "-q", "-m", file);
}

function identity(cwd: string) {
  return readGitRepositoryIdentity((args) => git(cwd, ...args));
}

const kinds = (keys: string[], kind: string) =>
  keys.filter((key) => key.startsWith(`${kind}:`));

test("an SSH and an HTTPS clone of one repository share their keys", async (t) => {
  const ssh = await repository(t);
  await commit(ssh, "a");
  await git(ssh, "remote", "add", "origin", "git@github.com:rchrp/Blame.git");
  const https = await repository(t);
  await git(https, "remote", "add", "origin", "https://github.com/rchrp/blame");

  const fromSsh = await identity(ssh);
  const fromHttps = await identity(https);
  assert.deepEqual(
    kinds(fromSsh.keys, "origin"),
    kinds(fromHttps.keys, "origin"),
  );
  assert.deepEqual(
    kinds(fromSsh.keys, "remote"),
    kinds(fromHttps.keys, "remote"),
  );
  // The fingerprint of earlier versions told them apart: the reason for keys.
  assert.notEqual(fromSsh.fingerprint, fromHttps.fingerprint);
});

test("the fingerprint stays what earlier versions computed", async (t) => {
  const dir = await repository(t);
  await git(dir, "remote", "add", "origin", "git@github.com:rchrp/Blame.git");
  // The account's Blame project since 2026-10-27 holds this fingerprint.
  assert.match((await identity(dir)).fingerprint ?? "", /^git:492b59c3/);

  const local = await repository(t);
  await commit(local, "a");
  const root = (await git(local, "rev-list", "--max-parents=0", "HEAD")).trim();
  const { createHash } = await import("node:crypto");
  assert.equal(
    (await identity(local)).fingerprint,
    `git:${createHash("sha256").update(`root-commits\n${root}`).digest("hex")}`,
  );
});

test("the first commit outlives a moved repository and a new remote", async (t) => {
  const dir = await repository(t);
  await commit(dir, "a");
  await commit(dir, "b");
  await git(dir, "remote", "add", "origin", "git@github.com:AZERK0/Blame.git");
  const before = await identity(dir);

  await git(
    dir,
    "remote",
    "set-url",
    "origin",
    "git@github.com:rchrp/Blame.git",
  );
  await git(dir, "remote", "add", "upstream", "https://github.com/other/Blame");
  const after = await identity(dir);

  assert.equal(kinds(before.keys, "root").length, 1);
  assert.deepEqual(kinds(after.keys, "root"), kinds(before.keys, "root"));
  assert.notDeepEqual(
    kinds(after.keys, "origin"),
    kinds(before.keys, "origin"),
  );
  assert.equal(kinds(after.keys, "remote").length, 2);
});

test("a history merged in from elsewhere adds no first commit", async (t) => {
  const dir = await repository(t);
  await commit(dir, "a");
  const own = await identity(dir);
  await git(dir, "checkout", "-q", "--orphan", "imported");
  await git(dir, "rm", "-q", "-rf", ".");
  await commit(dir, "b");
  await git(dir, "checkout", "-q", "main");
  await git(
    dir,
    "merge",
    "-q",
    "--allow-unrelated-histories",
    "-m",
    "m",
    "imported",
  );

  assert.deepEqual(
    kinds((await identity(dir)).keys, "root"),
    kinds(own.keys, "root"),
  );
});

test("an orphan branch keeps the default branch's first commit", async (t) => {
  const source = await repository(t);
  await commit(source, "a");
  const clone = await mkdtemp(join(tmpdir(), "blame-identity-clone-"));
  t.after(() => rm(clone, { force: true, recursive: true }));
  await git(clone, "clone", "-q", source, ".");
  const main = await identity(clone);
  await git(clone, "checkout", "-q", "--orphan", "gh-pages");
  await git(clone, "rm", "-q", "-rf", ".");
  await commit(clone, "page");

  const pages = await identity(clone);
  for (const root of kinds(main.keys, "root"))
    assert.ok(pages.keys.includes(root));
  // A local path says nothing about the code on another computer.
  assert.deepEqual(kinds(main.keys, "remote"), []);
});

test("a shallow clone gives no first commit", async (t) => {
  const source = await repository(t);
  await commit(source, "a");
  await commit(source, "b");
  const clone = await mkdtemp(join(tmpdir(), "blame-identity-shallow-"));
  t.after(() => rm(clone, { force: true, recursive: true }));
  await git(clone, "clone", "-q", "--depth", "1", `file://${source}`, ".");

  assert.deepEqual(kinds((await identity(clone)).keys, "root"), []);
});

test("an empty repository has no identity yet", async (t) => {
  const dir = await repository(t);
  assert.deepEqual(await identity(dir), {
    fingerprint: null,
    keys: [],
    github: [],
  });
});

test("the GitHub repositories come from the remotes, origin first, in their own case", async (t) => {
  const dir = await repository(t);
  await git(dir, "remote", "add", "a-fork", "git@github.com:me/Blame.git");
  await git(dir, "remote", "add", "origin", "https://github.com/rchrp/Blame");
  await git(dir, "remote", "add", "mirror", "git@github.com:RCHRP/blame.git");
  await git(dir, "remote", "add", "lab", "git@gitlab.com:rchrp/Blame.git");

  assert.deepEqual((await identity(dir)).github, [
    { owner: "rchrp", name: "Blame" },
    { owner: "me", name: "Blame" },
  ]);
});

test("a GitHub repository is read from every way of writing its remote", () => {
  for (const url of [
    "git@github.com:rchrp/Blame.git",
    "https://user:token@www.github.com/rchrp/Blame.git/",
    "ssh://git@ssh.github.com:443/rchrp/Blame.git",
    "git@github.com-work:rchrp/Blame.git",
  ]) {
    assert.deepEqual(
      githubRepository(url),
      { owner: "rchrp", name: "Blame" },
      url,
    );
  }
  for (const url of [
    "https://github.com/rchrp",
    "https://github.com/rchrp/Blame/tree/main",
    "https://gitlab.com/rchrp/Blame",
    "/Users/me/code/app",
  ]) {
    assert.equal(githubRepository(url), undefined, url);
  }
});

test("a remote's address keeps its host and path only", () => {
  const same = [
    "git@github.com:rchrp/Blame.git",
    "https://github.com/rchrp/Blame",
    "https://user:token@www.github.com/rchrp/blame.git/",
    "ssh://git@github.com:22/rchrp/Blame.git",
    "ssh://git@ssh.github.com:443/rchrp/Blame.git",
    "git@github.com-work:rchrp/Blame.git",
    "git+ssh://git@github.com/rchrp/Blame",
    "git://github.com/rchrp/Blame.git",
  ];
  for (const url of same) {
    assert.equal(repositoryAddress(url), "github.com/rchrp/blame", url);
  }
  assert.equal(
    repositoryAddress("git@gitlab.com:group/sub/project.git"),
    "gitlab.com/group/sub/project",
  );
  for (const url of [
    "https://dev.azure.com/org/proj/_git/repo",
    "git@ssh.dev.azure.com:v3/org/proj/repo",
    "https://org.visualstudio.com/DefaultCollection/proj/_git/repo",
  ]) {
    assert.equal(repositoryAddress(url), "dev.azure.com/org/proj/repo", url);
  }
  for (const local of [
    "/Users/me/code/app",
    "../app",
    "file:///Users/me/code/app",
    "C:\\code\\app",
    "C:/code/app",
    "",
  ]) {
    assert.equal(repositoryAddress(local), undefined, local);
  }
});
