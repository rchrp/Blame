// Drives the built desktop app with a model server on this computer, in an
// isolated profile: a fake llama.cpp answers on 127.0.0.1:8080 as the real
// one does (/v1/models, /props with the context it was started with, the
// chat completions stream with its usage). The person connects it from
// Settings → Models: the OpenAI-compatible dialog lists it under "On this
// computer", one click fills the form and warns that 16K of context is too
// little. A quick chat then answers through it, and the reply shows the
// speed it was written at, reading the prompt left out.
//
//   cargo build -p blame-engine -p blame-harness
//   pnpm --filter @blame/desktop exec electron-vite build
//   pnpm --filter @blame/api build
//   BLAME_ENGINE_BIN=… BLAME_HARNESS_BIN=… node scripts/local-model-drive.mjs --out /tmp/local-model-shots [--keep]
//
// Port 8080 must be free. The script fails if a system dialog appears on
// screen, and the app is killed on every exit path.
import { execFile, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const here = fileURLToPath(new URL(".", import.meta.url));
const application = resolve(here, "..");

const modelId = "qwen3-27b";
const loadedContext = 16_384;
// The agent's reply: read for 1.5 s, then written in 12 pieces 100 ms apart.
const readingMs = 1_500;
const pieces = 12;
const pieceMs = 100;
const replyTokens = 66;

// ---------------------------------------------------------------- the model

/** llama-server as an agent client sees it. */
async function startLlamaServer() {
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    requests.push(`${request.method} ${url.pathname}`);
    const json = (body) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (url.pathname === "/v1/models")
      return json({ object: "list", data: [{ id: modelId, object: "model", owned_by: "llamacpp", meta: { n_ctx_train: 262_144 } }] });
    if (url.pathname === "/props")
      return json({ default_generation_settings: { n_ctx: loadedContext }, total_slots: 1, model_path: `/models/${modelId}.gguf`, build_info: "b7000" });
    if (url.pathname !== "/v1/chat/completions") {
      response.writeHead(404, { "content-type": "application/json" });
      return response.end(JSON.stringify({ error: { code: 404, message: "File Not Found", type: "not_found_error" } }));
    }
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    // Titles and other small tasks: no tools, a few words at once.
    const agent = (body.tools ?? []).length > 0;
    const chunk = (delta, extra = {}) =>
      `data: ${JSON.stringify({ id: "chatcmpl-mock", object: "chat.completion.chunk", created: 0, model: modelId, choices: [{ index: 0, delta, finish_reason: null }], ...extra })}\n\n`;
    response.writeHead(200, { "content-type": "text/event-stream" });
    if (!agent) {
      response.write(chunk({ role: "assistant", content: "Local model check" }));
    } else {
      await delay(readingMs);
      const words = "Everything runs on this computer. The model answered through llama.cpp, and Blame read its context from the server. ".split(" ");
      const per = Math.ceil(words.length / pieces);
      for (let index = 0; index < pieces; index += 1) {
        response.write(chunk({ ...(index ? {} : { role: "assistant" }), content: words.slice(index * per, (index + 1) * per).join(" ") + " " }));
        await delay(pieceMs);
      }
    }
    response.write(`data: ${JSON.stringify({ id: "chatcmpl-mock", object: "chat.completion.chunk", created: 0, model: modelId, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
    if (body.stream_options?.include_usage)
      response.write(`data: ${JSON.stringify({ id: "chatcmpl-mock", object: "chat.completion.chunk", created: 0, model: modelId, choices: [], usage: { prompt_tokens: 900, completion_tokens: agent ? replyTokens : 4, total_tokens: 900 + (agent ? replyTokens : 4) } })}\n\n`);
    response.end("data: [DONE]\n\n");
  });
  await new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(8080, "127.0.0.1", done);
  });
  return { requests, close: () => (server.closeAllConnections(), server.close()) };
}

// -------------------------------------------------------------------- driver

async function drive() {
  const options = parseOptions(process.argv.slice(2));
  const scratch = await mkdtemp(join(tmpdir(), "blame-local-model-drive-"));
  await mkdir(options.out, { recursive: true });
  const project = join(scratch, "project");
  await prepareProject(project);
  const profile = join(scratch, "profile");
  await mkdir(profile, { recursive: true });
  const model = await startLlamaServer();
  const debugPort = 9300 + Math.floor(Math.random() * 400);
  const electron = createRequire(import.meta.url)("electron");
  const environment = { ...process.env };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.ELECTRON_RENDERER_URL;
  delete environment.BLAME_RUNTIME_BIN_DIR;
  Object.assign(environment, {
    DRIVE_PROJECT: project,
    DRIVE_PORT: String(debugPort),
    BLAME_ENGINE_LOG: "warn",
    BLAME_MCP_SETTINGS_PATH: join(profile, "mcp-settings.json"),
  });
  const child = spawn(electron, [fileURLToPath(import.meta.url), profile], { env: environment, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  child.stderr.on("data", (data) => (output += data));
  const stop = () => child.kill("SIGTERM");
  process.once("exit", stop);
  try {
    await until(() => output.includes("DRIVE_READY"), 120_000, "the app to open the project");
    const cdp = await connect(debugPort);
    await scenario(cdp, options, model);
    if (options.keep) {
      console.log(`DRIVE_KEEP port=${debugPort}`);
      await new Promise((done) => process.once("SIGTERM", done));
    }
  } catch (error) {
    console.error(output.slice(-4000));
    console.error("model requests:", model.requests.join(", "));
    console.error(error);
    process.exitCode = 1;
  } finally {
    child.kill("SIGTERM");
    await delay(1500);
    child.kill("SIGKILL");
    model.close();
    await rm(scratch, { force: true, recursive: true });
    process.exit(process.exitCode ?? 0);
  }
}

function parseOptions(argv) {
  const options = { keep: false, out: resolve("local-model-shots") };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--out") options.out = resolve(argv[++index]);
    else if (argv[index] === "--keep") options.keep = true;
  }
  return options;
}

async function prepareProject(directory) {
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "package.json"), JSON.stringify({ name: "local-model-demo", version: "1.0.0", type: "module" }, null, 2) + "\n");
  const git = (...args) => execFileAsync("git", args, { cwd: directory });
  await git("init", "-q", "-b", "main");
  await git("add", "-A");
  await git("-c", "user.name=Demo", "-c", "user.email=demo@example.com", "commit", "-q", "-m", "Initial commit");
}

/** Fails when a macOS system dialog is on screen (CDP cannot see those). */
async function assertNoSystemDialog() {
  if (process.platform !== "darwin") return;
  const script = 'ObjC.import("CoreGraphics"); ObjC.unwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1, 0))).map(w => ObjC.unwrap(w.kCGWindowOwnerName)).join("|")';
  const { stdout } = await execFileAsync("osascript", ["-l", "JavaScript", "-e", script]).catch(() => ({ stdout: "" }));
  const bad = stdout.split("|").filter((owner) => /SecurityAgent|UserNotificationCenter|coreauthd/i.test(owner));
  if (bad.length) throw new Error(`A system dialog is on screen: ${bad.join(", ")}`);
}

async function until(condition, timeoutMs, what) {
  const startedAt = Date.now();
  while (!(await condition())) {
    if (Date.now() - startedAt > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await delay(100);
  }
}

// One tab over the DevTools protocol: the workspace window.
async function connect(port) {
  let target;
  await until(async () => {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      target = targets.find((entry) => entry.type === "page" && !entry.url.startsWith("devtools") && !entry.url.includes("window-role=compact"));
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
    new Promise((resolve, reject) => {
      const id = ++next;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "evaluation failed");
    return result.result.value;
  };
  return { send, evaluate };
}

async function scenario(cdp, options, model) {
  const { send, evaluate } = cdp;
  const shot = async (name) => {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(join(options.out, `${name}.png`), Buffer.from(data, "base64"));
    console.log(`shot ${name}`);
  };
  const press = async (key, code, keyCode, modifiers = 0, text) => {
    for (const type of ["keyDown", "keyUp"])
      await send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: keyCode, modifiers, ...(type === "keyDown" && text ? { text } : {}) });
  };
  const clickAt = async (point) => {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
  };
  /** Clicks the last visible element of `selector` whose text starts with `label`. */
  const clickText = async (label, selector = "button") => {
    const point = await evaluate(`(() => {
      const element = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .filter((node) => node.getClientRects().length && node.innerText.trim().startsWith(${JSON.stringify(label)}))
        .at(-1);
      if (!element) return null;
      element.scrollIntoView({ block: "center" });
      const box = element.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    if (!point) throw new Error(`Nothing "${label}" in ${selector}`);
    await clickAt(point);
  };
  const pageText = () => evaluate(`document.body.innerText.replace(/\\s+/g, " ")`);
  const dialogText = () => evaluate(`[...document.querySelectorAll("[role=dialog]")].map((node) => node.innerText).join(" ").replace(/\\s+/g, " ")`);
  const text = async (value) => (await pageText()).includes(value);

  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
  await delay(1200);
  if (await text("Set up previews for")) {
    await clickText("Not now");
    await delay(800);
  }

  // Settings → Models → Connect → OpenAI-compatible.
  await evaluate(`history.pushState({}, "", "/settings"); dispatchEvent(new PopStateEvent("popstate"))`);
  await until(() => text("Settings"), 20_000, "Settings");
  await delay(800);
  await clickText("Models", "button, a");
  await until(() => text("Connect"), 20_000, "the Models section");
  await delay(600);
  await clickText("Connect");
  await until(async () => (await dialogText()).includes("Choose a provider"), 20_000, "the provider list");
  await delay(500);
  const items = await evaluate(`[...document.querySelectorAll("[cmdk-item]")].map((node) => node.innerText.trim())`);
  const compatible = items.find((item) => /compatible/i.test(item));
  assert(compatible, `the provider list offers an OpenAI-compatible server: ${items.join(" | ")}`);
  await clickText(compatible, "[cmdk-item]");

  // The server on this computer, found without typing anything.
  await until(async () => (await dialogText()).includes("On this computer"), 20_000, "the local server list");
  const found = await dialogText();
  assert(found.includes("llama.cpp localhost:8080"), `the dialog names the server: ${found}`);
  assert(found.includes(`${modelId} · 16K context`), "it gives the model and the context it runs with");
  await delay(400);
  await shot("01-server-found");

  await clickText("Use");
  await delay(500);
  const filled = await evaluate(`({
    label: document.querySelector("#provider-label")?.value,
    baseUrl: document.querySelector("#provider-base-url")?.value,
    dialog: [...document.querySelectorAll("[role=dialog]")].map((node) => node.innerText).join(" ").replace(/\\s+/g, " "),
  })`);
  assert(filled.label === "llama.cpp", `the name is filled: ${filled.label}`);
  assert(filled.baseUrl === "http://127.0.0.1:8080/v1", `the address is filled: ${filled.baseUrl}`);
  assert(filled.dialog.includes("API key (optional)"), "the key is optional");
  assert(filled.dialog.includes("runs with 16K tokens of context") && filled.dialog.includes("-c 65536"), "the small context is warned about");
  await shot("02-form-filled");
  await clickText("Continue");
  await until(async () => !(await dialogText()).includes("On this computer"), 20_000, "the connection to be saved");
  await delay(1000);
  await shot("03-connected");

  // A quick chat through the local model.
  await press("2", "Digit2", 50, 4 /* meta */);
  await until(() => evaluate(`Boolean(document.querySelector("[contenteditable='true']"))`), 20_000, "the chat composer");
  await delay(1500);
  // With a model connected, the app offers to set up previews: not now.
  if (await text("Set up previews for")) {
    await clickText("Not now");
    await until(async () => !(await text("Set up previews for")), 10_000, "the previews offer to close");
    await delay(500);
  }
  const point = await evaluate(`(() => { const box = document.querySelector("[contenteditable='true']").getBoundingClientRect(); return { x: box.x + 20, y: box.y + box.height / 2 }; })()`);
  await clickAt(point);
  await send("Input.insertText", { text: "Does the local model work?" });
  await delay(200);
  await press("Enter", "Enter", 13, 0, "\r");
  await until(() => text("Blame read its context from the server"), 90_000, "the reply").catch(async (error) => {
    await shot("failure");
    console.error((await pageText()).slice(0, 3000));
    throw error;
  });
  await until(() => text("tok/s"), 20_000, "the reply's speed");
  await delay(1200);
  const speedText = await evaluate(`[...document.querySelectorAll("[data-agent-response] span")].map((node) => node.innerText).find((value) => value.endsWith("tok/s"))`);
  const rate = Number.parseFloat(speedText);
  // 66 tokens in about 1.2 s of writing: about 55 tok/s. Counted from the
  // request (reading included), it would be about 25.
  assert(rate > 40 && rate < 70, `the speed leaves the prompt reading out: ${speedText}`);
  console.log(`speed shown: ${speedText}`);
  await shot("04-reply-speed");

  // The tooltip says what it is.
  const box = await evaluate(`(() => { const node = [...document.querySelectorAll("[data-agent-response] span")].find((span) => span.innerText.endsWith("tok/s")); const box = node.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
  // Radix opens a tooltip on a pointer that enters its trigger.
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x - 80, y: box.y });
  await delay(100);
  for (const dx of [-4, -2, 0, 2]) {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x + dx, y: box.y });
    await delay(50);
  }
  await until(() => text("tokens written in"), 8_000, "the speed tooltip");
  await delay(300);
  await shot("05-speed-tooltip");

  const full = await pageText();
  // The gauge's room is the server's loaded context, less a tenth kept for
  // the reply: 16K → 15k (it would be the trained 256K without it).
  const context = /(\d[\d.,]*k?) ?\/ ?(\d[\d.,]*k)/i.exec(full);
  assert(context?.[2].toLowerCase() === "15k", `the context gauge uses the loaded context: ${context?.[0]}`);
  console.log("context shown:", context[0]);
  await assertNoSystemDialog();

  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await delay(800);
  await shot("06-reply-speed-dark");
  console.log("model requests:", model.requests.join(", "));
}

function assert(condition, message) {
  if (!condition) throw new Error(`Check failed: ${message}`);
}

// ------------------------------------------------------------------ electron

async function inElectron() {
  const profile = process.argv.at(-1);
  const { app, BrowserWindow, dialog } = await import("electron");
  for (const name of ["appData", "userData", "sessionData"]) app.setPath(name, profile);
  app.setAppLogsPath(join(profile, "logs"));
  app.getAppPath = () => application;
  app.setAsDefaultProtocolClient = () => false;
  app.commandLine.appendSwitch("remote-debugging-port", process.env.DRIVE_PORT);
  process.env.LIMA_HOME = join(profile, "lima");
  process.env.BLAME_WSL_DISTRO = "BlameLocalModelDrive";
  const fail = (error) => {
    console.error(error instanceof Error ? error.stack : String(error));
    app.exit(1);
  };
  process.once("uncaughtException", fail);
  process.once("unhandledRejection", fail);
  void app.whenReady().then(prepare).catch(fail);

  async function prepare() {
    const project = process.env.DRIVE_PROJECT;
    const window = await windowShowing(BrowserWindow, "");
    // The model the person will connect, chosen up front: no credential yet.
    await window.webContents.executeJavaScript(`(async () => {
      const session = await window.blame.localApi.session();
      const model = { providerId: "openai-compatible", modelId: ${JSON.stringify(modelId)}, credentialLabel: "llama.cpp", reasoningEffort: null };
      const response = await fetch(session.url.replace(/\\/$/, "") + "/account/ai-preferences", {
        method: "PUT",
        headers: { Accept: "application/json", Authorization: "Bearer " + session.token, "Content-Type": "application/json" },
        body: JSON.stringify({ agentModel: model, alternativeModel: model }),
      });
      if (!response.ok) throw new Error("ai-preferences: " + response.status + " " + await response.text());
      localStorage.setItem("blame.app.workspace-start.v1", "local");
      localStorage.setItem("blame.runtime-offer-done.v1", "true");
      localStorage.setItem("blame.agent-import-done.v1", "true");
    })()`);
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] });
    window.webContents.reload();
    const welcome = await windowShowing(BrowserWindow, "Open Project");
    await welcome.webContents.executeJavaScript(`[...document.querySelectorAll("button")]
      .find((button) => button.innerText.startsWith("Open Project")).click()`);
    await windowShowing(BrowserWindow, "Agent Queue");
    console.log("DRIVE_READY");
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
  const shown = await Promise.all(
    BrowserWindow.getAllWindows().map((window) => window.webContents.executeJavaScript("document.body?.innerText.slice(0, 600)").catch(() => "")),
  );
  throw new Error(`No window showed "${text}": ${JSON.stringify(shown)}`);
}

if (process.versions.electron) await inElectron();
else await drive();
