import assert from "node:assert/strict";
import test from "node:test";
import { BlameServerClient } from "./server-client.ts";
import {
  keepSandboxAwake,
  listenForApps,
  parseCloudConfig,
} from "./server-cloud.ts";
import { websocketDial } from "./server-dial.ts";
import { ServerGateway } from "./server-gateway.ts";

test("an app reaches a cloud sandbox's server by WebSocket, with headers asked for each dial", async () => {
  const gateway = new ServerGateway({
    info: { version: "test", startedAt: new Date().toISOString() },
    log: () => undefined,
  });
  gateway.serve("server.status", () => ({ id: "cloud-sandbox" }));
  const apps = await listenForApps(0, (stream) => gateway.accept(stream));
  let dials = 0;
  const client = new BlameServerClient({
    dial: websocketDial(async () => {
      dials += 1;
      return {
        url: `ws://127.0.0.1:${apps.port}/`,
        headers: { "x-blame-preview-capability": `capability-${dials}` },
      };
    }),
    client: { name: "Blame desktop", version: "1" },
    callWaitMs: 5_000,
  }).start();
  try {
    assert.deepEqual(await client.request("server.status"), {
      id: "cloud-sandbox",
    });
    assert.equal(dials, 1);
    assert.equal(gateway.attached, 1);
  } finally {
    client.close();
    await apps.close();
  }
});

test("a refused connection says why", async () => {
  const client = new BlameServerClient({
    dial: websocketDial(async () => ({ url: "ws://127.0.0.1:1/" })),
    client: { name: "Blame desktop", version: "1" },
    callWaitMs: 500,
  }).start();
  try {
    await assert.rejects(client.request("server.status"));
  } finally {
    client.close();
  }
});

test("a cloud configuration names an API, a token and a port", () => {
  assert.deepEqual(
    parseCloudConfig({
      api: { url: "https://api.blame.so/api/v1/", token: " t " },
      runner: "cloud:story-1",
      websocketPort: 4318,
    }),
    {
      api: { url: "https://api.blame.so/api/v1", token: "t" },
      runner: "cloud:story-1",
      websocketPort: 4318,
    },
  );
  assert.throws(() =>
    parseCloudConfig({
      api: { url: "file:///etc", token: "t" },
      websocketPort: 1,
    }),
  );
  assert.throws(() =>
    parseCloudConfig({
      api: { url: "https://a.test", token: "" },
      websocketPort: 1,
    }),
  );
  assert.throws(() =>
    parseCloudConfig({
      api: { url: "https://a.test", token: "t" },
      runner: "cloud:s",
      websocketPort: 0,
    }),
  );
  assert.throws(() =>
    parseCloudConfig({
      api: { url: "https://a.test", token: "t" },
      runner: "server:vps",
      websocketPort: 1,
    }),
  );
});

test("the server keeps its sandbox awake only while a turn runs, with its own token", async () => {
  const requests: Array<{ url: string; body: string; auth: string | null }> =
    [];
  let running = false;
  const awake = keepSandboxAwake(
    {
      api: { url: "https://api.blame.so/api/v1", token: "server-token" },
      runner: "cloud:story-1",
      websocketPort: 1,
    },
    async () => running,
    {
      everyMs: 60_000,
      fetch: (async (url: string, init: RequestInit) => {
        requests.push({
          url,
          body: String(init.body),
          auth: new Headers(init.headers).get("Authorization"),
        });
        return new Response("{}");
      }) as typeof fetch,
    },
  );
  try {
    await awake.tick();
    assert.deepEqual(requests, []);
    running = true;
    await awake.tick();
    assert.deepEqual(requests, [
      {
        url: "https://api.blame.so/api/v1/preview-sessions/keep-awake",
        body: JSON.stringify({ storyId: "story-1" }),
        auth: "Bearer server-token",
      },
    ]);
  } finally {
    awake.stop();
  }
});

