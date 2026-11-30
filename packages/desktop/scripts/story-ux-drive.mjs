// Drives what a story and its preview show, in every mode, in the built app,
// in an isolated profile: the board, the drawer and the preview are the real
// ones. Direct stories really run (engine host, git, a scripted model); the
// other modes' outside data is scripted, so that each state can be shown and
// checked without a VM, a server or a sandbox:
//
// - an account API on localhost: this computer's own local API behind a
//   proxy that adds a licence and scripted preview sessions, which the
//   app's real cloud client talks to;
// - the desktop's answers about the worktrees under /drive (a preview's
//   state, its services, its files), the servers and their link, and the
//   queue's waits and steps, replaced where the window asks for them.
//
// One server is real, until a scenario scripts them: this computer's own
// SSH, to a port of this computer that nothing listens to.
//
// It checks the texts, that a loading state never turns into an error or an
// empty list, that the layout does not move, what wakes a sandbox, the
// timer, the late title and the errors, and takes a screenshot of each main
// state (light, dark, narrow).
//
//   VITE_CLOUD_API_URL=http://localhost:45871/api/v1 pnpm --filter @blame/desktop exec electron-vite build
//   pnpm --filter @blame/api build
//   BLAME_ENGINE_BIN=… BLAME_HARNESS_BIN=… node scripts/story-ux-drive.mjs --out /tmp/story-ux [--only direct,cloud] [--keep]
//
// Build the app again without the variable afterwards. Like the other
// drives, nothing may reach the person's screen or keychain: HOME stays, the
// run stops at the first system dialog, and the app quits with the drive.
import { execFile, execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { scenarios } from "./story-ux-scenarios.mjs";

const execFileAsync = promisify(execFile);
export const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const here = fileURLToPath(new URL(".", import.meta.url));
const application = resolve(here, "..");
const apiPort = 45871;

// ---------------------------------------------------------------- the model

/** Anthropic's Messages API: titles and commit messages at once, a story's turns on request. */
class ScriptedModel {
  requests = [];
  /** How long a title takes, or why it fails. */
  title = { delay: 0, text: "Greet people by name" };
  /** Opens a story's turn. */
  #release = [];
  hold = false;

  constructor() {
    this.server = createServer((request, response) => {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
        void this.reply(body).then(
          (reply) => this.answer(response, reply),
          () => response.writeHead(500).end("{}"),
        );
      });
    });
  }

  async reply(body) {
    const tools = (body.tools ?? []).map((tool) => tool.name);
    const kind = tools.includes("finish_task")
      ? "story"
      : tools.includes("submit_commit_message")
        ? "commit"
        : tools.includes("submit_title")
          ? "title"
          : "other";
    const about = kind === "title" ? JSON.stringify(body.messages) : "";
    this.requests.push({ kind, at: Date.now(), tools, about });
    if (kind === "commit")
      return {
        tool: "submit_commit_message",
        input: { message: "feat: greet people by name" },
      };
    if (tools.includes("submit_project_code_practices")) {
      const practice = { detected: true, comment: "Starter default." };
      return {
        tool: "submit_project_code_practices",
        input: {
          projectState: "starter",
          practices: {
            coding_style: practice,
            unit_tests: practice,
            layered_architecture: practice,
            commit_message_convention: practice,
          },
        },
      };
    }
    if (kind === "title") {
      await delay(this.title.delay);
      if (this.title.error) throw new Error(this.title.error);
      const { input_schema: schema } = body.tools.find(
        ({ name }) => name === "submit_title",
      );
      return {
        tool: "submit_title",
        input: {
          title: this.title.text,
          ...(schema.properties.runConfigurationId
            ? { runConfigurationId: this.title.configuration ?? null }
            : {}),
        },
      };
    }
    if (kind === "other") return { text: "Done." };
    if (this.hold)
      await new Promise((done) => {
        this.#release.push(done);
      });
    return { tool: "finish_task", input: { summary: "Nothing to change." } };
  }

  release() {
    this.hold = false;
    for (const done of this.#release.splice(0)) done();
  }

  answer(response, reply) {
    if (response.destroyed) return;
    const event = (name, data) =>
      `event: ${name}\ndata: ${JSON.stringify({ type: name, ...data })}\n\n`;
    const block = reply.tool
      ? {
          start: {
            type: "tool_use",
            id: `toolu_${Date.now()}`,
            name: reply.tool,
            input: {},
          },
          delta: {
            type: "input_json_delta",
            partial_json: JSON.stringify(reply.input),
          },
        }
      : {
          start: { type: "text", text: "" },
          delta: { type: "text_delta", text: reply.text },
        };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      [
        event("message_start", {
          message: {
            id: `msg_${Date.now()}`,
            type: "message",
            role: "assistant",
            model: "scripted",
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 900, output_tokens: 1 },
          },
        }),
        event("content_block_start", { index: 0, content_block: block.start }),
        event("content_block_delta", { index: 0, delta: block.delta }),
        event("content_block_stop", { index: 0 }),
        event("message_delta", {
          delta: {
            stop_reason: reply.tool ? "tool_use" : "end_turn",
            stop_sequence: null,
          },
          usage: { output_tokens: 40 },
        }),
        event("message_stop", {}),
      ].join(""),
    );
  }

  async start() {
    await new Promise((done) => this.server.listen(0, "127.0.0.1", done));
    this.base = `http://story-ux-drive.localhost:${this.server.address().port}`;
  }

  close() {
    this.release();
    this.server.closeAllConnections();
    this.server.close();
  }
}

