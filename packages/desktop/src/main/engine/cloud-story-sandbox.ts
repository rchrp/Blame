// A Cloud Sandbox story's sandbox, as this app wakes it
// (~/Documents/Blame-server/AGENT-CLOUD.md): its preview session, created
// or resumed; its project, a Git bundle of the target branch with its
// history, uploaded once (the sandbox owns the story's Git from then on);
// and its agent's server, reached by WebSocket with a capability. The
// person's GitHub token never goes: the sandbox pushes with the GitHub
// App's.

import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type CloudStory = {
  storyId: string;
  projectId: string;
  title: string;
  /** Where it starts from and merges back; else the project's current branch. */
  targetBranch?: string | null;
  /** The story's branch, once known; one is named from its title before. */
  branch?: string | null;
  /** Its agent's conversation, once it started: its sandbox has its work. */
  session?: string | null;
  /** When the person agreed to send projects to Blame's cloud. */
  consentAt?: string;
};

// The API waits for the sandbox's runner, and an upload for the network.
const callTimeoutMs = 3 * 60_000;
const uploadTimeoutMs = 10 * 60_000;

/** The project's preview setup, as its account keeps it. */
export type AccountPreviewSetup = {
  previewManifest: unknown;
  databaseMode?: "compose" | "existing" | null;
};

type SessionView = {
  id: string;
  sourceRevision?: string | null;
  state: { host: string; sync?: string };
  desired?: { host?: string };
};

export type CloudSandboxDeps = {
  api(): { url: string; token: string } | undefined;
  /**
   * The story's session: found, or created with the project's preview setup
   * and variables. One created again is the same, with its variables now.
   */
  previews: {
    find(storyId: string): Promise<SessionView | null>;
    create(
      story: CloudStory,
      projectPath: string,
      setup: AccountPreviewSetup,
    ): Promise<SessionView>;
    command(sessionId: string, command: { type: string }): Promise<SessionView>;
    get(sessionId: string): Promise<SessionView>;
  };
  projectPath(projectId: string): string | undefined;
  /** The project's GitHub access for its agent: what its sandbox may ask. */
  githubAccess(projectId: string): Promise<"off" | "read" | "write">;
  git(cwd: string, args: string[]): Promise<string>;
  fetch?: typeof fetch;
  log(line: string): void;
  /** Whether the sandbox is still needed (a story may leave the queue). */
  needed?(): boolean;
  /** How long a sleeping sandbox may take to wake. */
  wakeTimeoutMs?: number;
};

export type CloudDialTarget = {
  url: string;
  headers: Record<string, string>;
  sessionId: string;
};

/** The branch a story works on in its sandbox. */
export function cloudStoryBranch(story: CloudStory) {
  if (story.branch) return story.branch;
  const slug =
    story.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "story";
  return `blame/story-${story.storyId}-${slug}`;
}

