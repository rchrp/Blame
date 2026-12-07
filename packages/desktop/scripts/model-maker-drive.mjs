// Drives the built desktop app with a model maker's own API, in an isolated
// profile: Settings → Models → Connect lists DeepSeek, Mistral, xAI, Kimi,
// GLM, MiniMax and Groq under "More providers", each with its logo, and
// DeepSeek connects with a key alone. A message then reaches the real
// DeepSeek API with a key that is not one: the app says DeepSeek refused it
// and to reconnect it, which only a request that reached
// api.deepseek.com/chat/completions can make it say.
//
//   cargo build -p blame-engine -p blame-harness
//   pnpm --filter @blame/desktop exec electron-vite build
//   pnpm --filter @blame/api build
//   BLAME_ENGINE_BIN=… BLAME_HARNESS_BIN=… node scripts/model-maker-drive.mjs --out /tmp/model-maker-shots [--keep]
//
// Needs the network (models.dev and api.deepseek.com). The script fails if a
// system dialog appears on screen, and the app is killed on every exit path.
import { execFile, spawn } from "node:child_process";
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

const makers = ["DeepSeek", "Groq", "MiniMax", "Mistral", "Moonshot AI (Kimi)", "xAI (Grok)", "Z.ai (GLM)"];
const modelId = "deepseek-v4-pro";
const wrongKey = "sk-blame-drive-wrong-key";

// -------------------------------------------------------------------- driver

async function drive() {
  const options = parseOptions(process.argv.slice(2));
  const scratch = await mkdtemp(join(tmpdir(), "blame-model-maker-drive-"));
  await mkdir(options.out, { recursive: true });
  const project = join(scratch, "project");
  await prepareProject(project);
  const profile = join(scratch, "profile");
  await mkdir(profile, { recursive: true });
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
    await scenario(cdp, options);
    if (options.keep) {
      console.log(`DRIVE_KEEP port=${debugPort}`);
      await new Promise((done) => process.once("SIGTERM", done));
    }
  } catch (error) {
    console.error(output.slice(-4000));
    console.error(error);
    process.exitCode = 1;
  } finally {
    child.kill("SIGTERM");
    await delay(1500);
    child.kill("SIGKILL");
    await rm(scratch, { force: true, recursive: true });
    process.exit(process.exitCode ?? 0);
  }
}

function parseOptions(argv) {
  const options = { keep: false, out: resolve("model-maker-shots") };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--out") options.out = resolve(argv[++index]);
    else if (argv[index] === "--keep") options.keep = true;
  }
  return options;
}

async function prepareProject(directory) {
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "package.json"), JSON.stringify({ name: "model-maker-demo", version: "1.0.0", type: "module" }, null, 2) + "\n");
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