// ------------------------------------------------------------ the account

/** The account's API: the app's own local API, a licence, and the scripted previews. */
class AccountApi {
  /** The local API behind it, once the app runs. */
  target;
  /** The preview session of each story. */
  sessions = new Map();
  commands = [];
  /** What a command does to its session, or throws. */
  onCommand = (session) => session;
  /** Asked before any request: an answer, "cut" (its connection) or "hang". */
  intercept = async () => undefined;

  constructor() {
    this.server = createServer((request, response) => {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        void this.handle(request, response, Buffer.concat(chunks)).catch(
          (error) => this.json(response, 502, { message: String(error) }),
        );
      });
    });
  }

  json(response, status, body) {
    if (response.destroyed || response.headersSent) return;
    response.writeHead(status, {
      "content-type": "application/json",
      ...corsHeaders,
    });
    response.end(JSON.stringify(body));
  }

  async handle(request, response, body) {
    if (request.method === "OPTIONS")
      return response.writeHead(204, corsHeaders).end();
    const url = new URL(request.url, "http://localhost");
    const path = url.pathname.replace(/^\/api\/v1/, "");
    const scripted = await this.intercept(request.method, path);
    if (scripted === "cut") return request.socket.destroy();
    if (scripted === "hang") return undefined;
    if (scripted)
      return this.json(response, scripted.status ?? 200, scripted.body);
    if (path === "/billing")
      return this.json(response, 200, {
        licensed: true,
        status: "active",
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
      });
    if (path.startsWith("/preview-sessions"))
      return this.preview(request, response, path, url, body);
    if (!this.target) return this.json(response, 503, { message: "Starting" });
    const headers = { accept: "application/json" };
    for (const name of ["content-type", "idempotency-key"])
      if (request.headers[name]) headers[name] = request.headers[name];
    const answer = await fetch(
      `${this.target.url.replace(/\/$/, "")}${path}${url.search}`,
      {
        method: request.method,
        headers: { ...headers, authorization: `Bearer ${this.target.token}` },
        ...(["GET", "HEAD"].includes(request.method) ? {} : { body }),
      },
    );
    const content = Buffer.from(await answer.arrayBuffer());
    response.writeHead(answer.status, {
      "content-type": answer.headers.get("content-type") ?? "application/json",
      ...corsHeaders,
    });
    response.end(content);
  }

  async preview(request, response, path, url, body) {
    const [, , id, action] = path.split("/");
    if (!id && request.method === "GET")
      return this.json(response, 200, {
        session: this.sessions.get(url.searchParams.get("userStoryId")) ?? null,
      });
    const entry = [...this.sessions].find(([, session]) => session.id === id);
    if (action === "events" || action === "logs") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      return response.write(": open\n\n");
    }
    if (!entry)
      return this.json(response, 404, {
        failure: { code: "INTERNAL", message: "Preview session not found" },
      });
    const [storyId, session] = entry;
    if (action === "actions") {
      const { command } = JSON.parse(body.toString());
      this.commands.push({ ...command, storyId });
      try {
        this.sessions.set(storyId, await this.onCommand(session, command));
      } catch (error) {
        return this.json(response, error.status ?? 422, {
          failure: { code: error.code, message: error.message },
        });
      }
    }
    return this.json(response, 200, this.sessions.get(storyId));
  }

  /** The story's session, changed. */
  set(storyId, change) {
    const session = { ...this.sessions.get(storyId), ...change };
    this.sessions.set(storyId, {
      ...session,
      stateChangedAt: new Date().toISOString(),
    });
  }

  async start() {
    await new Promise((done, failed) => {
      this.server.once("error", failed);
      this.server.listen(apiPort, "localhost", done);
    });
  }

  close() {
    this.server.closeAllConnections();
    this.server.close();
  }
}

