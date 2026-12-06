import { execFile, spawn, type ChildProcess } from "node:child_process";
import { rm } from "node:fs/promises";
import { parseRepositoryUrl } from "@blame/agent-runtime/repository-url";
import { hostGitCommand } from "./host-git.ts";
import { validateProjectTarget } from "./project-creation.ts";
import { sendToClients } from "./server-events.ts";

/** A repository to clone into `parentPath/folderName`. */
export type CloneRepositoryInput = {
  runId: string;
  url: string;
  parentPath: string;
  folderName: string;
  // A short GitHub installation token, for a private repository. Given to
  // Git for this clone only: never in the address, so never in `.git/config`.
  token?: string;
};

export type CloneProgressEvent = {
  // What Git is doing, in the words the dialog shows.
  label: string;
  // Overall progress, 0 to 100.
  percent: number;
};

type ActiveClone = { child?: ChildProcess; cancelled: boolean };

const active = new Map<string, ActiveClone>();

export async function cloneRepository(input: CloneRepositoryInput) {
  const parsed = parseRepositoryUrl(input.url);
  if (!parsed.ok) throw new Error(parsed.error);
  if (
    input.token &&
    !(parsed.value.transport === "https" && parsed.value.host === "github.com")
  )
    throw new Error("A GitHub sign-in only clones from github.com over https.");
  if (active.has(input.runId))
    throw new Error("This clone is already running.");

  const target = await validateProjectTarget(
    input.parentPath,
    input.folderName,
  );
  const run: ActiveClone = { cancelled: false };
  active.set(input.runId, run);
  const emit = (event: CloneProgressEvent) =>
    sendToClients(`workspace:clone:event:${input.runId}`, event);
  emit({ label: "Connecting", percent: 0 });

  try {
    const environment = await cloneEnvironment(input.token);
    await runClone(
      run,
      parsed.value.url,
      target,
      environment,
      emit,
      parsed.value.host,
    );
    emit({ label: "Done", percent: 100 });
    return { path: target };
  } catch (error) {
    // The folder did not exist before: what is left of a failed clone goes.
    await rm(target, { force: true, recursive: true }).catch(() => undefined);
    throw run.cancelled ? new Error("The clone was cancelled.") : error;
  } finally {
    active.delete(input.runId);
  }
}

/** Stops a running clone and removes what it had downloaded. */
export function cancelRepositoryClone(runId: string) {
  const run = active.get(runId);
  if (!run) return false;
  run.cancelled = true;
  killGroup(run.child);
  return true;
}

function runClone(
  run: ActiveClone,
  url: string,
  target: string,
  environment: NodeJS.ProcessEnv,
  emit: (event: CloneProgressEvent) => void,
  host: string,
) {
  return new Promise<void>((resolve, reject) => {
    if (run.cancelled) return reject(new Error("cancelled"));
    const child = spawn(
      hostGitCommand({ env: environment }),
      cloneArguments(url, target),
      {
        env: environment,
        // Its own session: without a terminal, SSH cannot stop to ask for a
        // passphrase or a password, it fails instead.
        detached: process.platform !== "win32",
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
      },
    );
    run.child = child;
    const progress = createProgressParser(emit);
    let tail = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      progress(chunk);
      tail = (tail + chunk).slice(-4_000);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0 && !run.cancelled) resolve();
      else reject(new Error(cloneFailureMessage(tail, host)));
    });
  });
}

export function cloneArguments(url: string, target: string) {
  return ["clone", "--progress", "--", url, target];
}

async function cloneEnvironment(token?: string) {
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    // A password prompt would wait forever with nobody to answer.
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    GIT_ALLOW_PROTOCOL: "https:ssh",
    LC_ALL: "C",
  };
  if (
    !environment.GIT_SSH_COMMAND &&
    !(await configuredSshCommand(environment))
  ) {
    // Never wait for an answer; trust a host seen for the first time (a
    // changed key is still refused).
    environment.GIT_SSH_COMMAND =
      "ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new";
  }
  if (token) Object.assign(environment, tokenConfiguration(environment, token));
  return environment;
}