/** Wakes the story's sandbox, with its project and agent, and says where to dial. */
export async function wakeCloudStory(
  story: CloudStory,
  deps: CloudSandboxDeps,
): Promise<CloudDialTarget> {
  const api = deps.api();
  if (!api) throw new Error("Sign in to Blame to run a Cloud Sandbox story.");
  const assertNeeded = () => {
    if (deps.needed && !deps.needed())
      throw new Error("The story no longer needs its cloud sandbox.");
  };
  const projectPath = deps.projectPath(story.projectId);
  let session = await deps.previews.find(story.storyId);
  assertNeeded();
  // One that cannot wake (its runner was replaced since) before its agent
  // ever started has nothing to lose: it is made again.
  if (session?.state.host === "failed" && !story.session && projectPath) {
    await deps.previews.command(session.id, { type: "destroy-host" });
    session = null;
  }
  const create = async (path: string) =>
    deps.previews.create(
      story,
      path,
      await accountPreviewSetup(api, story.projectId, deps.fetch ?? fetch),
    );
  const createdHere = !session;
  if (!session) {
    if (!projectPath)
      throw new Error("Open the story's project to start its cloud sandbox.");
    session = await create(projectPath);
  }
  session = await running(session, deps, assertNeeded);
  let call = agentServerCall(api, session.id, deps.fetch ?? fetch);
  const { project } = await call<{ project: unknown }>({
    action: "project-status",
  });
  if (!project) {
    if (!projectPath)
      throw new Error(
        "Open the story's project to send it to its cloud sandbox.",
      );
    // Created by the API before its agent ever started: it has no variables
    // yet, which only this computer knows.
    if (!createdHere && !story.session) {
      session = await running(await create(projectPath), deps, assertNeeded);
      call = agentServerCall(api, session.id, deps.fetch ?? fetch);
    }
    await sendProject(story, projectPath, call, deps);
  }
  assertNeeded();
  const grant = await call<{ url: string; capability: string }>({
    action: "start",
    githubAccess: await deps.githubAccess(story.projectId).catch(() => "off"),
  });
  return {
    url: grant.url,
    headers: { "x-blame-preview-capability": grant.capability },
    sessionId: session.id,
  };
}