const corsHeaders = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "*",
};

// -------------------------------------------------------------------- driver

async function drive() {
  const options = parseOptions(process.argv.slice(2));
  const scratch = await mkdtemp(join(tmpdir(), "blame-story-ux-"));
  await mkdir(options.out, { recursive: true });
  const project = join(scratch, "shop");
  await prepareProject(project);
  const model = new ScriptedModel();
  const account = new AccountApi();
  await Promise.all([model.start(), account.start()]);
  const debugPort = 9700 + Math.floor(Math.random() * 200);
  const profile = join(scratch, "profile");
  await offlineServer(scratch, profile);
  const environment = { ...process.env };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.ELECTRON_RENDERER_URL;
  delete environment.BLAME_RUNTIME_BIN_DIR;
  Object.assign(environment, {
    BLAME_CLOUD_WORKTREE_ROOT: join(profile, "cloud-worktrees"),
    BLAME_ENGINE_LOG: "warn",
    DRIVE_API_URL: `http://localhost:${apiPort}/api/v1`,
    DRIVE_MODEL_URL: model.base,
    DRIVE_PARENT_PID: String(process.pid),
    DRIVE_PORT: String(debugPort),
    DRIVE_PROJECT: project,
  });
  const keychainBefore = keychainItemDate();
  const dialogs = new DialogWatch();
  let child;
  const kill = () => {
    try {
      child?.kill("SIGKILL");
    } catch {
      // Already gone.
    }
  };
  await dialogs.start(() => {
    console.error(
      `FAIL a system dialog appeared: ${dialogs.found.join(", ")}; the app is stopped`,
    );
    process.exitCode = 1;
    kill();
  });
  process.once("exit", kill);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.once(signal, () => {
      kill();
      process.exit(130);
    });
  const deadline = setTimeout(() => {
    console.error("FAIL the drive took longer than 20 minutes");
    kill();
    process.exit(1);
  }, 20 * 60_000);
  let output = "";
  const calls = [];
  let ready;
  const localApi = new Promise((done) => (ready = done));
  try {
    child = spawn(
      createRequire(import.meta.url)("electron"),
      [fileURLToPath(import.meta.url), profile],
      { env: environment, stdio: ["pipe", "pipe", "pipe"] },
    );
    child.stderr.on("data", (data) => (output += data));
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (line.startsWith("DRIVE_WINDOWS "))
        return dialogs.follow(child.pid, line);
      if (line.startsWith("DRIVE_CALL "))
        return calls.push(JSON.parse(line.slice(11)));
      if (line.startsWith("DRIVE_API "))
        account.target = JSON.parse(line.slice(10));
      if (line === "DRIVE_READY") ready();
      output += `${line}\n`;
    });
    child.once("exit", (code) => {
      if (!closing) output += `the app exited with ${code}\n`;
    });
    await Promise.race([
      localApi,
      delay(120_000).then(() => {
        throw new Error("Timed out waiting for the app to open the project");
      }),
    ]);
    const cdp = await connect(debugPort);
    const tell = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
    await scenarios({
      account,
      calls,
      cdp,
      model,
      options,
      output: () => output,
      project,
      tell,
      until,
    });
    const after = keychainItemDate();
    console.log(
      `${after === keychainBefore ? "PASS" : "FAIL"} the app's keychain item was not modified`,
    );
    if (after !== keychainBefore) process.exitCode = 1;
    if (options.keep) {
      console.log(`DRIVE_KEEP port=${debugPort}`);
      await new Promise((done) => process.once("SIGUSR2", done));
    }
  } catch (error) {
    console.error(output.slice(-6000));
    console.error(error);
    process.exitCode = 1;
  } finally {
    closing = true;
    clearTimeout(deadline);
    dialogs.stop();
    child?.kill("SIGTERM");
    await delay(2_500);
    kill();
    model.close();
    account.close();
    if (process.exitCode) console.log(`scratch kept at ${scratch}`);
    else await rm(scratch, { force: true, recursive: true });
    process.exit(process.exitCode ?? 0);
  }
}