// Git reads configuration from the environment (2.31+), so the token never
// shows in the process list the way an argument would.
export function tokenConfiguration(
  environment: NodeJS.ProcessEnv,
  token: string,
) {
  const index = Number(environment.GIT_CONFIG_COUNT) || 0;
  const credentials = Buffer.from(`x-access-token:${token}`).toString("base64");
  return {
    GIT_CONFIG_COUNT: String(index + 1),
    [`GIT_CONFIG_KEY_${index}`]: "http.https://github.com/.extraheader",
    [`GIT_CONFIG_VALUE_${index}`]: `AUTHORIZATION: basic ${credentials}`,
  };
}

function configuredSshCommand(environment: NodeJS.ProcessEnv) {
  return new Promise<boolean>((resolve) => {
    execFile(
      hostGitCommand({ env: environment }),
      ["config", "--get", "core.sshCommand"],
      { env: environment },
      (error, stdout) => resolve(!error && Boolean(stdout.trim())),
    );
  });
}

function killGroup(child?: ChildProcess) {
  if (!child?.pid) return;
  try {
    if (process.platform === "win32") child.kill();
    else process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill();
  }
}

const phases: Array<{
  pattern: RegExp;
  label: string;
  from: number;
  to: number;
}> = [
  { pattern: /Enumerating objects/, label: "Preparing", from: 0, to: 3 },
  { pattern: /Counting objects/, label: "Preparing", from: 3, to: 8 },
  { pattern: /Compressing objects/, label: "Preparing", from: 8, to: 12 },
  { pattern: /Receiving objects/, label: "Downloading", from: 12, to: 80 },
  { pattern: /Resolving deltas/, label: "Unpacking", from: 80, to: 92 },
  {
    pattern: /(?:Updating files|Checking out files)/,
    label: "Setting up files",
    from: 92,
    to: 100,
  },
];

/**
 * Reads Git's progress lines (`Receiving objects:  45% (12/27)`, rewritten in
 * place with carriage returns) into one bar that only moves forward.
 */
export function createProgressParser(
  emit: (event: CloneProgressEvent) => void,
) {
  let pending = "";
  let last: CloneProgressEvent = { label: "", percent: 0 };
  return (chunk: string) => {
    const lines = (pending + chunk).split(/[\r\n]+/);
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const event = progressEvent(line);
      if (!event) continue;
      const next = {
        label: event.label,
        percent: Math.max(last.percent, event.percent),
      };
      // Git writes dozens of lines a second: say only what changed.
      if (next.label === last.label && next.percent === last.percent) continue;
      last = next;
      emit(next);
    }
  };
}

export function progressEvent(line: string): CloneProgressEvent | undefined {
  const percent = /(\d{1,3})%/.exec(line)?.[1];
  if (percent === undefined) return undefined;
  const phase = phases.find((item) => item.pattern.test(line));
  if (!phase) return undefined;
  const share = Math.min(100, Number(percent)) / 100;
  return {
    label: phase.label,
    percent: Math.round(phase.from + (phase.to - phase.from) * share),
  };
}

/** Git's last words, as a sentence that says what to do. */
export function cloneFailureMessage(output: string, host: string) {
  const text = output.trim();
  if (/Permission denied \(publickey/i.test(text)) {
    return `${host} did not accept your SSH key. Add a key to your account, load it in ssh-agent, or clone over https.`;
  }
  if (/Host key verification failed/i.test(text)) {
    return `The identity of ${host} changed or cannot be checked. Run ssh -T git@${host} in a terminal to look at it, then try again.`;
  }
  if (
    /Authentication failed|could not read (?:Username|Password)|terminal prompts disabled|HTTP Basic: Access denied|requested URL returned error: 40[13]/i.test(
      text,
    )
  ) {
    return "This repository was not found, or it is private. Check the address. For a private one, choose it from your GitHub list or use an SSH address.";
  }
  if (
    /not found|does not exist|requested URL returned error: 404/i.test(text)
  ) {
    return "This repository was not found. Check the address, and that you can open it.";
  }
  if (
    /Could not resolve host|Connection (?:timed out|refused)|unable to access|Network is unreachable/i.test(
      text,
    )
  ) {
    return `Cannot reach ${host}. Check your internet connection and try again.`;
  }
  if (/already exists and is not an empty directory/i.test(text)) {
    return "A file or folder already exists here. Choose another name or location.";
  }
  const lastLine = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^(?:fatal|error|remote):\s*/i, "").trim())
    .filter(Boolean)
    .pop();
  return lastLine
    ? `Git could not clone this repository: ${lastLine.slice(0, 300)}`
    : "Git could not clone this repository.";
}