// A project's folder has no preview setup of its own: only its stories'
// worktrees do, from the account's.
async function accountPreviewSetup(
  api: { url: string; token: string },
  projectId: string,
  fetchImplementation: typeof fetch,
): Promise<AccountPreviewSetup> {
  const response = await fetchImplementation(
    `${api.url}/projects/${encodeURIComponent(projectId)}/initialization`,
    {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${api.token}`,
      },
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok)
    throw new Error(
      `The project's preview environment could not be read (${response.status}).`,
    );
  const body = (await response.json()) as {
    data?: { initialization?: AccountPreviewSetup | null };
    initialization?: AccountPreviewSetup | null;
  };
  const setup = (body.data ?? body).initialization;
  if (!setup?.previewManifest)
    throw new Error(
      "Set up the project's preview environment before its first Cloud Sandbox story.",
    );
  return {
    previewManifest: setup.previewManifest,
    databaseMode: setup.databaseMode,
  };
}

// The sandbox is awake: a suspended one is resumed, then waited for.
async function running(
  session: SessionView,
  deps: CloudSandboxDeps,
  assertNeeded: () => void,
) {
  if (session.state.host === "running") return session;
  if (!["provisioning", "resuming"].includes(session.state.host))
    session = await deps.previews.command(session.id, { type: "resume-host" });
  const deadline = Date.now() + (deps.wakeTimeoutMs ?? 180_000);
  while (session.state.host !== "running") {
    if (["failed", "destroyed"].includes(session.state.host))
      throw new Error(`The story's cloud sandbox is ${session.state.host}.`);
    if (Date.now() > deadline)
      throw new Error("The story's cloud sandbox did not wake in time.");
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    assertNeeded();
    session = await deps.previews.get(session.id);
  }
  return session;
}

// The target branch with its history, as a Git bundle through S3, then
// cloned by the sandbox on the story's branch, committing as the person.
async function sendProject(
  story: CloudStory,
  projectPath: string,
  call: ReturnType<typeof agentServerCall>,
  deps: CloudSandboxDeps,
) {
  const targetBranch =
    story.targetBranch ?? (await currentBranch(projectPath, deps));
  const directory = await mkdtemp(join(tmpdir(), "blame-cloud-project-"));
  try {
    const bundle = join(directory, "project.bundle");
    await deps
      .git(projectPath, [
        "bundle",
        "create",
        bundle,
        `refs/heads/${targetBranch}`,
      ])
      .catch((error: unknown) => {
        throw new Error(
          `The story's branch ${targetBranch} could not be read: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    const content = await readFile(bundle);
    const sha256 = createHash("sha256").update(content).digest("hex");
    const upload = await call<{
      artifactId: string;
      url: string;
      headers: Record<string, string>;
    }>({ action: "project-prepare", sha256, size: content.length });
    const put = await (deps.fetch ?? fetch)(upload.url, {
      method: "PUT",
      headers: upload.headers,
      body: content,
      redirect: "error",
      signal: AbortSignal.timeout(uploadTimeoutMs),
    });
    if (!put.ok)
      throw new Error(`The project could not be uploaded (${put.status}).`);
    const identity = await gitIdentity(projectPath, deps);
    await call({
      action: "project-import",
      artifactId: upload.artifactId,
      targetBranch,
      branch: cloudStoryBranch(story),
      ...identity,
    });
    deps.log(
      `[cloud] ${story.storyId}: its project went to its sandbox (${content.length} bytes)`,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function currentBranch(projectPath: string, deps: CloudSandboxDeps) {
  const branch = await deps
    .git(projectPath, ["symbolic-ref", "--quiet", "--short", "HEAD"])
    .then((output) => output.trim())
    .catch(() => "");
  if (!branch)
    throw new Error(
      "The project is on no branch: choose the branch this story starts from.",
    );
  return branch;
}

async function gitIdentity(projectPath: string, deps: CloudSandboxDeps) {
  const value = (key: string) =>
    deps
      .git(projectPath, ["config", "--get", key])
      .then((output) => output.trim())
      .catch(() => "");
  const [gitName, gitEmail] = await Promise.all([
    value("user.name"),
    value("user.email"),
  ]);
  return gitName && gitEmail ? { gitName, gitEmail } : {};
}

/** Stops the story's agent in its sandbox, if it has one awake. */
export async function stopCloudAgent(
  story: CloudStory,
  api: { url: string; token: string } | undefined,
  deps: Pick<CloudSandboxDeps, "previews" | "fetch"> | undefined,
) {
  const session = api && (await deps?.previews.find(story.storyId));
  if (api && session?.state.host === "running")
    await agentServerCall(
      api,
      session.id,
      deps?.fetch ?? fetch,
    )({ action: "stop" });
}

function agentServerCall(
  api: { url: string; token: string },
  sessionId: string,
  fetchImplementation: typeof fetch,
) {
  return async <Result>(body: Record<string, unknown>): Promise<Result> => {
    const response = await fetchImplementation(
      `${api.url}/preview-sessions/${encodeURIComponent(sessionId)}/agent-server`,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${api.token}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(callTimeoutMs),
      },
    );
    const text = await response.text();
    if (!response.ok) throw new Error(refusal(body, response.status, text));
    const parsed = (text ? JSON.parse(text) : null) as { data?: unknown };
    return (parsed?.data ?? parsed) as Result;
  };
}

// What the API says of a refusal, in a person's words when it has some.
function refusal(
  body: Record<string, unknown>,
  status: number,
  text: string,
): string {
  let reason: string | undefined;
  try {
    const parsed = JSON.parse(text) as {
      failure?: { message?: unknown };
      message?: unknown;
      errors?: Array<{ message?: unknown }>;
    };
    reason = [
      parsed.failure?.message,
      parsed.message,
      parsed.errors?.[0]?.message,
    ].find((value): value is string => typeof value === "string" && !!value);
  } catch {
    reason = text.trim().slice(0, 300);
  }
  return `The cloud sandbox refused ${String(body.action)} (${status})${reason ? `: ${reason}` : "."}`;
}

/** The story's branch since its import, bundled by its sandbox for a merge here. */
export async function cloudBranch(
  story: CloudStory,
  branch: string,
  api: { url: string; token: string } | undefined,
  deps: Pick<CloudSandboxDeps, "previews"> | undefined,
) {
  if (!api || !deps)
    throw new Error("Sign in to Blame to merge a Cloud Sandbox story.");
  const session = await deps.previews.find(story.storyId);
  if (!session) throw new Error("The story's cloud sandbox is gone.");
  return agentServerCall(
    api,
    session.id,
    fetch,
  )<{
    downloadUrl: string;
    sha256: string;
  }>({ action: "project-export", branch });
}
