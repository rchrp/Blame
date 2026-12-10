// Drives the built desktop app in an isolated profile: the Personalize menu
// and Settings → General both show "Keep computer awake", off by default and
// in step with each other; macOS gets a sleep assertion from the app only
// while agents run with the setting on, and loses it when they stop.
//
//   pnpm --filter @blame/desktop exec electron-vite build
//   pnpm --filter @blame/api build
//   node scripts/keep-awake-drive.mjs --out /tmp/keep-awake-shots [--keep]
//
// macOS only (reads `pmset -g assertions`). The script fails if a system
// dialog appears on screen, and the app is killed on every exit path.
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

const modelId = "deepseek-v4-pro";

// -------------------------------------------------------------------- driver

async function drive() {
  const options = parseOptions(process.argv.slice(2));
  const scratch = await mkdtemp(join(tmpdir(), "blame-keep-awake-drive-"));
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
    await scenario(cdp, { ...options, pid: child.pid });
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
  const options = { keep: false, out: resolve("keep-awake-shots") };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--out") options.out = resolve(argv[++index]);
    else if (argv[index] === "--keep") options.keep = true;
  }
  return options;
}

async function prepareProject(directory) {
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "package.json"), JSON.stringify({ name: "keep-awake-demo", version: "1.0.0", type: "module" }, null, 2) + "\n");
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
  const press = async (key, code, keyCode, modifiers = 0) => {
    for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: keyCode, modifiers });
  };
  const clickAt = async (point) => {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
  };
  const clickSelector = async (selector) => {
    const point = await evaluate(`(() => {
      const element = [...document.querySelectorAll(${JSON.stringify(selector)})].filter((node) => node.getClientRects().length).at(-1);
      if (!element) return null;
      element.scrollIntoView({ block: "center" });
      const box = element.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    if (!point) throw new Error(`Nothing matches ${selector}`);
    await clickAt(point);
  };
  const text = async (value) => (await evaluate(`document.body.innerText.replace(/\\s+/g, " ")`)).includes(value);
  const switchState = (label) => evaluate(`[...document.querySelectorAll('[aria-label=${JSON.stringify(label)}]')].filter((node) => node.getClientRects().length).map((node) => node.getAttribute("aria-checked") ?? node.getAttribute("data-state"))`);
  // The sleep assertions macOS holds for the app's main process
  // (prevent-app-suspension shows as NoIdleSleepAssertion).
  const assertions = async () => {
    const { stdout } = await execFileAsync("pmset", ["-g", "assertions"]);
    return stdout.split("\n").filter((line) => line.includes(`pid ${options.pid}(`)).filter((line) => /NoIdleSleepAssertion|PreventUserIdleSystemSleep|PreventSystemSleep/.test(line));
  };
  const activity = (input) => evaluate(`window.blame.appStatus.setActivity(${JSON.stringify(input)}).then(() => true)`);
  const switchLabel = "Keep the computer awake while agents work";

  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await delay(1200);

  // Off by default, in the composer's menu.
  await press("2", "Digit2", 50, 4 /* meta */);
  await until(() => evaluate(`Boolean(document.querySelector("[aria-label='Personalize the agent']"))`), 20_000, "the composer menu");
  await delay(1500);
  if (await text("Set up previews for")) {
    await evaluate(`[...document.querySelectorAll("button")].find((b) => b.innerText.trim() === "Not now")?.click()`);
    await delay(800);
  }
  await clickSelector("[aria-label='Personalize the agent']");
  await until(() => text("Keep computer awake"), 10_000, "the switch in the menu");
  await delay(500);
  let state = await switchState(switchLabel);
  assert(JSON.stringify(state) === '["unchecked"]' || JSON.stringify(state) === '["false"]', `off by default in the menu: ${JSON.stringify(state)}`);
  await shot("01-menu-off");

  // Off, agents running: no assertion.
  assert(await activity({ running: 1, keepAwake: false }), "activity sent");
  await delay(300);
  assert((await assertions()).length === 0, `no assertion while off: ${await assertions()}`);

  // On in the menu: still nothing while no agent runs (the app reports 0).
  await clickSelector(`[aria-label='${switchLabel}']`);
  await delay(500);
  state = await switchState(switchLabel);
  assert(state.includes("checked") || state.includes("true"), `on after the click: ${JSON.stringify(state)}`);
  assert((await evaluate(`localStorage.getItem("blame.keep-awake.v1")`)) === "true", "stored on this device");
  await shot("02-menu-on");
  assert(await activity({ running: 0, keepAwake: true }), "activity sent");
  await delay(300);
  assert((await assertions()).length === 0, `no assertion without agents: ${await assertions()}`);

  // On, an agent running: the app holds one; it goes when the agents stop.
  assert(await activity({ running: 2, keepAwake: true }), "activity sent");
  await delay(300);
  const held = await assertions();
  assert(held.some((line) => /NoIdleSleepAssertion|PreventUserIdleSystemSleep/.test(line)), `an idle-sleep assertion while agents run: ${held}`);
  console.log("held:", held.map((line) => line.trim()).join(" | "));
  assert(await activity({ running: 2, keepAwake: true }), "activity sent again");
  await delay(300);
  assert((await assertions()).length === held.length, "a second report does not add another");
  assert(await activity({ running: 0, keepAwake: true }), "activity sent");
  await delay(300);
  assert((await assertions()).length === 0, `released when agents stop: ${await assertions()}`);
  assert(await activity({ running: 1, keepAwake: true }), "activity sent");
  await delay(300);
  assert((await assertions()).length > 0, "held again");
  assert(await activity({ running: 1, keepAwake: false }), "activity sent");
  await delay(300);
  assert((await assertions()).length === 0, `released when the setting goes off: ${await assertions()}`);
  await press("Escape", "Escape", 27);

  // The same setting in Settings → General, in step with the menu.
  await evaluate(`history.pushState({}, "", "/settings"); dispatchEvent(new PopStateEvent("popstate"))`);
  await until(() => text("Keep computer awake"), 20_000, "the row in Settings");
  await evaluate(`document.querySelector("[data-setting-id='keep-awake']").scrollIntoView({ block: "center" })`);
  await delay(600);
  state = await switchState(switchLabel);
  assert(state.includes("checked") || state.includes("true"), `on in Settings too: ${JSON.stringify(state)}`);
  await shot("03-settings-on");
  await clickSelector(`[data-setting-id='keep-awake'] [aria-label='${switchLabel}']`);
  await delay(400);
  assert((await evaluate(`localStorage.getItem("blame.keep-awake.v1")`)) === "false", "turned off from Settings");
  await shot("04-settings-off");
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
  process.env.BLAME_WSL_DISTRO = "BlameKeepAwakeDrive";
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