async function scenario(cdp, options) {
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
  // The page without its notifications: what the conversation itself shows.
  const conversationText = () =>
    evaluate(`(() => {
      const page = document.body.cloneNode(true);
      for (const toast of page.querySelectorAll("[data-sonner-toaster], [data-sonner-toast]")) toast.remove();
      return page.innerText.replace(/\\s+/g, " ");
    })()`);

  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await delay(1200);
  if (await text("Set up previews for")) {
    await clickText("Not now");
    await delay(800);
  }

  // Settings → Models → Connect: the model makers under "More providers".
  await evaluate(`history.pushState({}, "", "/settings"); dispatchEvent(new PopStateEvent("popstate"))`);
  await until(() => text("Settings"), 20_000, "Settings");
  await delay(800);
  await clickText("Models", "button, a");
  await until(() => text("Connect"), 20_000, "the Models section");
  await delay(600);
  await clickText("Connect");
  await until(async () => (await dialogText()).includes("Choose a provider"), 20_000, "the provider list");
  await delay(500);
  const listed = await evaluate(`(() => {
    const groups = [...document.querySelectorAll("[cmdk-group]")].map((group) => ({
      heading: group.querySelector("[cmdk-group-heading]")?.innerText.trim(),
      items: [...group.querySelectorAll("[cmdk-item]")].map((item) => ({
        name: item.innerText.trim().split("\\n")[0],
        logo: item.querySelector("use")?.getAttribute("href")?.split("#")[1] ?? null,
      })),
    }));
    return groups;
  })()`);
  const more = listed.find((group) => group.heading === "More providers");
  assert(more, `a "More providers" group: ${JSON.stringify(listed)}`);
  assert(JSON.stringify(more.items.map((item) => item.name)) === JSON.stringify(makers), `the model makers, by name: ${JSON.stringify(more.items)}`);
  const withoutLogo = more.items.filter((item) => !item.logo).map((item) => item.name);
  assert(!withoutLogo.length, `each has its logo: ${withoutLogo.join(", ")}`);
  console.log("more providers:", more.items.map((item) => `${item.name} (${item.logo})`).join(", "));
  const scroller = await evaluate(`(() => { const list = document.querySelector("[cmdk-list]"); list.scrollTop = list.scrollHeight; return true })()`);
  assert(scroller, "the list scrolls");
  await delay(400);
  await shot("01-more-providers");

  // DeepSeek takes a key alone: no address to type.
  await clickText("DeepSeek", "[cmdk-item]");
  await until(async () => (await dialogText()).includes("DeepSeek API key"), 20_000, "the DeepSeek form");
  const form = await evaluate(`({
    baseUrl: Boolean(document.querySelector("#provider-base-url")),
    dialog: [...document.querySelectorAll("[role=dialog]")].map((node) => node.innerText).join(" ").replace(/\\s+/g, " "),
  })`);
  assert(!form.baseUrl, "no base URL to type");
  assert(!form.dialog.includes("On this computer"), "no local server search for a model maker");
  const keyField = await evaluate(`(() => { const input = [...document.querySelectorAll("[role=dialog] input")].find((node) => /api key/i.test(node.placeholder) || node.type === "password"); if (!input) return null; const box = input.getBoundingClientRect(); return { x: box.x + 20, y: box.y + box.height / 2 }; })()`);
  assert(keyField, "a key field");
  await clickAt(keyField);
  await send("Input.insertText", { text: wrongKey });
  await delay(300);
  await shot("02-deepseek-form");
  await clickText("Continue");
  await until(async () => !(await dialogText()).includes("DeepSeek API key"), 20_000, "the key to be saved");
  await delay(1000);
  await shot("03-connected");

  // A message: the real API refuses the key, and the app says to reconnect.
  await press("2", "Digit2", 50, 4 /* meta */);
  await until(() => evaluate(`Boolean(document.querySelector("[contenteditable='true']"))`), 20_000, "the chat composer");
  await delay(1500);
  if (await text("Set up previews for")) {
    await clickText("Not now");
    await until(async () => !(await text("Set up previews for")), 10_000, "the previews offer to close");
    await delay(500);
  }
  const point = await evaluate(`(() => { const box = document.querySelector("[contenteditable='true']").getBoundingClientRect(); return { x: box.x + 20, y: box.y + box.height / 2 }; })()`);
  await clickAt(point);
  await send("Input.insertText", { text: "Say hi." });
  await delay(200);
  await press("Enter", "Enter", 13, 0, "\r");
  await until(async () => (await conversationText()).includes("Reconnect DeepSeek"), 90_000, "DeepSeek's refusal in the conversation").catch(async (error) => {
    await shot("failure");
    console.error((await conversationText()).slice(0, 3000));
    throw error;
  });
  const full = await conversationText();
  assert(full.includes("Agent error") && full.includes("DeepSeek refused the credential"), "the turn fails naming DeepSeek");
  console.log("refusal:", /DeepSeek refused[^.]*\./.exec(full)?.[0]);
  await delay(800);
  await shot("04-deepseek-refusal");
  await assertNoSystemDialog();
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
  process.env.BLAME_WSL_DISTRO = "BlameModelMakerDrive";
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
    // The model the person will connect, chosen up front: no credential
    // yet. The account API takes a model maker's id.
    await window.webContents.executeJavaScript(`(async () => {
      const session = await window.blame.localApi.session();
      const model = { providerId: "deepseek", modelId: ${JSON.stringify(modelId)}, credentialLabel: null, reasoningEffort: null };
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
