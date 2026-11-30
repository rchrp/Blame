import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { agentServerSandbox } from "@blame/preview-runtime";
import { runnerError } from "../protocol/runner-errors.js";
import { runtimePaths } from "../runtime-paths.js";
import {
  readBoundedResponse,
  validatedHttpsUrl,
} from "../workspace/source-importer.js";

// The Git of a Cloud Sandbox story lives in its sandbox: the project, as a
// bundle of its target branch with its history (uploaded by the app through
// S3, like a source artifact), is cloned into /workspace on the story's
// branch. Its agent (blame-agent) owns .git and commits there; the
// project's code (blame-project) reads it but cannot change it. Both work
// on the files, through the runtime group. Once imported, the workspace is
// the agent's: a second import keeps it, and a preview's source import is
// refused (it would replace the agent's work).

export type AgentProjectImport = {
  /** Who the agent's commits are by: the person's Git identity. */
  gitName?: string;
  gitEmail?: string;
  /** The bundle the app uploaded; or, with no app, the project on GitHub. */
  downloadUrl?: string;
  sha256?: string;
  size?: number;
  github?: { repository: string; token: string };
  storyId: string;
  /** None from GitHub: the repository's default branch. */
  targetBranch?: string;
  branch: string;
};

export type AgentProjectState = {
  storyId: string;
  branch: string;
  targetBranch: string;
  head: string;
};

type Identity = { uid: number; gid: number };

export type AgentProjectPaths = {
  workspace: string;
  marker: string;
  bundle: string;
  /** The story's branch, bundled for the person's computer to merge. */
  exported?: string;
  /** The agent's git configuration (its HOME's). */
  agentGitConfig: string;
};

const sandboxPaths: AgentProjectPaths = {
  workspace: runtimePaths.workspace,
  marker: "/var/lib/blame/runtime/agent-project.json",
  bundle: "/var/lib/blame/runtime/agent-project.bundle",
  exported: "/var/lib/blame/runtime/agent-project-export.bundle",
  agentGitConfig: join(agentServerSandbox.home, ".gitconfig"),
};

export type AgentProjectDependencies = {
  paths?: AgentProjectPaths;
  identities: () => Promise<{ project: Identity; agent: Identity }>;
  download?: (request: AgentProjectImport) => Promise<Buffer>;
};

const maximumBundleSize = 1024 * 1024 * 1024;

/** The story whose Git the workspace holds, if one was imported. */
export async function agentProjectState(
  paths: AgentProjectPaths = sandboxPaths,
): Promise<AgentProjectState | null> {
  try {
    return JSON.parse(
      await readFile(paths.marker, "utf8"),
    ) as AgentProjectState;
  } catch {
    return null;
  }
}

export async function importAgentProject(
  request: AgentProjectImport,
  dependencies: AgentProjectDependencies,
): Promise<AgentProjectState & { imported: boolean }> {
  const paths = dependencies.paths ?? sandboxPaths;
  validate(request);
  const existing = await agentProjectState(paths);
  if (existing) {
    if (existing.storyId !== request.storyId)
      throw runnerError(
        "AGENT_PROJECT_OTHER_STORY",
        "This sandbox already holds another story's work.",
      );
    // The agent's work since: never replaced.
    return { ...existing, imported: false };
  }
  // From the app's bundle, or from GitHub with a read token (no app open).
  const source = request.github
    ? githubSource(request.github)
    : await bundleSource(request, paths, dependencies);
  const next = `${paths.workspace}.agent-${process.pid}`;
  const previous = `${paths.workspace}.previous-${process.pid}`;
  await rm(next, { recursive: true, force: true });
  try {
    await git(
      [
        "clone",
        "--quiet",
        "--no-hardlinks",
        ...(request.targetBranch ? ["--branch", request.targetBranch] : []),
        "--single-branch",
        source.url,
        next,
      ],
      source.secret,
    );
    const targetBranch =
      request.targetBranch ??
      (await git(["-C", next, "symbolic-ref", "--short", "HEAD"])).trim();
    await git(["-C", next, "checkout", "--quiet", "-B", request.branch]);
    // Neither the bundle nor the token stays: the agent pushes to the
    // project's remote with a token of its own.
    await git(["-C", next, "remote", "remove", "origin"]);
    const head = (await git(["-C", next, "rev-parse", "HEAD"])).trim();
    const { project, agent } = await dependencies.identities();
    await shareWorkTree(next, project);
    await giveGitTo(join(next, ".git"), agent);
    await rm(previous, { recursive: true, force: true });
    await rename(paths.workspace, previous).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    });
    await rename(next, paths.workspace);
    await rm(previous, { recursive: true, force: true });
    await configureAgentGit(paths, agent, request);
    const state: AgentProjectState = {
      storyId: request.storyId,
      branch: request.branch,
      targetBranch,
      head,
    };
    await writeFile(paths.marker, `${JSON.stringify(state)}\n`, {
      mode: 0o600,
    });
    return { ...state, imported: true };
  } catch (error) {
    await rm(next, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(paths.bundle, { force: true });
  }
}