test("a cloud sandbox's story reaches GitHub with the App's token for its project, renewed, and its remote", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { CloudGithub } = await import("./server-cloud.ts");
  const workspace = await mkdtemp(join(tmpdir(), "blame-cloud-github-"));
  execFileSync("git", ["init", "--quiet"], { cwd: workspace });
  const asked: Array<{ path: string; body?: unknown; auth: string | null }> =
    [];
  // A token about to expire first.
  let expires = Date.now() + 60_000;
  const github = new CloudGithub(
    {
      api: { url: "https://api.blame.so/api/v1", token: "server-token" },
      runner: "cloud:story-1",
      websocketPort: 1,
    },
    {
      git: async (cwd, args) =>
        execFileSync("git", args, { cwd, encoding: "utf8" }),
      fetch: (async (url: string, init: RequestInit) => {
        const path = url.replace("https://api.blame.so/api/v1", "");
        asked.push({
          path,
          ...(init.body ? { body: JSON.parse(String(init.body)) } : {}),
          auth: new Headers(init.headers).get("Authorization"),
        });
        return new Response(
          JSON.stringify(
            path.startsWith("/projects/user-stories/")
              ? { data: { projectId: "project-1" } }
              : {
                  token: `ghs_${asked.length}`,
                  expiresAt: new Date(expires).toISOString(),
                  repository: "owner/repo",
                },
          ),
        );
      }) as typeof fetch,
    },
  );
  try {
    const env: NodeJS.ProcessEnv = {};
    assert.deepEqual(await github.prepare(workspace, env), {
      repository: "owner/repo",
    });
    assert.equal(env.GH_TOKEN, "ghs_2");
    assert.equal(env.GIT_CONFIG_KEY_0, "credential.https://github.com.helper");
    assert.equal(
      execFileSync("git", ["remote", "get-url", "origin"], {
        cwd: workspace,
        encoding: "utf8",
      }).trim(),
      "https://github.com/owner/repo.git",
    );
    assert.deepEqual(asked, [
      { path: "/projects/user-stories/story-1", auth: "Bearer server-token" },
      {
        path: "/projects/project-1/github/agent-token",
        body: { level: "write" },
        auth: "Bearer server-token",
      },
    ]);
    // Asked again before it expires, then kept while it is good.
    await github.prepare(workspace, env);
    assert.equal(asked.length, 3);
    assert.equal(env.GH_TOKEN, "ghs_3");
    expires = Date.now() + 60 * 60_000;
    await github.prepare(workspace, env);
    await github.prepare(workspace, env);
    assert.equal(asked.length, 4);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("GitHub refused for a cloud sandbox's story says why", async () => {
  const { CloudGithub } = await import("./server-cloud.ts");
  const github = new CloudGithub(
    {
      api: { url: "https://api.blame.so/api/v1", token: "t" },
      runner: "cloud:story-1",
      websocketPort: 1,
    },
    {
      git: async () => "",
      fetch: (async (url: string) =>
        url.includes("user-stories")
          ? new Response(JSON.stringify({ projectId: "p" }))
          : new Response(
              JSON.stringify({
                message:
                  "GitHub access for the agent is read-only for this project.",
              }),
              { status: 403 },
            )) as typeof fetch,
    },
  );
  await assert.rejects(github.prepare("/tmp", {}), /read-only/);
});

test("a Cloud Sandbox's agent finds its preview's page here, and its state and logs through the API", async () => {
  const { cloudAgentPreview } = await import("./server-cloud.ts");
  const asked: string[] = [];
  const preview = cloudAgentPreview(
    {
      api: { url: "https://api.blame.so/api/v1", token: "server-token" },
      runner: "cloud:story-1",
      websocketPort: 1,
    },
    {
      readFile: async () =>
        JSON.stringify({
          primaryRouteId: "r2",
          routes: [
            { routeId: "r1", targetHost: "172.18.0.3", targetPort: 5432 },
            { routeId: "r2", targetHost: "172.18.0.2", targetPort: 3000 },
          ],
        }),
      logWindowMs: 500,
      fetch: (async (url: string) => {
        asked.push(url.replace("https://api.blame.so/api/v1", ""));
        if (url.includes("/logs"))
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    'data: {"service":"web","line":"ready on 3000"}\n\n',
                  ),
                );
                controller.close();
              },
            }),
          );
        return new Response(
          JSON.stringify({ session: { id: "session-1", state: {} } }),
        );
      }) as typeof fetch,
    },
  );
  assert.equal(await preview.url(), "http://172.18.0.2:3000/");
  assert.deepEqual(await preview.findForUserStory("story-1"), {
    session: { id: "session-1", state: {} },
  });
  assert.deepEqual(await preview.logs("story-1"), {
    available: true,
    entries: [{ service: "web", line: "ready on 3000" }],
  });
  assert.deepEqual(asked, [
    "/preview-sessions?userStoryId=story-1&profile=vercel-compose",
    "/preview-sessions?userStoryId=story-1&profile=vercel-compose",
    "/preview-sessions/session-1/logs",
  ]);
  const none = cloudAgentPreview(
    {
      api: { url: "https://api.blame.so/api/v1", token: "t" },
      runner: "cloud:s",
      websocketPort: 1,
    },
    { readFile: async () => "" },
  );
  assert.equal(await none.url(), undefined);
});

