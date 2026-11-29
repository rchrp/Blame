// Drives the built desktop app connected to a Blame server, in an isolated
// profile, against a paced model: a Direct story starts on the server, the
// app quits while the agent waits for its model, the agent's turn ends on
// the server with no app attached, and the app, started again, finds the
// story in review. It prints each check and takes screenshots.
//
//   pnpm --filter @blame/desktop build
//   pnpm --filter @blame/api build
//   node scripts/server-drive.mjs --out /tmp/server-shots [--keep] [--local]
//
// With --local the app runs everything itself, as without a server: the
// same story starts and reaches review, with the app open throughout.
// With --ssh <host> [--ssh-config file] the server is the one installed on
// that Linux computer (install-server.mjs): the project, the model and the
// agent are there, the app reaches them through SSH, and quitting the app
// cuts its SSH session. Use a throwaway server: the drive starts it again
// with its data (API, sessions, stories' ledger) wiped.
//
// With --story-on <host> [--ssh-config file] the app runs as without a
// server, and that Linux computer is one the person added: one story of the
// project is placed there (`runnerId`), another stays here. The server's
// story runs there from the project's copy the app pushed, writes to this
// computer's API through SSH, ends while the app is closed, and is found in
// review when it comes back; this computer's story never reaches the server.
//
// The server is out/server/blame-server.mjs with its own socket and data;
// nothing reaches a real runtime VM or the app's own data.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { connect as connectSocket } from "node:net";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const here = fileURLToPath(new URL(".", import.meta.url));
const application = resolve(here, "..");
// The agent's one model request waits this long: the app quits meanwhile.
const agentThinkingMs = 25_000;
const finalReply = "Done while the app was closed.";

// ---------------------------------------------------------------- the model

function userText(message) {
  if (!message) return "";
  return typeof message.content === "string"
    ? message.content
    : message.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("\n");
}

function decide(body) {
  const tools = (body.tools ?? []).map((tool) => tool.name);
  if (tools.includes("finish_task"))
    return { agent: true, wait: agentThinkingMs, tool: "finish_task", input: { summary: finalReply } };
  // A project's code practices, analysed once before its first story.
  if (tools.includes("submit_project_code_practices")) {
    const practice = { detected: true, comment: "The project's samples follow it." };
    return {
      wait: 100,
      tool: "submit_project_code_practices",
      input: { projectState: "starter", practices: { coding_style: practice, unit_tests: practice, layered_architecture: practice, commit_message_convention: practice } },
    };
  }
  return { wait: 100, pieces: ["Slow story"] };
}