/**
 * The story's branch since the project came here, as a Git bundle for the
 * person's computer, which has the commits it was imported from (a project
 * with no GitHub remote merges there). Uploaded where the API says next.
 */
export async function exportAgentProject(
  request: { branch: string },
  dependencies: Pick<AgentProjectDependencies, "identities" | "paths">,
) {
  const paths = dependencies.paths ?? sandboxPaths;
  const state = await agentProjectState(paths);
  if (!state)
    throw runnerError(
      "AGENT_PROJECT_MISSING",
      "This sandbox holds no story's project.",
    );
  const branch = request.branch || state.branch;
  validateBranch(branch);
  const exported = paths.exported ?? `${paths.bundle}.export`;
  await rm(exported, { force: true });
  // As the agent, never as root: the repository's configuration, which may
  // name programs Git runs, is the agent's to write.
  const { agent } = await dependencies.identities();
  const as = { identity: agent, home: dirname(paths.agentGitConfig) };
  const head = (
    await git(
      ["-C", paths.workspace, "rev-parse", `refs/heads/${branch}`],
      undefined,
      as,
    )
  ).trim();
  // Nothing new since the import: a bundle needs at least one commit.
  const range =
    head === state.head
      ? [`refs/heads/${branch}`]
      : [`refs/heads/${branch}`, `^${state.head}`];
  // Written by the runner, where the agent cannot.
  const file = await open(exported, "w", 0o600);
  try {
    await git(
      ["-C", paths.workspace, "bundle", "create", "--quiet", "-", ...range],
      undefined,
      { ...as, stdout: file.fd },
    );
  } finally {
    await file.close();
  }
  const content = await readFile(exported);
  return {
    branch,
    head,
    sha256: createHash("sha256").update(content).digest("hex"),
    size: content.length,
  };
}

/** The bundle `exportAgentProject` made, to the URL the API signed. */
export async function uploadAgentProjectExport(
  upload: { url: string; headers: Record<string, string>; expiresAt: string },
  paths: AgentProjectPaths = sandboxPaths,
) {
  const url = validatedHttpsUrl(upload.url);
  if (Date.parse(upload.expiresAt) <= Date.now())
    throw runnerError(
      "AGENT_PROJECT_UPLOAD_EXPIRED",
      "The upload URL has expired.",
    );
  const exported = paths.exported ?? `${paths.bundle}.export`;
  const response = await fetch(url, {
    method: "PUT",
    headers: upload.headers,
    body: await readFile(exported),
    redirect: "error",
  });
  if (!response.ok)
    throw runnerError(
      "AGENT_PROJECT_UPLOAD_FAILED",
      "The branch upload failed.",
    );
  await rm(exported, { force: true });
  return { uploaded: true };
}

function validateBranch(branch: unknown) {
  if (
    typeof branch !== "string" ||
    !/^[A-Za-z0-9._/-]{1,200}$/.test(branch) ||
    branch.startsWith("-") ||
    branch.startsWith("/") ||
    branch.endsWith("/") ||
    branch.endsWith(".lock") ||
    branch.includes("..") ||
    branch.includes("//")
  )
    throw runnerError("INVALID_AGENT_PROJECT", "A branch name is invalid.");
}

async function bundleSource(
  request: AgentProjectImport,
  paths: AgentProjectPaths,
  dependencies: AgentProjectDependencies,
) {
  const content = await (dependencies.download ?? download)(request);
  if (createHash("sha256").update(content).digest("hex") !== request.sha256)
    throw runnerError(
      "AGENT_PROJECT_HASH_MISMATCH",
      "The project bundle's checksum does not match.",
    );
  await mkdir(dirname(paths.bundle), { recursive: true });
  await writeFile(paths.bundle, content, { mode: 0o600 });
  return { url: paths.bundle, secret: undefined };
}

function githubSource(github: { repository: string; token: string }) {
  return {
    url: `https://x-access-token:${github.token}@github.com/${github.repository}.git`,
    secret: github.token,
  };
}