test("a cloud sandbox woken with no app open syncs its own story, with the account's model", async () => {
  const { cloudStorySync } = await import("./server-cloud.ts");
  const config = {
    api: { url: "https://api.blame.so/api/v1", token: "server-token" },
    runner: "cloud:story-1",
    websocketPort: 1,
  };
  const sync = await cloudStorySync(
    config,
    (async (url: string) =>
      new Response(
        JSON.stringify(
          url.endsWith("/account/ai-preferences")
            ? {
                data: {
                  agentModel: {
                    providerId: "anthropic",
                    modelId: "claude-sonnet-5-5",
                    credentialLabel: null,
                    reasoningEffort: "high",
                  },
                },
              }
            : { data: { projectId: "project-1" } },
        ),
      )) as typeof fetch,
  );
  assert.deepEqual(sync, {
    window: "cloud",
    projects: [
      { id: "project-1", path: "/var/lib/blame-agent/stories/story-1" },
    ],
    preferences: {
      agentModel: {
        providerId: "anthropic",
        modelId: "claude-sonnet-5-5",
        reasoning: "high",
      },
      runMode: "vercel-compose",
      premium: true,
      runtimePhase: "ready",
    },
  });
});

test("a cloud sandbox's server writes its story's preview setup from the account, once", async () => {
  const { writeCloudPreviewSetup } = await import("./server-cloud.ts");
  const config = {
    api: { url: "https://api.blame.so/api/v1", token: "server-token" },
    runner: "cloud:story-1",
    websocketPort: 1,
  };
  const written: unknown[] = [];
  const asked: string[] = [];
  const write = (options: { exists?: boolean; initialization?: unknown }) =>
    writeCloudPreviewSetup(config, {
      written: async (worktree) => {
        assert.equal(worktree, "/var/lib/blame-agent/stories/story-1");
        return options.exists ?? false;
      },
      write: async (input) => void written.push(input),
      fetch: (async (url: string, init: RequestInit) => {
        assert.equal(
          new Headers(init.headers).get("Authorization"),
          "Bearer server-token",
        );
        asked.push(new URL(url).pathname);
        return new Response(
          JSON.stringify({
            data: url.endsWith("/initialization")
              ? { initialization: options.initialization ?? null }
              : { projectId: "project-1", runConfigurationId: "web" },
          }),
        );
      }) as typeof fetch,
    });
  const initialization = {
    status: "done",
    previewManifest: { services: [] },
    runConfigurations: [{ id: "web" }],
    databaseMode: "compose",
  };
  assert.equal(await write({ initialization }), true);
  assert.deepEqual(asked, [
    "/api/v1/projects/user-stories/story-1",
    "/api/v1/projects/project-1/initialization",
  ]);
  assert.deepEqual(written, [
    {
      worktree: "/var/lib/blame-agent/stories/story-1",
      previewManifest: { services: [] },
      runConfigurations: [{ id: "web" }],
      runConfigurationId: "web",
      hostDependenciesChecked: true,
      runtimeProfile: "vercel-compose",
      databaseMode: "compose",
    },
  ]);
  // What its agent repaired since stays; a project with no setup has none.
  assert.equal(await write({ exists: true, initialization }), false);
  assert.equal(await write({}), false);
  assert.equal(written.length, 1);
});