let closing = false;

function parseOptions(argv) {
  const options = { keep: false, out: resolve("story-ux"), only: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--out") options.out = resolve(argv[++index]);
    else if (argv[index] === "--keep") options.keep = true;
    else if (argv[index] === "--only")
      options.only = new Set(argv[++index].split(","));
  }
  return options;
}

/**
 * A server the person added, which is out of reach when the app opens: its
 * SSH, with a config of its own, is refused before it signs in to anything.
 */
async function offlineServer(scratch, profile) {
  const sshConfig = join(scratch, "ssh_config");
  await writeFile(
    sshConfig,
    ["Host drive-offline", "HostName 127.0.0.1", "Port 1", "IdentityAgent none", "IdentityFile /dev/null", "UserKnownHostsFile /dev/null", ""].join("\n"),
  );
  // Where a development build keeps its data.
  const data = join(profile, "dev.blame.desktop.development");
  await mkdir(data, { recursive: true });
  await writeFile(
    join(data, "servers.json"),
    JSON.stringify({
      servers: [{ host: "drive-offline", id: "driveoffline", name: "offline-vps", sshConfig }],
    }),
  );
}

async function prepareProject(directory) {
  const git = (...args) => execFileAsync("git", args, { cwd: directory });
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "package.json"),
    `${JSON.stringify({ name: "shop", private: true }, null, 2)}\n`,
  );
  await writeFile(join(directory, ".gitignore"), ".blame/\n");
  await git("init", "-q", "-b", "main");
  await git("config", "user.name", "Demo");
  await git("config", "user.email", "demo@example.com");
  await git("add", "-A");
  await git("commit", "-q", "-m", "Initial commit");
}

export async function until(condition, timeoutMs, what) {
  const startedAt = Date.now();
  while (!(await condition())) {
    if (Date.now() - startedAt > timeoutMs)
      throw new Error(`Timed out waiting for ${what}`);
    await delay(100);
  }
}

async function connect(port) {
  let target;
  await until(
    async () => {
      try {
        const targets = await (
          await fetch(`http://127.0.0.1:${port}/json`)
        ).json();
        target = targets.find(
          ({ type, url }) =>
            type === "page" &&
            !url.startsWith("devtools") &&
            !url.includes("window-role=compact"),
        );
        return Boolean(target);
      } catch {
        return false;
      }
    },
    30_000,
    "the debugging port",
  );
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done) =>
    socket.addEventListener("open", done, { once: true }),
  );
  let next = 0;
  const pending = new Map();
  const listeners = new Set();
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.method) for (const listener of listeners) listener(message);
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });
  const send = (method, params = {}) =>
    new Promise((done, failed) => {
      const id = ++next;
      pending.set(id, { resolve: done, reject: failed });
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails)
      throw new Error(
        result.exceptionDetails.exception?.description ?? "evaluation failed",
      );
    return result.result.value;
  };
  return { send, evaluate, on: (listener) => listeners.add(listener) };
}

// ------------------------------------------------------------ the screen