function sseOf({ pieces, tool, input }) {
  const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  const out = [
    event("message_start", {
      type: "message_start",
      message: { id: "msg_mock", type: "message", role: "assistant", model: "mock", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1200, output_tokens: 1 } },
    }),
  ];
  if (tool) {
    out.push(
      event("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `toolu_${Math.random().toString(36).slice(2)}`, name: tool, input: {} } }),
      event("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } }),
      event("content_block_stop", { type: "content_block_stop", index: 0 }),
    );
  } else {
    out.push(event("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }));
    for (const piece of pieces)
      out.push(event("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: piece } }));
    out.push(event("content_block_stop", { type: "content_block_stop", index: 0 }));
  }
  out.push(
    event("message_delta", { type: "message_delta", delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 40 } }),
    event("message_stop", { type: "message_stop" }),
  );
  return out.join("");
}

async function startModel({ agentWaitMs } = {}) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    let body = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    } catch {
      // Not a model request.
    }
    const plan = decide(body);
    if (plan.agent && agentWaitMs !== undefined) plan.wait = agentWaitMs;
    const entry = { agent: Boolean(plan.agent), receivedAt: Date.now(), answeredAt: undefined, firstUser: userText((body.messages ?? []).find?.((message) => message.role === "user")) };
    requests.push(entry);
    await delay(plan.wait);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(sseOf(plan));
    entry.answeredAt = Date.now();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { port: server.address().port, requests, close: () => (server.closeAllConnections(), server.close()) };
}

// -------------------------------------------------------------------- driver

async function drive() {
  const options = parseOptions(process.argv.slice(2));
  if (options.local) return driveLocal(options);
  if (options.ssh) return driveSsh(options);
  if (options.storyOn) return driveStoryOnServer(options);
  const { BlameServerClient } = await import("../src/server/server-client.ts");
  // A short path: a Unix socket's is limited to about a hundred bytes.
  const scratch = await mkdtemp("/tmp/bsd-");
  await mkdir(options.out, { recursive: true });
  const project = join(scratch, "project");
  await prepareProject(project);
  const model = await startModel();
  const socket = join(scratch, "state", "server.sock");
  const serverEnv = {
    ...process.env,
    BLAME_SERVER_STATE_DIR: join(scratch, "state"),
    BLAME_SERVER_DATA_DIR: join(scratch, "data"),
    LIMA_HOME: join(scratch, "lima"),
    BLAME_ENGINE_LOG: "warn",
  };
  delete serverEnv.ELECTRON_RUN_AS_NODE;
  const server = spawn(process.execPath, [join(application, "out/server/blame-server.mjs"), "serve"], {
    env: serverEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverOutput = "";
  server.stdout.on("data", (data) => (serverOutput += data));
  server.stderr.on("data", (data) => (serverOutput += data));
  const checks = [];
  const check = (what, ok, detail = "") => {
    checks.push({ what, ok });
    console.log(`${ok ? "PASS" : "FAIL"} ${what}${detail ? `: ${detail}` : ""}`);
    if (!ok) process.exitCode = 1;
  };
  let app;
  let probe;
  try {
    await until(() => answers(socket), 30_000, "the Blame server's socket");
    check("the Blame server listens on its socket", true, socket);
    probe = new BlameServerClient({ socket, client: { name: "server drive", version: "1" } }).start();
    const debugPort = 9300 + Math.floor(Math.random() * 400);
    app = launch({ scratch, model, socket, debugPort, relaunch: false });
    await until(() => app.output().includes("SERVER_DRIVE_READY"), 120_000, "the app to open the project");
    let cdp = await connect(debugPort);
    const story = await startStory(cdp, options, check);

    // The agent waits for its model: the app quits now.
    await until(() => model.requests.some((request) => request.agent), 60_000, "the agent's model request");
    const asked = model.requests.find((request) => request.agent);
    check("the story's agent asks its model on the server", Boolean(asked));
    await cdp.shot(options.out, "01-story-running");
    const quitAt = Date.now();
    await app.quit();
    check("the app quit while the agent waited", !asked.answeredAt, `${((Date.now() - quitAt) / 1000).toFixed(1)} s to quit`);
    check("the Blame server goes on without the app", server.exitCode === null);
    const runningWithoutApp = await probe.request("engine.call", { method: "running", input: undefined });
    check("the story's turn still runs on the server, with no app attached", runningWithoutApp.includes(story.engineSessionId), JSON.stringify(runningWithoutApp));
    await until(async () => !(await probe.request("engine.call", { method: "running", input: undefined })).includes(story.engineSessionId), 90_000, "the turn to end on the server");
    const [status] = await probe.request("engine.call", { method: "status", input: { sessions: [story.engineSessionId] } });
    check("the model answered while the app was closed", Boolean(asked.answeredAt) && asked.answeredAt > quitAt, asked.answeredAt ? `${((asked.answeredAt - quitAt) / 1000).toFixed(1)} s after the quit` : "never");
    check("the turn ended on the server with the agent's finish_task", status?.lastReply === finalReply && status?.lastOutcome?.status === "completed", JSON.stringify({ lastOutcome: status?.lastOutcome, lastReply: status?.lastReply, turns: status?.turns }));

    // The app comes back: it attaches to the same server and finds the story done.
    app = launch({ scratch, model, socket, debugPort: debugPort + 1, relaunch: true });
    await until(() => app.output().includes("SERVER_DRIVE_READY"), 120_000, "the app to open the project again");
    cdp = await connect(debugPort + 1);
    await until(async () => (await storyOf(cdp, story))?.status === "in-review", 150_000, "the story to reach review after the app came back").catch(() => undefined);
    const settled = await storyOf(cdp, story);
    check("the app, started again, finds the story in review", settled?.status === "in-review" && !settled.agentStatus, JSON.stringify({ status: settled?.status, agentStatus: settled?.agentStatus, agentLastError: settled?.agentLastError }));
    check("the same session, one turn, no second model request", settled?.engineSessionId === story.engineSessionId && model.requests.filter((request) => request.agent).length === 1, `${model.requests.filter((request) => request.agent).length} agent requests`);
    await dismissPreviewSetup(cdp);
    await delay(1500);
    await cdp.shot(options.out, "02-in-review-after-reopen");
    const log = await readFile(join(scratch, "data", "server.log"), "utf8");
    const kept = JSON.parse(await readFile(join(scratch, "data", "client-state.json"), "utf8"));
    check("the server keeps the account's connection sealed and the window's projects", typeof kept.connect === "string" && !kept.connect.includes("http") && kept.windows?.length >= 1, `${kept.windows?.length} windows`);
    check("the server lists no approval waiting", Array.isArray(await probe.request("server.approvals")));
    check("the server saw the app leave and come back", (log.match(/client attached: Blame desktop/g) ?? []).length >= 2 && log.includes("client detached: Blame desktop"));
    if (options.keep) {
      console.log(`SERVER_DRIVE_KEEP port=${debugPort + 1} socket=${socket}`);
      await new Promise((done) => process.once("SIGTERM", done));
    }
    await app.quit();
    app = undefined;
    probe.close();
    probe = undefined;
    server.kill("SIGTERM");
    const code = await new Promise((done) => server.once("exit", done));
    check("SIGTERM stops the server and removes its socket", code === 0 && !existsSync(socket), `exit ${code}`);
  } catch (error) {
    console.error(app?.output().slice(-6000));
    console.error(serverOutput.slice(-3000));
    console.error(error);
    process.exitCode = 1;
  } finally {
    probe?.close();
    await app?.quit().catch(() => undefined);
    if (server.exitCode === null) server.kill("SIGKILL");
    model.close();
    console.log(`checks: ${checks.filter((item) => item.ok).length}/${checks.length}`);
    if (process.exitCode) console.log(`scratch kept at ${scratch}`);
    else await rm(scratch, { force: true, recursive: true });
    process.exit(process.exitCode ?? 0);
  }
}

// The same story with no server: the app's own engine host runs it.
async function driveLocal(options) {
  const scratch = await mkdtemp("/tmp/bsd-");
  await mkdir(options.out, { recursive: true });
  await prepareProject(join(scratch, "project"));
  const model = await startModel();
  const checks = [];
  const check = (what, ok, detail = "") => {
    checks.push({ what, ok });
    console.log(`${ok ? "PASS" : "FAIL"} ${what}${detail ? `: ${detail}` : ""}`);
    if (!ok) process.exitCode = 1;
  };
  let app;
  try {
    const debugPort = 9300 + Math.floor(Math.random() * 400);
    app = launch({ scratch, model, debugPort, relaunch: false });
    await until(() => app.output().includes("SERVER_DRIVE_READY"), 120_000, "the app to open the project");
    const cdp = await connect(debugPort);
    const story = await startStory(cdp, options, check);
    await until(async () => (await storyOf(cdp, story))?.status === "in-review", 120_000, "the story to reach review");
    const settled = await storyOf(cdp, story);
    check("the story reaches review, its agent in the app", settled?.status === "in-review" && !settled.agentStatus);
    check("one model request for the story's turn", model.requests.filter((request) => request.agent).length === 1);
    await dismissPreviewSetup(cdp);
    await delay(1500);
    await cdp.shot(options.out, "local-in-review");
  } catch (error) {
    console.error(app?.output().slice(-6000));
    console.error(error);
    process.exitCode = 1;
  } finally {
    await app?.quit().catch(() => undefined);
    model.close();
    console.log(`checks: ${checks.filter((item) => item.ok).length}/${checks.length}`);
    if (process.exitCode) console.log(`scratch kept at ${scratch}`);
    else await rm(scratch, { force: true, recursive: true });
    process.exit(process.exitCode ?? 0);
  }
}

// The model on the server's computer, where the agent calls it: it says
// when the agent asks and when it answered, as lines on SSH's stdout, and
// stops when SSH closes.
const remoteModel = `import { createServer } from "node:http";
${userText.toString()}
${decide.toString().replace("agentThinkingMs", String(agentThinkingMs)).replace("finalReply", JSON.stringify(finalReply))}
${sseOf.toString()}
const server = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  let body = {};
  try { body = JSON.parse(Buffer.concat(chunks).toString() || "{}"); } catch {}
  const plan = decide(body);
  if (plan.agent) console.log("MOCK_AGENT_ASKED");
  await new Promise((done) => setTimeout(done, plan.wait));
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(sseOf(plan));
  if (plan.agent) console.log("MOCK_AGENT_ANSWERED");
});
server.listen(0, "127.0.0.1", () => console.log("MOCK_READY " + server.address().port));
process.stdin.resume();
process.stdin.on("end", () => process.exit(0));
`;

async function driveSsh(options) {
  const { BlameServerClient } = await import("../src/server/server-client.ts");
  const { sshDial } = await import("../src/server/server-dial.ts");
  const target = { host: options.ssh, config: options.sshConfig };
  const sshArgs = [...(target.config ? ["-F", target.config] : []), "-o", "BatchMode=yes", "-T", target.host];
  const remote = (command, input) =>
    new Promise((done, fail) => {
      const child = spawn("ssh", [...sshArgs, command], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.on("data", (data) => (out += data));
      child.stderr.on("data", (data) => (err += data));
      child.stdin.end(input ?? "");
      child.once("exit", (code) => (code === 0 ? done(out.trim()) : fail(new Error(`${command}: ${err || out}`))));
    });
  const scratch = await mkdtemp("/tmp/bsd-");
  await mkdir(options.out, { recursive: true });
  const checks = [];
  const check = (what, ok, detail = "") => {
    checks.push({ what, ok });
    console.log(`${ok ? "PASS" : "FAIL"} ${what}${detail ? `: ${detail}` : ""}`);
    if (!ok) process.exitCode = 1;
  };
  // A test server, started again with no data.
  await remote("systemctl --user stop blame-server && rm -rf ~/.local/share/blame-server/api ~/.local/share/blame-server/engine ~/.local/share/blame-server/device-credentials ~/.local/share/blame-server/*.json && systemctl --user start blame-server");
  const home = await remote("echo $HOME");
  const project = `${home}/blame-drive/project`;
  // Commits are signed with the server's own Git identity.
  await remote("git config --global user.name >/dev/null || git config --global user.name 'Blame Drive'; git config --global user.email >/dev/null || git config --global user.email drive@example.invalid");
  await remote(`rm -rf ~/blame-drive && mkdir -p ${project}/src && cd ${project} && printf '%s\n' '{"name":"project","version":"1.0.0","type":"module"}' > package.json && echo 'export const shop = "Shop"' > src/index.js && git init -q -b main && git -c user.name=Demo -c user.email=demo@example.com add -A && git -c user.name=Demo -c user.email=demo@example.com commit -q -m "Initial commit"`);
  await remote("cat > ~/blame-drive/model.mjs", remoteModel);
  const model = spawn("ssh", [...sshArgs, "exec node ~/blame-drive/model.mjs"], { stdio: ["pipe", "pipe", "pipe"] });
  const modelEvents = [];
  let modelPort;
  model.stdout.on("data", (data) => {
    for (const line of String(data).split("\n").filter(Boolean)) {
      if (line.startsWith("MOCK_READY ")) modelPort = Number(line.slice(11));
      else modelEvents.push({ line, at: Date.now() });
    }
  });
  const status = (input) =>
    probe.request("engine.call", { method: "status", input: { sessions: [input] } });
  let probe;
  let app;
  try {
    await until(() => Boolean(modelPort), 30_000, "the model on the server");
    probe = new BlameServerClient({
      dial: sshDial({ host: target.host, configFile: target.config, controlPath: "/tmp/bssh-drive-%C" }),
      client: { name: "server drive", version: "1" },
      callWaitMs: 15_000,
    }).start();
    const server = await probe.request("server.status");
    check("the Blame server answers through SSH", Boolean(server.version), `${server.version}, pid ${server.pid}`);
    const debugPort = 9300 + Math.floor(Math.random() * 400);
    app = launch({ scratch, model: { port: modelPort }, ssh: target, project, debugPort, relaunch: false });
    await until(() => app.output().includes("SERVER_DRIVE_READY"), 120_000, "the app to open the project on the server");
    let cdp = await connect(debugPort);
    const session = await cdp.evaluate("window.blame.localApi.session()");
    const own = await probe.request("server.localApi");
    check("the app uses the server's own API, through an SSH forward", session.token === own.token && session.url !== own.url, `${session.url} → ${own.url}`);
    const story = await startStory(cdp, options, check);
    await until(() => modelEvents.some((event) => event.line === "MOCK_AGENT_ASKED"), 60_000, "the agent's model request on the server");
    check("the story's agent asks its model on the server", true);
    await cdp.shot(options.out, "ssh-01-story-running");
    const quitAt = Date.now();
    await app.quit();
    check("the app quit, its SSH session with it, while the agent waited", !modelEvents.some((event) => event.line === "MOCK_AGENT_ANSWERED"), `${((Date.now() - quitAt) / 1000).toFixed(1)} s to quit`);
    const running = await probe.request("engine.call", { method: "running", input: undefined });
    check("the turn still runs on the server, with no app attached", running.includes(story.engineSessionId), JSON.stringify(running));
    await until(async () => !(await probe.request("engine.call", { method: "running", input: undefined })).includes(story.engineSessionId), 90_000, "the turn to end on the server");
    const answered = modelEvents.find((event) => event.line === "MOCK_AGENT_ANSWERED");
    check("the model answered while the app was closed", Boolean(answered) && answered.at > quitAt, answered ? `${((answered.at - quitAt) / 1000).toFixed(1)} s after the quit` : "never");
    const [ended] = await status(story.engineSessionId);
    check("the turn ended on the server with the agent's finish_task", ended?.lastReply === finalReply && ended?.lastOutcome?.status === "completed", JSON.stringify({ lastOutcome: ended?.lastOutcome, turns: ended?.turns }));

    app = launch({ scratch, model: { port: modelPort }, ssh: target, project, debugPort: debugPort + 1, relaunch: true });
    await until(() => app.output().includes("SERVER_DRIVE_READY"), 120_000, "the app to open the project again");
    cdp = await connect(debugPort + 1);
    await until(async () => (await storyOf(cdp, story))?.status === "in-review", 150_000, "the story in review after the app came back").catch(() => undefined);
    const settled = await storyOf(cdp, story);
    check("the app, started again, finds the story in review", settled?.status === "in-review" && !settled.agentStatus, JSON.stringify({ status: settled?.status, agentStatus: settled?.agentStatus }));
    const files = await cdp.evaluate(`window.blame.workspace.listDirectory({ root: ${JSON.stringify(project)} })`).catch((error) => String(error));
    check("the app lists the project's files on the server", JSON.stringify(files).includes("package.json"), JSON.stringify(files).slice(0, 120));
    // What a path on the server means nothing for here: refused, not opened on this computer.
    const terminal = await cdp.evaluate(`window.blame.terminal.start({ cwd: ${JSON.stringify(project)} }).then(() => "started", (error) => String(error))`);
    check("a terminal is refused rather than opened on this computer", terminal.includes("not available yet"), terminal);
    const opened = await cdp.evaluate(`window.blame.openPath(${JSON.stringify(project)})`);
    check("opening the project in Finder is refused", String(opened).includes("Blame server"), opened);
    // A key saved "on this device" while the app works on a server on another computer: the
    // server keeps it, sealed; this computer never holds it, and gives the server none of its own.
    const storage = await cdp.evaluate(`window.blame.engine.call("credentialStorage", undefined)`).catch((error) => String(error));
    const deviceKey = "sk-server-drive-device-key";
    const saved = await cdp
      .evaluate(`window.blame.engine.call("saveCredential", { storage: "device", providerId: "openai", label: "server-drive", apiKey: ${JSON.stringify(deviceKey)}, baseUrl: null })`)
      .catch((error) => ({ error: String(error) }));
    const onServer = await remote("cat ~/.local/share/blame-server/device-credentials/credentials.json 2>/dev/null || true");
    const inClear = (await remote(`grep -rl ${deviceKey} ~/.local/share/blame-server 2>/dev/null || true`)).trim();
    const hereIndex = join(scratch, "profile", "device-credentials", "credentials.json");
    const here = existsSync(hereIndex) ? await readFile(hereIndex, "utf8") : "";
    check(
      "a key saved for this device is kept by the server, sealed, not by this computer",
      storage?.device === true && onServer.includes("server-drive") && !inClear && !here.includes("server-drive"),
      JSON.stringify({ storage, saved: saved?.label ?? saved, onServer: onServer.includes("server-drive"), inClear, here: here.includes("server-drive") }),
    );
    if (saved?.id) await cdp.evaluate(`window.blame.engine.call("deleteCredential", { id: ${JSON.stringify(saved.id)} })`).catch(() => undefined);
    await dismissPreviewSetup(cdp);
    await delay(1500);
    await cdp.shot(options.out, "ssh-02-in-review-after-reopen");
    const log = await remote("cat ~/.local/share/blame-server/server.log");
    check("the server saw the app leave and come back", (log.match(/client attached: Blame desktop/g) ?? []).length >= 2 && log.includes("client detached: Blame desktop"));
  } catch (error) {
    console.error(app?.output().slice(-6000));
    console.error(error);
    process.exitCode = 1;
  } finally {
    probe?.close();
    await app?.quit().catch(() => undefined);
    model.stdin.end();
    model.kill();
    await remote("rm -rf ~/blame-drive").catch(() => undefined);
    console.log(`checks: ${checks.filter((item) => item.ok).length}/${checks.length}`);
    if (process.exitCode) console.log(`scratch kept at ${scratch}`);
    else await rm(scratch, { force: true, recursive: true });
    process.exit(process.exitCode ?? 0);
  }
}

async function driveStoryOnServer(options) {
  const { BlameServerClient } = await import("../src/server/server-client.ts");
  const { sshDial } = await import("../src/server/server-dial.ts");
  const target = { host: options.storyOn, config: options.sshConfig };
  const sshArgs = [...(target.config ? ["-F", target.config] : []), "-o", "BatchMode=yes", "-T", target.host];
  const remote = (command, input) =>
    new Promise((done, fail) => {
      const child = spawn("ssh", [...sshArgs, command], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.on("data", (data) => (out += data));
      child.stderr.on("data", (data) => (err += data));
      child.stdin.end(input ?? "");
      child.once("exit", (code) => (code === 0 ? done(out.trim()) : fail(new Error(`${command}: ${err || out}`))));
    });
  const scratch = await mkdtemp("/tmp/bsd-");
  await mkdir(options.out, { recursive: true });
  const checks = [];
  const check = (what, ok, detail = "") => {
    checks.push({ what, ok });
    console.log(`${ok ? "PASS" : "FAIL"} ${what}${detail ? `: ${detail}` : ""}`);
    if (!ok) process.exitCode = 1;
  };
  // A test server, started again with no data but its name.
  const data = "~/.local/share/blame-server";
  await remote(`systemctl --user stop blame-server && rm -rf ${data}/api ${data}/engine ${data}/projects ${data}/device-credentials ${data}/*.json && systemctl --user start blame-server`);
  await remote("rm -rf ~/blame-drive && mkdir -p ~/blame-drive && cat > ~/blame-drive/model.mjs", remoteModel);
  // An older Blame server there: the app updates it, as for a server added long ago.
  await remote("printf 'dev-older\\n' > ~/.local/lib/blame-server/current/version");
  const model = spawn("ssh", [...sshArgs, "exec node ~/blame-drive/model.mjs"], { stdio: ["pipe", "pipe", "pipe"] });
  const modelEvents = [];
  let modelPort;
  model.stdout.on("data", (chunk) => {
    for (const line of String(chunk).split("\n").filter(Boolean)) {
      if (line.startsWith("MOCK_READY ")) modelPort = Number(line.slice(11));
      else modelEvents.push({ line, at: Date.now() });
    }
  });
  // This computer's story ends at once; the server's waits for its model.
  const localModel = await startModel({ agentWaitMs: 500 });
  const project = join(scratch, "project");
  await prepareProject(project);
  let probe;
  let app;
  try {
    await until(() => Boolean(modelPort), 30_000, "the model on the server");
    probe = new BlameServerClient({
      dial: sshDial({ host: target.host, configFile: target.config, controlPath: "/tmp/bssh-drive-%C" }),
      client: { name: "server drive", version: "1" },
      callWaitMs: 15_000,
    }).start();
    const server = await probe.request("server.status");
    check("the Blame server answers through SSH and names itself", /^[a-z0-9]{12}$/.test(server.id ?? ""), `${server.version}, ${server.id}`);
    const runnerId = `server:${server.id}`;
    // The app keeps its data in a folder of its name inside the profile.
    const userData = join(scratch, "profile", "dev.blame.desktop.development");
    await mkdir(userData, { recursive: true });
    await writeFile(join(userData, "servers.json"), JSON.stringify({ servers: [{ host: target.host, ...(target.config ? { sshConfig: target.config } : {}) }] }));
    const debugPort = 9300 + Math.floor(Math.random() * 400);
    app = launch({ scratch, model: localModel, project, debugPort, relaunch: false, serverModelUrl: `http://127.0.0.1:${modelPort}` });
    await until(() => app.output().includes("SERVER_DRIVE_READY"), 120_000, "the app to open the project");
    let cdp = await connect(debugPort);
    let servers = [];
    await until(async () => {
      servers = await cdp.evaluate("window.blame.storyServers.list()");
      return servers.some((item) => item.state === "connected" && item.runnerId === runnerId);
    }, 60_000, "the app to connect to the server").catch(() => undefined);
    check("the app lists the server, connected, by the name it gave itself", servers.some((item) => item.state === "connected" && item.runnerId === runnerId), JSON.stringify(servers));
    // Set up from the app, as its "Add a server" window does: checked, and the Blame
    // server of this checkout installed (or kept).
    const checked = await cdp.evaluate(`window.blame.storyServers.check(${JSON.stringify(target.host)})`).catch((error) => ({ error: String(error) }));
    check("the app checks the server over SSH", Array.isArray(checked?.problems) && !checked.problems.length && Boolean(checked.installed), JSON.stringify(checked));
    const installed = await cdp.evaluate(`window.blame.storyServers.install(${JSON.stringify(target.host)})`).catch((error) => ({ error: String(error) }));
    check("the app installs the Blame server of this checkout there", Boolean(installed?.version) && !installed.error, JSON.stringify(installed).slice(0, 300));
    await until(async () => (await cdp.evaluate("window.blame.storyServers.list()")).some((item) => item.state === "connected" && item.version === installed?.version), 90_000, "the app to reach the new version").catch(() => undefined);

    const projects = ((await api(cdp, "/projects")) ?? []).map((item) => item.transformerData?.[0] ?? item);
    const projectId = projects.find((item) => item.name === "project")?.id;
    check("the project is known to this computer's API", Boolean(projectId));
    await dismissPreviewSetup(cdp);
    const here = await api(cdp, "/projects/user-stories", "POST", { projectId, title: "Here", summary: "Stay on this computer.", status: "ready", runMode: "direct" });
    // A preview variable of the project, set on this computer: it goes to the server sealed.
    const secret = "drive-secret-value-73";
    await cdp.evaluate(`window.blame.previewEnvironment.set({ worktree: ${JSON.stringify(project)}, key: "SHOP_NAME", scope: "project", value: ${JSON.stringify(secret)} })`);
    // As the selector places it: a Local Container on the server.
    // Its model's key is this computer's "server" one, which the server's model takes.
    const there = await api(cdp, "/projects/user-stories", "POST", { projectId, title: "There", summary: "Take your time on the server.", status: "ready", runMode: "local-container", runnerId, requestedModel: { providerId: "anthropic", modelId: "claude-sonnet-5-5", credentialLabel: "server" } });
    await cdp.evaluate(`window.blame.engine.call("storyRefresh", {})`);
    let hereStory;
    let thereStory;
    await until(async () => {
      hereStory = await storyOf(cdp, { ...here, projectId });
      thereStory = await storyOf(cdp, { ...there, projectId });
      return Boolean(hereStory?.engineSessionId && thereStory?.status === "in-progress" && thereStory.agentStatus === "Running" && thereStory.engineSessionId);
    }, 120_000, "both stories to start").catch(() => undefined);
    check("the server's story starts there, in a worktree of its own", thereStory?.status === "in-progress" && thereStory?.workspaceMode === "local-container" && String(thereStory?.worktree ?? "").includes("/.local/share/blame/runtime/worktrees/"), JSON.stringify({ status: thereStory?.status, mode: thereStory?.workspaceMode, worktree: thereStory?.worktree, error: thereStory?.agentLastError, servers: thereStory?.status === "in-progress" ? undefined : await cdp.evaluate("window.blame.storyServers.list()") }));
    const variables = await remote(`cat ${data}/preview-variables.json 2>/dev/null || true`);
    check("the project's preview variables reached the server, sealed", variables.includes("SHOP_NAME") && !variables.includes(secret) && !(await remote(`grep -rl ${secret} ${data} 2>/dev/null || true`)));
    const copied = thereStory?.worktree ? await remote(`git -C ${thereStory.worktree} log --format=%s -1 && git -C ${thereStory.worktree} config user.email`).catch((error) => String(error)) : "";
    check("the app pushed the project's branch and its Git identity to the server", copied.includes("Initial commit") && copied.includes("demo@example.com"), copied.replace(/\n/g, " | "));
    await until(() => modelEvents.some((event) => event.line === "MOCK_AGENT_ASKED"), 60_000, "the agent's model request on the server").catch(() => undefined);
    check("the server's agent asks its model there, with the key this computer gave it", modelEvents.some((event) => event.line === "MOCK_AGENT_ASKED"));
    const keys = await cdp.evaluate(`window.blame.storyServers.keys(${JSON.stringify(target.host)})`).catch((error) => ({ error: String(error) }));
    const keyFile = await remote(`cat ${data}/device-credentials/credentials.json 2>/dev/null || true`);
    check(
      "the server keeps that key, sealed, and no other of this computer",
      Array.isArray(keys) && keys.length === 1 && keys[0].providerId === "anthropic" && keys[0].label === "server" && !keyFile.includes("sk-ant-server-mock") && !(await remote(`grep -rl sk-ant- ${data} 2>/dev/null || true`)),
      JSON.stringify(keys),
    );
    await until(() => localModel.requests.some((request) => request.agent && request.firstUser.includes("Stay on this computer")), 60_000, "this computer's agent to ask its model").catch(() => undefined);
    const running = await probe.request("engine.call", { method: "running", input: undefined });
    check("this computer's story runs here, never on the server", Boolean(hereStory?.engineSessionId) && !running.includes(hereStory.engineSessionId) && localModel.requests.some((request) => request.agent && request.firstUser.includes("Stay on this computer")), JSON.stringify({ here: hereStory?.engineSessionId, serverRuns: running }));
    await until(async () => (await storyOf(cdp, { ...here, projectId }))?.status === "in-review", 90_000, "this computer's story to reach review").catch(() => undefined);
    hereStory = await storyOf(cdp, { ...here, projectId });
    check("this computer's story reaches review here", hereStory?.status === "in-review", hereStory?.status);
    check("the app's own model never saw the server's story", !localModel.requests.some((request) => request.firstUser.includes("Take your time on the server")));
    await cdp.shot(options.out, "story-on-01-running");

    const quitAt = Date.now();
    await app.quit();
    check("the app quit while the server's agent waited for its model", !modelEvents.some((event) => event.line === "MOCK_AGENT_ANSWERED"), `${((Date.now() - quitAt) / 1000).toFixed(1)} s to quit`);
    const stillRunning = await probe.request("engine.call", { method: "running", input: undefined });
    check("the server's turn still runs with no app attached", stillRunning.includes(thereStory?.engineSessionId), JSON.stringify(stillRunning));
    await until(async () => !(await probe.request("engine.call", { method: "running", input: undefined })).includes(thereStory?.engineSessionId), 90_000, "the turn to end on the server").catch(() => undefined);
    const answered = modelEvents.find((event) => event.line === "MOCK_AGENT_ANSWERED");
    check("the model answered while the app was closed", Boolean(answered) && answered.at > quitAt, answered ? `${((answered.at - quitAt) / 1000).toFixed(1)} s after the quit` : "never");

    app = launch({ scratch, model: localModel, project, debugPort: debugPort + 1, relaunch: true });
    await until(() => app.output().includes("SERVER_DRIVE_READY"), 120_000, "the app to open the project again");
    cdp = await connect(debugPort + 1);
    await until(async () => (await storyOf(cdp, { ...there, projectId }))?.status === "in-review", 150_000, "the server's story in review").catch(() => undefined);
    thereStory = await storyOf(cdp, { ...there, projectId });
    check("the app, back, finds the server's story in review", thereStory?.status === "in-review" && !thereStory.agentStatus, JSON.stringify({ status: thereStory?.status, agentStatus: thereStory?.agentStatus }));
    const records = await api(cdp, `/engine/sessions/${thereStory?.engineSessionId}/records?after=0`).catch((error) => String(error));
    check("its conversation reached this computer's API", JSON.stringify(records).includes(finalReply), JSON.stringify(records).slice(0, 120));
    const files = await cdp.evaluate(`window.blame.workspace.listDirectory({ root: ${JSON.stringify(thereStory?.worktree ?? "")} })`).catch((error) => String(error));
    check("the app lists the story's files on the server", JSON.stringify(files).includes("package.json"), JSON.stringify(files).slice(0, 120));
    // Its terminal is on the server, through SSH, in its worktree.
    const terminal = await cdp.evaluate(`(async () => {
      const worktree = ${JSON.stringify(thereStory?.worktree ?? "")};
      const { id } = await window.blame.terminal.start({ cwd: worktree });
      let text = "";
      const off = window.blame.terminal.onEvent(id, (event) => { text += event.data ?? ""; });
      await new Promise((done) => setTimeout(done, 1500));
      await window.blame.terminal.write({ id, data: "pwd\\r" });
      for (let attempt = 0; attempt < 60 && !text.includes(worktree); attempt += 1)
        await new Promise((done) => setTimeout(done, 250));
      off();
      await window.blame.terminal.stop(id);
      return text;
    })()`).catch((error) => String(error));
    check("the server story's terminal opens there, in its worktree", terminal.includes(thereStory?.worktree ?? "\0"), JSON.stringify(terminal.slice(-200)));

    // The agent's work on the server, as its edit would leave it: reviewed and merged here.
    const serverWorktree = thereStory.worktree;
    await remote(`printf '%s\\n' 'export const shop = "Server"' > ${thereStory.worktree}/src/index.js`);
    const stats = await cdp.evaluate(`window.blame.workspace.gitDiffStats({ root: ${JSON.stringify(thereStory.worktree)} })`).catch((error) => String(error));
    check("the story's diff is read on the server", JSON.stringify(stats).includes("index.js") || /"(?:additions|insertions|files)":[1-9]/.test(JSON.stringify(stats)), JSON.stringify(stats).slice(0, 160));
    const outcome = await cdp
      .evaluate(`window.blame.engine.call("storyApprove", { storyId: ${JSON.stringify(there.id)}, push: false, model: { providerId: "anthropic", modelId: "claude-sonnet-5-5" } })`)
      .catch((error) => ({ error: String(error) }));
    const merged = await readFile(join(project, "src/index.js"), "utf8");
    const log = (await execFileAsync("git", ["log", "--format=%s", "-3"], { cwd: project })).stdout;
    check("Approve & Merge brings the server's work into the project here", merged.includes("Server") && !outcome?.error, JSON.stringify({ error: outcome?.error, file: merged.trim(), log: log.trim().split("\n") }));
    thereStory = await storyOf(cdp, { ...there, projectId });
    check("the story is done, with its merge", thereStory?.status === "done" && Boolean(thereStory?.mergeCommit), JSON.stringify({ status: thereStory?.status, mergeCommit: thereStory?.mergeCommit }));
    // Its cleanup runs after the story is done.
    let gone = "";
    await until(async () => (gone = await remote(`test -e ${JSON.stringify(serverWorktree)} && echo here || echo gone`).catch(() => "?")).includes("gone"), 60_000, "the server's worktree to go").catch(() => undefined);
    const worktrees = (await execFileAsync("git", ["worktree", "list"], { cwd: project })).stdout.trim().split("\n");
    check("its worktree is gone from the server", gone.includes("gone"), JSON.stringify({ server: gone, worktree: serverWorktree }));
    check("no worktree of the merge is left on this computer", worktrees.length === 1, worktrees.join(" | "));
    await dismissPreviewSetup(cdp);
    await delay(1500);
    await cdp.shot(options.out, "story-on-02-in-review-after-reopen");
    // A new story: its run-mode menu lists the server, and picking it places the story there.
    await cdp.evaluate(`[...document.querySelectorAll("button")].find((button) => button.innerText.trim() === "New User Story")?.click()`);
    await until(() => cdp.evaluate(`Boolean(document.querySelector('[aria-label^="Preview runtime"]'))`), 15_000, "the new story's composer").catch(() => undefined);
    await cdp.evaluate(`document.querySelector('[aria-label^="Preview runtime"]')?.click()`);
    await delay(800);
    const menu = await cdp.evaluate(`document.body.innerText`);
    check("the run-mode menu lists the server and a way to add one", menu.includes(target.host) && menu.includes("Add a server (SSH)") && menu.includes("keeps going while this computer sleeps"));
    await cdp.shot(options.out, "story-on-03-selector");
    await cdp.evaluate(`[...document.querySelectorAll("button")].find((button) => button.innerText.includes(${JSON.stringify(target.host)}) && button.innerText.includes("SSH"))?.click()`);
    await delay(500);
    const trigger = await cdp.evaluate(`document.querySelector('[aria-label^="Preview runtime"]')?.getAttribute("aria-label")`);
    check("picking the server makes it the story's runtime", String(trigger).includes(`${target.host} (SSH)`), trigger);
    await cdp.shot(options.out, "story-on-04-server-picked");
    // The "Add a server" window, from the same menu: it checks a host over SSH.
    await cdp.evaluate(`document.querySelector('[aria-label^="Preview runtime"]')?.click()`);
    await delay(600);
    await cdp.evaluate(`[...document.querySelectorAll("button")].find((button) => button.innerText.includes("Add a server (SSH)"))?.click()`);
    await until(() => cdp.evaluate(`Boolean(document.querySelector("#story-server-host"))`), 10_000, "the Add a server window").catch(() => undefined);
    // Nothing to do yet: no empty footer; the host field and Check are of one height.
    const opened = await cdp.evaluate(`(() => {
      const input = document.querySelector("#story-server-host");
      const button = [...document.querySelectorAll("button")].find((item) => item.innerText.trim() === "Check");
      return { footer: Boolean(input?.closest('[role="dialog"]')?.querySelector('[data-slot="dialog-footer"]')), input: input?.getBoundingClientRect().height, button: button?.getBoundingClientRect().height };
    })()`);
    check("the Add a server window shows no empty footer, and its field and Check line up", !opened?.footer && opened?.input > 0 && opened.input === opened.button, JSON.stringify(opened));
    await cdp.evaluate(`document.querySelector("#story-server-host")?.focus()`);
    await cdp.send("Input.insertText", { text: target.host });
    await cdp.evaluate(`[...document.querySelectorAll("button")].find((button) => button.innerText.trim() === "Check")?.click()`);
    await until(() => cdp.evaluate(`document.body.innerText.includes("is installed")`), 60_000, "the server's check in the window").catch(() => undefined);
    check("the Add a server window checks a host over SSH", await cdp.evaluate(`document.body.innerText.includes("Node.js 24, git and systemd are there")`));
    await cdp.shot(options.out, "story-on-05-add-server");
  } catch (error) {
    console.error(app?.output().slice(-6000));
    console.error(error);
    process.exitCode = 1;
  } finally {
    probe?.close();
    await app?.quit().catch(() => undefined);
    model.stdin.end();
    model.kill();
    localModel.close();
    // The key given to the server pointed at this drive's model.
    await remote(`rm -rf ~/blame-drive ${data}/device-credentials`).catch(() => undefined);
    console.log(`checks: ${checks.filter((item) => item.ok).length}/${checks.length}`);
    if (process.exitCode) console.log(`scratch kept at ${scratch}`);
    else await rm(scratch, { force: true, recursive: true });
    process.exit(process.exitCode ?? 0);
  }
}

function launch({ scratch, model, socket, ssh, project, debugPort, relaunch, serverModelUrl }) {
  const electron = createRequire(import.meta.url)("electron");
  const environment = { ...process.env };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.ELECTRON_RENDERER_URL;
  delete environment.BLAME_RUNTIME_BIN_DIR;
  delete environment.BLAME_SERVER_SOCKET;
  delete environment.BLAME_SERVER_SSH;
  Object.assign(environment, {
    ...(socket ? { BLAME_SERVER_SOCKET: socket } : {}),
    ...(ssh
      ? {
          BLAME_SERVER_SSH: ssh.host,
          ...(ssh.config ? { BLAME_SERVER_SSH_CONFIG: ssh.config } : {}),
        }
      : {}),
    SERVER_DRIVE_MODEL_URL: `http://server-mock.localhost:${model.port}`,
    SERVER_DRIVE_SERVER_MODEL_URL: serverModelUrl ?? "",
    SERVER_DRIVE_PROJECT: project ?? join(scratch, "project"),
    SERVER_DRIVE_PORT: String(debugPort),
    SERVER_DRIVE_RELAUNCH: relaunch ? "1" : "",
    LIMA_HOME: join(scratch, "lima"),
  });
  const child = spawn(electron, [fileURLToPath(import.meta.url), join(scratch, "profile")], { env: environment, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  child.stderr.on("data", (data) => (output += data));
  const exited = new Promise((done) => child.once("exit", done));
  return {
    output: () => output,
    quit: async () => {
      if (child.exitCode !== null) return;
      const startedAt = Date.now();
      child.kill("SIGTERM");
      await Promise.race([exited, delay(20_000).then(() => child.kill("SIGKILL"))]);
      // A slow quit says what the app was doing.
      if (Date.now() - startedAt > 10_000) console.error(`slow quit:\n${output.slice(-3000)}`);
    },
  };
}

async function startStory(cdp, options, check) {
  const projects = ((await api(cdp, "/projects")) ?? []).map((item) => item.transformerData?.[0] ?? item);
  const project = projects.find((item) => item.name === "project");
  check("the project is known to the account", Boolean(project));
  await dismissPreviewSetup(cdp);
  const created = await api(cdp, "/projects/user-stories", "POST", { projectId: project.id, title: "Slow story", summary: "Take your time.", status: "ready", runMode: "direct" });
  await cdp.evaluate(`window.blame.engine.call("storyRefresh", {})`);
  let story;
  await until(async () => {
    story = await storyOf(cdp, { ...created, projectId: project.id });
    return story?.status === "in-progress" && story.agentStatus === "Running" && story.engineSessionId;
  }, 90_000, "the story to start");
  check("the story starts", true, story.engineSessionId);
  return { ...story, projectId: project.id };
}

async function storyOf(cdp, story) {
  const list = await api(cdp, `/projects/user-stories?projectId=${story.projectId}&view=summary`).catch(() => []);
  return (Array.isArray(list) ? list : []).map((item) => item.transformerData?.[0] ?? item).find((item) => item.id === story.id);
}

// The local API, as the window has it.
function api(cdp, path, method = "GET", body) {
  return cdp.evaluate(`(async () => {
    const session = await window.blame.localApi.session();
    const response = await fetch(session.url.replace(/\\/$/, "") + ${JSON.stringify(path)}, {
      method: ${JSON.stringify(method)},
      headers: { Accept: "application/json", Authorization: "Bearer " + session.token, "Content-Type": "application/json" },
      ${body ? `body: ${JSON.stringify(JSON.stringify(body))},` : ""}
    });
    if (!response.ok) throw new Error(${JSON.stringify(path)} + ": " + response.status + " " + await response.text());
    if (response.status === 204) return null;
    const json = await response.json();
    const unwrap = (value) => value && typeof value === "object" && "data" in value ? unwrap(value.data) : value;
    return unwrap(json);
  })()`);
}

async function dismissPreviewSetup(cdp) {
  if (!(await cdp.evaluate(`document.body.innerText.includes("Set up previews for")`))) return;
  await cdp.evaluate(`(() => {
    const dialog = [...document.querySelectorAll("[role=dialog]")].find((element) => element.innerText.includes("Set up previews for"));
    dialog?.querySelector("[role=checkbox], input[type=checkbox]")?.click();
    [...(dialog ?? document).querySelectorAll("button")].find((button) => button.innerText.trim() === "Not now")?.click();
  })()`);
  await delay(700);
}

function parseOptions(argv) {
  const options = { keep: false, local: false, ssh: undefined, sshConfig: undefined, out: resolve("server-shots") };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--out") options.out = resolve(argv[++index]);
    else if (argv[index] === "--keep") options.keep = true;
    else if (argv[index] === "--local") options.local = true;
    else if (argv[index] === "--ssh") options.ssh = argv[++index];
    else if (argv[index] === "--story-on") options.storyOn = argv[++index];
    else if (argv[index] === "--ssh-config") options.sshConfig = resolve(argv[++index]);
  }
  return options;
}

async function prepareProject(directory) {
  const git = (...args) => execFileAsync("git", ["-c", "user.name=Demo", "-c", "user.email=demo@example.com", ...args], { cwd: directory });
  await mkdir(join(directory, "src"), { recursive: true });
  await writeFile(join(directory, "package.json"), `${JSON.stringify({ name: "project", version: "1.0.0", type: "module" }, null, 2)}\n`);
  await writeFile(join(directory, "src/index.js"), "export const shop = \"Shop\"\n");
  await git("init", "-q", "-b", "main");
  await git("config", "user.name", "Demo");
  await git("config", "user.email", "demo@example.com");
  await git("add", "-A");
  await git("commit", "-q", "-m", "Initial commit");
}

function answers(socket) {
  return new Promise((done) => {
    const probe = connectSocket(socket);
    probe.once("connect", () => {
      probe.destroy();
      done(true);
    });
    probe.once("error", () => done(false));
  });
}

async function until(condition, timeoutMs, what) {
  const startedAt = Date.now();
  while (!(await condition())) {
    if (Date.now() - startedAt > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await delay(250);
  }
}

// The workspace window over the DevTools protocol, not the compact one.
const appPage = (entry) => entry.type === "page" && !entry.url.startsWith("devtools") && !entry.url.includes("window-role=compact");

async function connect(port) {
  let target;
  await until(async () => {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      target = targets.find(appPage);
      return Boolean(target);
    } catch {
      return false;
    }
  }, 30_000, "the debugging port");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done) => socket.addEventListener("open", done, { once: true }));
  let next = 0;
  const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });
  const send = (method, params = {}) =>
    new Promise((resolveSend, reject) => {
      const id = ++next;
      pending.set(id, { resolve: resolveSend, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "evaluation failed");
    return result.result.value;
  };
  await send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 950, deviceScaleFactor: 1, mobile: false });
  const shot = async (out, name) => {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(join(out, `${name}.png`), Buffer.from(data, "base64"));
    console.log(`shot ${name}`);
  };
  return { send, evaluate, shot };
}

// ------------------------------------------------------------- inside Electron

async function inElectron() {
  const profile = process.argv.at(-1);
  const { app, BrowserWindow } = await import("electron");
  for (const name of ["appData", "userData", "sessionData"]) app.setPath(name, profile);
  app.setAppLogsPath(join(profile, "logs"));
  app.getAppPath = () => application;
  app.setAsDefaultProtocolClient = () => false;
  app.commandLine.appendSwitch("remote-debugging-port", process.env.SERVER_DRIVE_PORT);
  process.env.BLAME_WSL_DISTRO = "BlameServerDrive";
  const fail = (error) => {
    console.error(error instanceof Error ? error.stack : String(error));
    app.exit(1);
  };
  process.once("uncaughtException", fail);
  process.once("unhandledRejection", fail);
  void app.whenReady().then(prepare).catch(fail);

  async function prepare() {
    const project = process.env.SERVER_DRIVE_PROJECT;
    const window = await windowShowing(BrowserWindow, "");
    if (!process.env.SERVER_DRIVE_RELAUNCH)
      await window.webContents.executeJavaScript(`(async () => {
        const session = await window.blame.localApi.session();
        const api = (path, method, body) => fetch(session.url.replace(/\\/$/, "") + path, {
          method,
          headers: { Accept: "application/json", Authorization: "Bearer " + session.token, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }).then(async (response) => {
          if (!response.ok) throw new Error(path + ": " + response.status + " " + await response.text());
          return response.json();
        });
        await api("/providers/credentials", "POST", { providerId: "anthropic", apiKey: "sk-ant-mock", baseUrl: ${JSON.stringify(process.env.SERVER_DRIVE_MODEL_URL)} });
        // The key a story on the server uses: this computer's, for the model there.
        if (${JSON.stringify(process.env.SERVER_DRIVE_SERVER_MODEL_URL ?? "")})
          await api("/providers/credentials", "POST", { providerId: "anthropic", label: "server", apiKey: "sk-ant-server-mock", baseUrl: ${JSON.stringify(process.env.SERVER_DRIVE_SERVER_MODEL_URL ?? "")} });
        const model = { providerId: "anthropic", modelId: "claude-sonnet-5-5", credentialLabel: null, reasoningEffort: null };
        await api("/account/ai-preferences", "PUT", { agentModel: model, alternativeModel: model });
        localStorage.setItem("blame.app.workspace-start.v1", "local");
        localStorage.setItem("blame.runtime-offer-done.v1", "true");
        localStorage.setItem("blame.runtime-preference.v1", JSON.stringify({ profile: "direct", source: "account-default" }));
      })()`);
    if (!(await windowShowing(BrowserWindow, "Agent Queue", 5_000).catch(() => undefined))) {
      await window.webContents.executeJavaScript(`window.blame.projectWindows.openProject(${JSON.stringify(project)})`);
      await windowShowing(BrowserWindow, "Agent Queue");
    }
    console.log("SERVER_DRIVE_READY");
  }

  await import(pathToFileURL(join(application, "out/main/index.js")).href);
}

async function windowShowing(BrowserWindow, text, timeoutMs = 90_000) {
  const check = `document.readyState === "complete" && Boolean(document.body?.innerText.includes(${JSON.stringify(text)}))`;
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed() || window.webContents.isLoading()) continue;
      if (await window.webContents.executeJavaScript(check).catch(() => false)) return window;
    }
    await delay(50);
  }
  throw new Error(`No window showed "${text}"`);
}

if (process.versions.electron) await inElectron();
else await drive();