function validate(request: AgentProjectImport) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(request.storyId)))
    throw runnerError("INVALID_AGENT_PROJECT", "The story is invalid.");
  validateBranch(request.branch);
  if (request.targetBranch !== undefined || !request.github)
    validateBranch(request.targetBranch);
  if (request.github) {
    if (
      // GitHub's own rules: an owner starts with a letter or digit, and a
      // repository is never "." or "..".
      !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.\.?$)[A-Za-z0-9_.-]{1,100}$/.test(
        String(request.github.repository),
      ) ||
      !/^[A-Za-z0-9_]{20,255}$/.test(String(request.github.token))
    )
      throw runnerError(
        "INVALID_AGENT_PROJECT",
        "The project's GitHub repository is invalid.",
      );
    return;
  }
  if (
    !Number.isSafeInteger(request.size) ||
    (request.size ?? 0) < 1 ||
    (request.size ?? 0) > maximumBundleSize
  )
    throw runnerError(
      "INVALID_AGENT_PROJECT",
      "The project bundle's size is outside the permitted range.",
    );
  if (!/^[a-f0-9]{64}$/.test(String(request.sha256)))
    throw runnerError(
      "INVALID_AGENT_PROJECT",
      "The project bundle's checksum is invalid.",
    );
}

async function download(request: AgentProjectImport) {
  const url = validatedHttpsUrl(String(request.downloadUrl));
  const response = await fetch(url, { redirect: "error" });
  if (!response.ok || !response.body)
    throw runnerError(
      "AGENT_PROJECT_DOWNLOAD_FAILED",
      "Unable to download the project bundle.",
    );
  return readBoundedResponse(response.body, request.size ?? 0);
}

// The files: the project's user's, writable by the runtime group (the
// agent), new ones staying in it.
async function shareWorkTree(root: string, project: Identity) {
  await command("chown", ["-R", `${project.uid}:${project.gid}`, root]);
  await command("chmod", ["-R", "u+rwX,g+rwX,o-rwx", root]);
  await command("find", [
    root,
    "-type",
    "d",
    "-exec",
    "chmod",
    "g+s",
    "{}",
    "+",
  ]);
}

// .git: the agent's alone to change; the project's code may read it.
async function giveGitTo(gitDirectory: string, agent: Identity) {
  await command("chown", ["-R", `${agent.uid}:${agent.gid}`, gitDirectory]);
  await command("chmod", ["-R", "u+rwX,go+rX,go-w", gitDirectory]);
  await command("find", [
    gitDirectory,
    "-type",
    "d",
    "-exec",
    "chmod",
    "g-s",
    "{}",
    "+",
  ]);
}

// The work tree belongs to the project's user: the agent's Git trusts it,
// and commits as the person.
async function configureAgentGit(
  paths: AgentProjectPaths,
  agent: Identity,
  request: Pick<AgentProjectImport, "gitName" | "gitEmail">,
) {
  const name = gitValue(request.gitName);
  const email = gitValue(request.gitEmail);
  await mkdir(dirname(paths.agentGitConfig), { recursive: true });
  await writeFile(
    paths.agentGitConfig,
    [
      "[safe]",
      `\tdirectory = ${paths.workspace}`,
      `\tdirectory = ${agentServerSandbox.storiesRoot}/*`,
      ...(name && email
        ? ["[user]", `\tname = ${name}`, `\temail = ${email}`]
        : []),
      "",
    ].join("\n"),
    { mode: 0o644 },
  );
  await command("chown", [`${agent.uid}:${agent.gid}`, paths.agentGitConfig]);
}

// A value Git's configuration file takes as it is.
function gitValue(value: string | undefined) {
  const trimmed = value?.trim() ?? "";
  return trimmed && trimmed.length <= 200 && !/["\\\n\r;#]/.test(trimmed)
    ? trimmed
    : undefined;
}

type RunAs = { identity: Identity; home: string; stdout?: number };

function git(args: string[], secret?: string, as?: RunAs) {
  return run("git", args, "AGENT_PROJECT_GIT_FAILED", secret, as);
}

function command(program: string, args: string[]) {
  return run(program, args, "AGENT_PROJECT_PERMISSIONS_FAILED");
}

function run(
  program: string,
  args: string[],
  code: string,
  secret?: string,
  as?: RunAs,
) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(program, args, {
      stdio: ["ignore", as?.stdout ?? "pipe", "pipe"],
      ...(as && {
        ...as.identity,
        env: { HOME: as.home, PATH: process.env.PATH },
      }),
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    child.once("error", reject);
    child.once("exit", (exit) =>
      exit === 0
        ? resolve(stdout)
        : reject(
            runnerError(
              code,
              `${program} ${args[0]} failed: ${(secret ? stderr.replaceAll(secret, "***") : stderr).trim().slice(0, 500)}`,
            ),
          ),
    );
  });
}