// The system's security and alert agents: a window of theirs is a dialog
// the person would have to answer.
const dialogOwners =
  /^(SecurityAgent|UserNotificationCenter|coreauthd|CoreServicesUIAgent|universalAccessAuthWarn|Keychain Access|Trousseaux d.accès)$/;
const windowListScript = `ObjC.import("CoreGraphics");
const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0));
const out = [];
for (let i = 0; i < list.count; i++) {
  const w = list.objectAtIndex(i);
  const bounds = ObjC.deepUnwrap(w.objectForKey("kCGWindowBounds")) || {};
  out.push([w.objectForKey("kCGWindowOwnerName"), w.objectForKey("kCGWindowNumber"), w.objectForKey("kCGWindowOwnerPID")].map((v) => ObjC.unwrap(v)).concat([bounds.Width || 0, bounds.Height || 0]).join("\\t"));
}
out.join("\\n");`;

async function screenWindows() {
  const { stdout } = await execFileAsync("osascript", [
    "-l",
    "JavaScript",
    "-e",
    windowListScript,
  ]);
  return stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [owner, number, pid, width, height] = line.split("\t");
      return {
        owner,
        number,
        pid: Number(pid),
        width: Number(width),
        height: Number(height),
      };
    });
}

class DialogWatch {
  found = [];
  appPid = undefined;
  appWindows = new Set();
  async start(onFound) {
    if (process.platform !== "darwin") return;
    const before = new Set((await screenWindows()).map(({ number }) => number));
    let suspects = new Set();
    this.timer = setInterval(async () => {
      if (this.found.length) return;
      const windows = await screenWindows().catch(() => []);
      const system = windows.filter(
        ({ number, owner }) => !before.has(number) && dialogOwners.test(owner),
      );
      // Seen twice and tall: a tooltip is not one.
      const own = windows.filter(
        ({ height, number, pid }) =>
          this.appPid &&
          pid === this.appPid &&
          !this.appWindows.has(number) &&
          height >= 80,
      );
      const repeated = own.filter(({ number }) => suspects.has(number));
      suspects = new Set(own.map(({ number }) => number));
      const dialogs = [...system, ...repeated];
      if (!dialogs.length) return;
      this.found = dialogs.map(
        ({ height, owner, width }) => `${owner} (${width}x${height})`,
      );
      onFound();
    }, 1000);
  }
  follow(pid, line) {
    this.appPid = pid;
    this.appWindows = new Set(
      line.slice("DRIVE_WINDOWS ".length).split(",").filter(Boolean),
    );
  }
  stop() {
    clearInterval(this.timer);
  }
}

/** When the app's keychain item last changed; its secret is never read. */
function keychainItemDate() {
  if (process.platform !== "darwin") return "n/a";
  try {
    const out = execFileSync(
      "security",
      ["find-generic-password", "-s", "Blame Dev Safe Storage"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return /"mdat"<timedate>=\S+\s+"([^"]+)"/.exec(out)?.[1] ?? "unreadable";
  } catch {
    return "absent";
  }
}

// ------------------------------------------------------------- in the app

// What the window is answered, instead of what is outside: each key is told
// by the drive on stdin, one JSON line at a time.
const script = {
  /** The preview of each worktree under /drive. */
  worktrees: {},
  /** The person's servers; undefined asks the app. */
  servers: undefined,
  /** Added to the queue the engine host tells. */
  queue: { waiting: [], starting: [], steps: {} },
  /** The windows are told that the Blame Runtime is ready: never the host. */
  runtimeReady: false,
};

