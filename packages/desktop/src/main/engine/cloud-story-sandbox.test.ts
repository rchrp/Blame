import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  cloudStoryBranch,
  wakeCloudStory,
  type CloudSandboxDeps,
} from "./cloud-story-sandbox.ts";

const story = {
  storyId: "story-1",
  projectId: "project-1",
  title: "Casual greeting!",
  targetBranch: "main",
};

async function project() {
  const path = await mkdtemp(join(tmpdir(), "blame-cloud-story-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: path, encoding: "utf8" });
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.email", "demo@example.com");
  git("config", "user.name", "Demo Person");
  await writeFile(join(path, "index.ts"), "export {}\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "first");
  return path;
}

function harness(
  path: string,
  options: {
    session?: "none" | "suspended" | "failed";
    setup?: unknown;
  } = {},
) {
  const calls: Array<{ action?: string; body?: unknown; url: string }> = [];
  let imported = false;
  const sessions = { created: 0, resumed: 0, destroyed: 0 };
  const setups: unknown[] = [];
  const deps: CloudSandboxDeps = {
    api: () => ({ url: "https://api.blame.test/api/v1", token: "app-token" }),
    previews: {
      find: async () =>
        options.session === "none"
          ? null
          : {
              id: "session-1",
              state: {
                host: options.session ?? "running",
              },
            },
      create: async (_story, _path, setup) => {
        setups.push(setup);
        sessions.created += 1;
        return { id: "session-1", state: { host: "running" } };
      },
      command: async (_id, { type }) => {
        if (type === "destroy-host") sessions.destroyed += 1;
        else sessions.resumed += 1;
        return { id: "session-1", state: { host: "resuming" } };
      },
      get: async () => ({ id: "session-1", state: { host: "running" } }),
    },
    projectPath: () => path,
    githubAccess: async () => "write",
    git: async (cwd, args) =>
      execFileSync("git", args, { cwd, encoding: "utf8" }),
    log: () => undefined,
    fetch: (async (url: string, init: RequestInit) => {
      if (init.method === "PUT") {
        calls.push({ url, action: "upload" });
        return new Response("", { status: 200 });
      }
      assert.equal(
        new Headers(init.headers).get("Authorization"),
        "Bearer app-token",
      );
      if (url.endsWith("/projects/project-1/initialization"))
        return new Response(
          JSON.stringify({
            data: {
              initialization:
                "setup" in options
                  ? options.setup
                  : {
                      status: "done",
                      previewManifest: { services: [] },
                      databaseMode: "compose",
                    },
            },
          }),
        );
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      calls.push({ url, action: String(body.action), body });
      const answer =
        body.action === "project-status"
          ? { project: imported ? { storyId: "story-1" } : null }
          : body.action === "project-prepare"
            ? {
                artifactId: "artifact-1",
                url: "https://s3.example.test/put",
                headers: { "content-type": "application/octet-stream" },
              }
            : body.action === "project-import"
              ? ((imported = true), { imported: true })
              : { url: "wss://sb-43901.vercel.run", capability: "cap" };
      return new Response(JSON.stringify({ data: answer }));
    }) as typeof fetch,
    wakeTimeoutMs: 10_000,
  };
  return { calls, deps, sessions, setups };
}

test("a cloud story's sandbox gets its project once, then its agent is dialed with a capability", async () => {
  const path = await project();
  try {
    const { calls, deps } = harness(path);
    const target = await wakeCloudStory(story, deps);
    assert.deepEqual(target, {
      url: "wss://sb-43901.vercel.run",
      headers: { "x-blame-preview-capability": "cap" },
      sessionId: "session-1",
    });
    assert.deepEqual(
      calls.map(({ action }) => action),
      [
        "project-status",
        "project-prepare",
        "upload",
        "project-import",
        "start",
      ],
    );
    const prepared = calls[1]!.body as { sha256: string; size: number };
    assert.match(prepared.sha256, /^[a-f0-9]{64}$/);
    assert.ok(prepared.size > 0);
    assert.deepEqual(calls[3]!.body, {
      action: "project-import",
      artifactId: "artifact-1",
      targetBranch: "main",
      branch: "blame/story-story-1-casual-greeting",
      gitName: "Demo Person",
      gitEmail: "demo@example.com",
    });
    // Woken again: the project is there, only the agent is reached.
    calls.length = 0;
    await wakeCloudStory(story, deps);
    assert.deepEqual(
      calls.map(({ action }) => action),
      ["project-status", "start"],
    );
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test("a story with no session gets one, and a sleeping sandbox is woken first", async () => {
  const path = await project();
  try {
    const created = harness(path, { session: "none" });
    await wakeCloudStory(story, created.deps);
    assert.equal(created.sessions.created, 1);
    const sleeping = harness(path, { session: "suspended" });
    await wakeCloudStory(story, sleeping.deps);
    assert.equal(sleeping.sessions.resumed, 1);
    // One that cannot wake is made again before its agent ever started, and
    // only woken again, never replaced, once it has its work.
    const unused = harness(path, { session: "failed" });
    await wakeCloudStory(story, unused.deps);
    assert.deepEqual(unused.sessions, { created: 1, resumed: 0, destroyed: 1 });
    const worked = harness(path, { session: "failed" });
    await wakeCloudStory({ ...story, session: "s" }, worked.deps);
    assert.deepEqual(worked.sessions, { created: 0, resumed: 1, destroyed: 0 });
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test("a cloud story needs an account, and a branch is named from its title until it has one", async () => {
  const path = await project();
  try {
    const { deps } = harness(path);
    await assert.rejects(
      wakeCloudStory(story, { ...deps, api: () => undefined }),
      /Sign in to Blame/,
    );
    assert.equal(
      cloudStoryBranch({ ...story, branch: "blame/kept" }),
      "blame/kept",
    );
    assert.equal(
      cloudStoryBranch({ ...story, title: "!!!" }),
      "blame/story-story-1-story",
    );
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test("with no branch chosen, the project comes from the branch it is on", async () => {
  const path = await project();
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: path });
    git("checkout", "--quiet", "-b", "trunk");
    git("branch", "--quiet", "-D", "main");
    const { calls, deps } = harness(path);
    await wakeCloudStory({ ...story, targetBranch: null }, deps);
    assert.equal(
      (calls[3]!.body as { targetBranch: string }).targetBranch,
      "trunk",
    );
    await assert.rejects(
      wakeCloudStory(story, harness(path).deps),
      /The story's branch main could not be read/,
    );
    git("checkout", "--quiet", "--detach");
    await assert.rejects(
      wakeCloudStory({ ...story, targetBranch: null }, harness(path).deps),
      /on no branch/,
    );
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test("a refusal is said in its own words, and a story that left the queue gets no agent", async () => {
  const path = await project();
  try {
    const { deps } = harness(path);
    const refusing = {
      ...deps,
      fetch: (async () =>
        new Response(
          JSON.stringify({
            failure: {
              code: "ENGINE_START_FAILED",
              message: "Preview engine is not prepared.",
            },
          }),
          { status: 422 },
        )) as unknown as typeof fetch,
    };
    await assert.rejects(wakeCloudStory(story, refusing), {
      message:
        "The cloud sandbox refused project-status (422): Preview engine is not prepared.",
    });
    const left = harness(path, { session: "none" });
    await assert.rejects(
      wakeCloudStory(story, { ...left.deps, needed: () => false }),
      /no longer needs/,
    );
    assert.equal(left.sessions.created, 0);
    assert.deepEqual(left.calls, []);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

// A project's folder has no setup files (its .blame folder is not in Git):
// the account's is used, as in the projects set up before this story.
test("a sandbox is created with the account's preview setup, never a file of the project's folder", async () => {
  const path = await project();
  try {
    const { deps, setups } = harness(path, { session: "none" });
    await wakeCloudStory(story, deps);
    assert.deepEqual(setups, [
      { previewManifest: { services: [] }, databaseMode: "compose" },
    ]);
    for (const setup of [null, { status: "running", previewManifest: null }])
      await assert.rejects(
        wakeCloudStory(story, harness(path, { session: "none", setup }).deps),
        /Set up the project's preview environment/,
      );
    const unread = harness(path, { session: "none" });
    await assert.rejects(
      wakeCloudStory(story, {
        ...unread.deps,
        fetch: (async () =>
          new Response("", { status: 503 })) as unknown as typeof fetch,
      }),
      /could not be read \(503\)/,
    );
    assert.equal(unread.sessions.created, 0);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test("a sandbox the API created first gets the project's variables before its project, once", async () => {
  const path = await project();
  try {
    const { calls, deps, sessions } = harness(path);
    await wakeCloudStory(story, deps);
    assert.equal(sessions.created, 1);
    assert.deepEqual(
      calls.map(({ action }) => action),
      [
        "project-status",
        "project-prepare",
        "upload",
        "project-import",
        "start",
      ],
    );
    // Its project is there: only its agent is reached.
    await wakeCloudStory(story, deps);
    assert.equal(sessions.created, 1);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});