async function inElectron() {
  const profile = process.argv.at(-1);
  const { app, BrowserWindow, dialog, ipcMain } = await import("electron");
  for (const name of ["appData", "userData", "sessionData"])
    app.setPath(name, profile);
  app.setAppLogsPath(join(profile, "logs"));
  app.getAppPath = () => application;
  app.setAsDefaultProtocolClient = () => false;
  app.commandLine.appendSwitch("remote-debugging-port", process.env.DRIVE_PORT);
  // The account is the drive's: nothing may reach the real one.
  app.commandLine.appendSwitch(
    "host-resolver-rules",
    "MAP *.blame.so ~NOTFOUND",
  );
  process.env.LIMA_HOME = join(profile, "lima");
  process.env.BLAME_WSL_DISTRO = "BlameStoryUxDrive";
  process.env.BLAME_CLAUDE_CODE_STATE_DIR = join(profile, "claude-code");
  const fail = (error) => {
    console.error(error instanceof Error ? error.stack : String(error));
    app.exit(1);
  };
  process.once("uncaughtException", fail);
  process.once("unhandledRejection", fail);
  const parent = Number(process.env.DRIVE_PARENT_PID);
  setInterval(() => {
    try {
      process.kill(parent, 0);
    } catch {
      app.exit(1);
    }
  }, 2000).unref();

  let queue = { waiting: [], starting: [], localRunning: 0 };
  const scriptedQueue = (real) => {
    queue = real;
    return {
      ...real,
      waiting: [...real.waiting, ...script.queue.waiting],
      starting: [...real.starting, ...script.queue.starting],
      ...(script.queue.steps || real.steps
        ? { steps: { ...real.steps, ...script.queue.steps } }
        : {}),
    };
  };
  const broadcast = (channel, payload) => {
    for (const window of BrowserWindow.getAllWindows())
      if (!window.isDestroyed()) window.webContents.send(channel, payload);
  };
  app.on("web-contents-created", (_event, contents) => {
    // Screenshots still need frames when the test window is covered.
    contents.setBackgroundThrottling(false);
    const send = contents.send.bind(contents);
    contents.send = (channel, ...args) => {
      const [event] = args;
      if (channel === "engine:event" && event?.type === "story-queue")
        return send(channel, { ...event, queue: scriptedQueue(event.queue) });
      if (channel === "story-servers:changed" && script.servers)
        return send(channel, script.servers);
      return send(channel, ...args);
    };
  });
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, listener) =>
    handle(channel, async (event, ...args) => {
      const scripted = await scriptedCall(channel, args);
      if (scripted) return scripted.value;
      // The main process wakes no sandbox and reaches no server here: it is
      // told that no story has one, or what is asked of a session would wait.
      if (channel === "story-servers:place") args[0] = [];
      // A host told that the runtime is ready would look in its VM.
      if (channel === "engine:call" && args[0] === "storySync" && script.runtimeReady)
        args[1] = { ...args[1], preferences: { ...args[1].preferences, runtimePhase: "missing" } };
      const answer = await listener(event, ...args);
      return channel === "engine:call" && args[0] === "storyQueueState"
        ? scriptedQueue(answer)
        : answer;
    });
  createInterface({ input: process.stdin }).on("line", (line) => {
    const message = JSON.parse(line);
    if (message.worktrees) Object.assign(script.worktrees, message.worktrees);
    if (message.servers) {
      script.servers = message.servers;
      broadcast("story-servers:changed", script.servers);
    }
    if (message.queue) {
      script.queue = { waiting: [], starting: [], steps: {}, ...message.queue };
      broadcast("engine:event", { type: "story-queue", queue });
    }
    if (message.runtimeReady !== undefined) {
      script.runtimeReady = message.runtimeReady;
      broadcast("workspace:runtime-power", { state: "running" });
    }
    if (message.event) broadcast("engine:event", message.event);
    if (message.changed)
      broadcast("workspace:project-preview-runtime-changed", {
        worktree: message.changed,
      });
  });

  void app.whenReady().then(prepare).catch(fail);
  void app.whenReady().then(() =>
    setInterval(() => {
      const ids = BrowserWindow.getAllWindows()
        .filter((window) => !window.isDestroyed())
        .map((window) => /^window:(\d+):/.exec(window.getMediaSourceId())?.[1])
        .filter(Boolean);
      console.log(`DRIVE_WINDOWS ${ids.join(",")}`);
    }, 500).unref(),
  );

  async function prepare() {
    const window = await windowShowing(BrowserWindow, "");
    const { session, user } = await window.webContents.executeJavaScript(
      `(async () => {
        const session = await window.blame.localApi.session();
        const url = session.url.replace(/\\/$/, "");
        const api = async (path, method = "GET", body) => {
          const response = await fetch(url + path, {
            method,
            headers: { Accept: "application/json", Authorization: "Bearer " + session.token, "Content-Type": "application/json" },
            ...(body ? { body: JSON.stringify(body) } : {}),
          });
          if (!response.ok) throw new Error(path + ": " + response.status + " " + await response.text());
          return response.json();
        };
        await api("/providers/credentials", "POST", { providerId: "anthropic", apiKey: "sk-ant-mock", baseUrl: ${JSON.stringify(process.env.DRIVE_MODEL_URL)} });
        const model = { providerId: "anthropic", modelId: "claude-sonnet-5-5", credentialLabel: null, reasoningEffort: null };
        await api("/account/ai-preferences", "PUT", { agentModel: model, alternativeModel: model });
        const profile = await api("/account/profile");
        return { session, user: profile.data ?? profile };
      })()`,
    );
    console.log(`DRIVE_API ${JSON.stringify(session)}`);
    // Signed in to the drive's account, whose API is this computer's own.
    await window.webContents.executeJavaScript(
      `(() => {
        localStorage.setItem("blame.app.cloud-session.v1", JSON.stringify({ token: "drive", user: ${JSON.stringify(user)} }));
        localStorage.setItem("blame.agent-import-done.v1", "true");
        localStorage.setItem("blame.runtime-offer-done.v1", "true");
        localStorage.setItem("blame.runtime-preference.v1", JSON.stringify({ profile: "direct", source: "account-default", confirmedCloudUploadAt: "2026-11-30T00:00:00.000Z" }));
      })()`,
    );
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [process.env.DRIVE_PROJECT],
    });
    window.webContents.reload();
    const opened = await windowShowing(BrowserWindow, "Open");
    await opened.webContents.executeJavaScript(
      `window.blame.projectWindows.openProject(${JSON.stringify(process.env.DRIVE_PROJECT)}); true`,
    );
    const board = await windowShowing(BrowserWindow, "Agent Queue");
    board.setSize(1480, 940);
    console.log("DRIVE_READY");
  }

  await import(pathToFileURL(join(application, "out/main/index.js")).href);
}

/** The answer to a call about what is outside, or none for the app's own. */
async function scriptedCall(channel, [input, second]) {
  if (channel === "story-servers:list" && script.servers)
    return { value: script.servers };
  if (channel === "engine:call") {
    const answer = script.worktrees[`engine:${input}:${second?.storyId}`];
    return answer ? scriptedAnswer(answer) : undefined;
  }
  if (channel === "workspace:get-runtime-status" && script.runtimeReady)
    return { value: { status: "ready" } };
  if (!channel.startsWith("workspace:")) return undefined;
  const path = input?.worktree ?? input?.root ?? input?.cwd;
  if (typeof path !== "string" || !path.startsWith("/drive/")) return undefined;
  const name = channel.slice("workspace:".length);
  console.log(
    `DRIVE_CALL ${JSON.stringify({ name, path, background: input.background === true, action: input.action, configurationId: input.configurationId, runConfigurationId: input.runConfigurationId, runConfigurations: input.runConfigurations?.length })}`,
  );
  const worktree = script.worktrees[path] ?? {};
  if (name === "read-file" && !input.path.endsWith("preview-manifest.json"))
    throw new Error(`ENOENT: no such file or directory, open '${input.path}'`);
  const answer = worktree[name];
  if (!answer)
    throw new Error(`ENOENT: no such file or directory, open '${path}'`);
  return scriptedAnswer(answer);
}

async function scriptedAnswer(answer) {
  if (answer.delay) await delay(answer.delay);
  if (answer.error)
    throw Object.assign(new Error(answer.error), {
      name: answer.errorName ?? "Error",
    });
  return { value: answer.value ?? null };
}

async function windowShowing(BrowserWindow, text, timeoutMs = 90_000) {
  const check = `document.readyState === "complete" && Boolean(document.body?.innerText.includes(${JSON.stringify(text)}))`;
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed() || window.webContents.isLoading()) continue;
      if (await window.webContents.executeJavaScript(check).catch(() => false))
        return window;
    }
    await delay(50);
  }
  throw new Error(`No window showed "${text}"`);
}

if (process.versions.electron) await inElectron();
else await drive();
