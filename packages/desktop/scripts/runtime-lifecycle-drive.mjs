// Drives the Blame Runtime's life cycle in the built app (out/), in its own
// profile, against a scripted `blame-lima-runtime` (a state file says what
// it reports; installs print progress and take a few seconds), the way a
// person meets it on a first run:
//
//   pnpm --filter @blame/api build
//   pnpm --filter @blame/desktop exec electron-vite build
//   node scripts/runtime-lifecycle-drive.mjs [--shots <folder>] [--only <scenario>]
//
// Scenarios: fresh install, Don't install, failure then retry, quit during
// the install then relaunch, runtime already ready, runtime that needs a
// repair. HOME is never changed; LIMA_HOME points into the profile and the
// real runtime is never called (BLAME_RUNTIME_BIN_DIR is the fake's).
// macOS only: the fake is a shell script named like the Lima runtime.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const resultPrefix = "RUNTIME_LIFECYCLE_DRIVE ";
const downloadBytes = 952631296;

// What the fake runtime reports comes from `$BLAME_FAKE_RUNTIME/state`
// (missing, ready, broken); `mode` says how an install ends (ok, fail).
const fakeRuntime = String.raw`#!/bin/sh
dir="$BLAME_FAKE_RUNTIME"
state="$(cat "$dir/state" 2>/dev/null || echo missing)"
printf '%s %s\n' "$(date +%s)" "$*" >>"$dir/calls"
case "$1" in
  --version) echo "blame-lima-runtime 18" ;;
  status)
    case "$state" in
      ready) echo '{"status":"ready","checks":[{"name":"vm","status":"available"}]}' ;;
      broken) echo '{"status":"repairable","action":"Repair BlameRuntime from Blame runtime setup.","checks":[{"name":"vm","status":"available"},{"name":"docker","status":"missing","action":"Repair BlameRuntime from Blame runtime setup."}]}' ;;
      *) echo '{"status":"missing","action":"Create or repair the BlameRuntime Lima VM from Blame runtime setup.","checks":[{"name":"lima","status":"available"},{"name":"vm","status":"missing","action":"Create or repair the BlameRuntime Lima VM from Blame runtime setup."}]}' ;;
    esac
    ;;
  agent) if [ "$state" = ready ]; then echo ready; else echo missing; exit 1; fi ;;
  ensure | repair | reset)
    echo "$$" >"$dir/operation.pid"
    steps="$(cat "$dir/steps" 2>/dev/null || echo 12)"
    i=0
    while [ "$i" -lt "$steps" ]; do
      i=$((i + 1))
      echo "BLAME_RUNTIME_PROGRESS {\"phase\":\"downloading\",\"completedBytes\":$((i * ${downloadBytes} / steps)),\"totalBytes\":${downloadBytes},\"percent\":$((i * 100 / steps))}"
      sleep 0.5
    done
    if [ "$(cat "$dir/mode" 2>/dev/null)" = fail ]; then
      echo "curl: (6) Could not resolve host: download.blame.so" >&2
      exit 1
    fi
    echo ready >"$dir/state"
    echo "$(date +%s) done $1" >>"$dir/calls"
    echo '{"status":"ready","checks":[]}'
    ;;
  stop) ;;
  *) exit 1 ;;
esac
`;

if (process.versions.electron) await runInElectron();
else await runDrive();

async function runDrive() {
  const shots = resolve(argument("--shots") ?? "runtime-lifecycle-shots");
  const only = argument("--only");
  await mkdir(shots, { recursive: true });
  const scenarios = [
    "fresh",
    "decline",
    "failure",
    "quit",
    "ready",
    "repair",
  ].filter((name) => !only || name === only);
  const results = {};
  for (const scenario of scenarios) {
    const scratch = await mkdtemp(join(tmpdir(), `blame-rt-${scenario}-`));
    try {
      const fake = await fakeRuntimeFolder(scratch);
      const setup = {
        decline: { state: "missing", steps: 40 },
        failure: { mode: "fail", state: "missing", steps: 6 },
        fresh: { state: "missing", steps: 24 },
        quit: { state: "missing", steps: 60 },
        ready: { state: "ready" },
        repair: { state: "broken", steps: 6 },
      }[scenario];
      for (const [name, value] of Object.entries(setup))
        await writeFile(join(fake.state, name), `${value}\n`);
      const profile = join(scratch, "profile");
      const launches = scenario === "quit" ? ["quit-1", "quit-2"] : [scenario];
      const report = {};
      for (const launch of launches) {
        report[launch] = await launchApp(launch, profile, shots, fake);
        const dialogs = await systemDialogs();
        if (dialogs.length)
          throw new Error(`A system dialog showed: ${dialogs.join(", ")}`);
      }
      report.calls = (await readFile(join(fake.state, "calls"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => line.replace(/^\d+ /, ""));
      report.statusChecks = report.calls.filter((call) => call === "status").length;
      report.journal = await readFile(
        join(profile, "dev.blame.desktop.development", "runtime-operation.json"),
        "utf8",
      ).catch(() => null);
      report.leftoverOperation = await processAlive(
        await readFile(join(fake.state, "operation.pid"), "utf8").catch(() => ""),
      );
      results[scenario] = report;
    } finally {
      await rm(scratch, { force: true, recursive: true });
    }
  }
  console.log(JSON.stringify(results, null, 2));
}

async function fakeRuntimeFolder(scratch) {
  const bin = join(scratch, "runtime", "macos", "bin");
  const state = join(scratch, "fake-state");
  await mkdir(bin, { recursive: true });
  await mkdir(state, { recursive: true });
  await writeFile(join(bin, "blame-lima-runtime"), fakeRuntime);
  await chmod(join(bin, "blame-lima-runtime"), 0o755);
  // The download size comes from the manifest next to the command.
  await writeFile(
    join(scratch, "runtime", "macos", "manifest.json"),
    JSON.stringify({
      runtimeVersion: "18",
      images: { aarch64: { size: downloadBytes }, x86_64: { size: downloadBytes } },
    }),
  );
  return { bin, state };
}

async function launchApp(launch, profile, shots, fake) {
  const electron = createRequire(import.meta.url)("electron");
  const environment = {
    ...process.env,
    BLAME_AGENT_IMPORT_HOME: join(profile, "..", "empty-home"),
    BLAME_FAKE_RUNTIME: fake.state,
    BLAME_RUNTIME_BIN_DIR: fake.bin,
  };
  delete environment.ELECTRON_RUN_AS_NODE;
  await mkdir(environment.BLAME_AGENT_IMPORT_HOME, { recursive: true });
  const child = spawn(
    electron,
    [fileURLToPath(import.meta.url), launch, profile, shots],
    { env: environment, stdio: ["ignore", "pipe", "pipe"] },
  );
  const timeout = setTimeout(() => child.kill("SIGKILL"), 170_000);
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (data) => (output = (output + data).slice(-200_000)));
  const code = await new Promise((done) => child.once("close", done));
  clearTimeout(timeout);
  const line = output.split("\n").find((entry) => entry.startsWith(resultPrefix));
  if (!line) throw new Error(`Launch ${launch} failed (${code}):\n${output.slice(-5000)}`);
  return JSON.parse(line.slice(resultPrefix.length));
}

// CDP cannot see a macOS dialog (a keychain prompt): look at the windows
// on screen, whose owners need no permission to list.
async function systemDialogs() {
  const { execFile } = await import("node:child_process");
  const script = `ObjC.import("CoreGraphics"); const list = ObjC.deepUnwrap($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0)); JSON.stringify(list.map((w) => w.kCGWindowOwnerName))`;
  const owners = await new Promise((done) =>
    execFile("osascript", ["-l", "JavaScript", "-e", script], (error, stdout) =>
      done(error ? [] : JSON.parse(stdout || "[]")),
    ),
  );
  return owners.filter((owner) =>
    ["SecurityAgent", "UserNotificationCenter", "coreauthd"].includes(owner),
  );
}

async function processAlive(pid) {
  if (!pid.trim()) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

async function runInElectron() {
  const [launch, profile, shots] = process.argv.slice(-3);
  const application = resolve(import.meta.dirname, "..");
  const { app, BrowserWindow } = await import("electron");
  for (const name of ["appData", "userData", "sessionData"])
    app.setPath(name, profile);
  app.setAppLogsPath(join(profile, "logs"));
  app.getAppPath = () => application;
  app.setAsDefaultProtocolClient = () => false;
  process.env.LIMA_HOME = join(profile, "lima");
  const report = { launch };
  const fail = (error) => {
    console.log(
      `${resultPrefix}${JSON.stringify({ ...report, error: error instanceof Error ? error.stack : String(error) })}`,
    );
    app.exit(1);
  };
  process.once("uncaughtException", fail);
  process.once("unhandledRejection", fail);
  setTimeout(() => fail(new Error("Drive timed out")), 160_000);
  void app.whenReady().then(() => drive(launch)).catch(fail);

  async function drive(name) {
    let window = await showing("");
    const js = (code) => window.webContents.executeJavaScript(code);
    const text = () => js("document.body.innerText");
    const choice = () => js(`localStorage.getItem("blame.runtime-install.v1")`);
    const runMode = () => js(`localStorage.getItem("blame.runtime-preference.v1")`);

    if (name === "quit-2") {
      // Same profile: onboarding is done; the interrupted install resumes.
      window = await showing("Open Project", 60_000).catch(() => window);
      report.resumedPhase = await waitFor(
        () => js(`document.body.innerText.includes("Installing Blame Runtime") || document.body.innerText.includes("Blame Runtime is installed")`),
        30_000,
      );
      await shot(window, `${name}-resuming`);
      report.readyAfterResume = await waitFor(
        () => js(`localStorage.getItem("blame.runtime-install.v1") === "done"`),
        60_000,
      );
      await shot(window, `${name}-done`);
      return finish();
    }

    // First screen of a first run: sign in, with the runtime note.
    window = await showing("Continue without", 60_000);
    report.noteOnFirstScreen = await waitFor(
      () => js(`document.body.innerText.includes("Blame is downloading its runtime (953 MB)") || document.body.innerText.includes("Blame Runtime is installed")`),
      10_000,
    );
    report.firstScreenNote = await js(
      `[...document.querySelectorAll('[role="status"]')].map((n) => n.innerText).join(" | ")`,
    );
    report.choiceOnFirstScreen = await choice();
    await delay(1500);
    await shot(window, `${name}-1-first-screen`);

    if (name === "decline") {
      await click(window, "Don't install");
      await delay(1500);
      report.choiceAfterDecline = await choice();
      report.noteAfterDecline = await js(
        `[...document.querySelectorAll('[role="status"]')].map((n) => n.innerText).join(" | ")`,
      );
    }
    if (name === "quit") {
      // Wait until the install is well under way, then quit like a person.
      await delay(5000);
      report.choiceBeforeQuit = await choice();
      await shot(window, `${name}-before-quit`);
      app.quit();
      return new Promise(() => {
        console.log(`${resultPrefix}${JSON.stringify(report)}`);
      });
    }

    // Continue without an account, a model chosen: what the AI step saves.
    await js(`(async () => {
      const session = await window.blame.localApi.session();
      const model = { providerId: "anthropic", modelId: "claude-sonnet-5-5", credentialLabel: null, reasoningEffort: null };
      const response = await fetch(session.url.replace(/\\/$/, "") + "/account/ai-preferences", {
        method: "PUT",
        headers: { Accept: "application/json", Authorization: "Bearer " + session.token, "Content-Type": "application/json" },
        body: JSON.stringify({ agentModel: model, alternativeModel: model }),
      });
      if (!response.ok) throw new Error("AI preferences: " + response.status);
      localStorage.setItem("blame.app.workspace-start.v1", "local");
    })()`);
    // A reload mid-install: the window must follow the install it did not start.
    window.webContents.reload();
    window = await showing("", 30_000);
    await delay(2500);
    report.afterReload = (await text()).slice(0, 400);
    await shot(window, `${name}-2-after-reload`);

    if (name === "fresh") {
      report.stepWhileInstalling = await waitFor(
        () => js(`document.body.innerText.includes("Installing Blame Runtime.")`),
        20_000,
      );
      report.stepText = (await text()).slice(0, 600);
      await shot(window, `${name}-3-runtime-step`);
      report.stepClosedWhenReady = await waitFor(
        () => js(`!document.body.innerText.includes("Installing Blame Runtime.") && document.body.innerText.includes("Open Project")`),
        60_000,
      );
      report.choiceAtEnd = await choice();
      await shot(window, `${name}-4-after`);
    }
    if (name === "decline") {
      report.reachedProjects = await waitFor(
        () => js(`document.body.innerText.includes("Open Project")`),
        20_000,
      );
      report.runModeAfterDecline = await runMode();
      await shot(window, `${name}-3-projects`);
    }
    if (name === "failure") {
      report.failureShown = await waitFor(
        () => js(`document.body.innerText.includes("couldn't be installed")`),
        30_000,
      );
      report.failureText = (await text()).slice(0, 700);
      await shot(window, `${name}-3-failed`);
      // Not retried on its own: wait a while and count the installs.
      await delay(6000);
      report.choiceAfterFailure = await choice();
      // The person fixes the network and tries again.
      await writeFile(join(process.env.BLAME_FAKE_RUNTIME, "mode"), "ok\n");
      await click(window, "Try again");
      report.retryInstalling = await waitFor(
        () => js(`document.body.innerText.includes("Installing Blame Runtime.")`),
        10_000,
      );
      await shot(window, `${name}-4-retrying`);
      report.readyAfterRetry = await waitFor(
        () => js(`document.body.innerText.includes("Open Project")`),
        30_000,
      );
    }
    if (name === "ready") {
      report.reachedProjects = await waitFor(
        () => js(`document.body.innerText.includes("Open Project")`),
        20_000,
      );
      report.choiceAtEnd = await choice();
      await shot(window, `${name}-3-projects`);
    }
    if (name === "repair") {
      report.repairStep = await waitFor(
        () => js(`document.body.innerText.includes("Let's fix local previews.")`),
        20_000,
      );
      await delay(4000);
      report.callsBeforeClick = (await readFile(join(process.env.BLAME_FAKE_RUNTIME, "calls"), "utf8"))
        .split("\n")
        .filter((line) => / (ensure|repair|reset)$/.test(line)).length;
      await shot(window, `${name}-3-needs-repair`);
      await click(window, "Repair Blame Runtime");
      report.repairing = await waitFor(
        () => js(`document.body.innerText.includes("Repairing Blame Runtime.")`),
        10_000,
      );
      await shot(window, `${name}-4-repairing`);
      report.readyAfterRepair = await waitFor(
        () => js(`document.body.innerText.includes("Open Project")`),
        30_000,
      );
    }
    return finish();
  }

  async function finish() {
    console.log(`${resultPrefix}${JSON.stringify(report)}`);
    app.exit(0);
  }

  async function waitFor(check, timeoutMs) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      if (await check().catch(() => false)) return Math.round((Date.now() - startedAt) / 100) / 10;
      await delay(200);
    }
    return false;
  }

  async function click(window, startsWith) {
    const clicked = await window.webContents.executeJavaScript(`(() => {
      const button = [...document.querySelectorAll("button")].find((b) => b.innerText.trim().startsWith(${JSON.stringify(startsWith)}));
      button?.click();
      return Boolean(button);
    })()`);
    if (!clicked) throw new Error(`No button starting with "${startsWith}"`);
  }

  async function clickText(window, label) {
    const clicked = await window.webContents.executeJavaScript(`(() => {
      const item = [...document.querySelectorAll("button, a, [role=tab], [role=button]")].find((b) => b.innerText.trim() === ${JSON.stringify(label)});
      item?.click();
      return Boolean(item);
    })()`);
    if (!clicked) throw new Error(`Nothing named "${label}"`);
  }

  async function shot(window, name) {
    // A capture can fail while the page swaps (UnknownVizError): retry once,
    // and never let a picture end a scenario.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await writeFile(join(shots, `${name}.png`), (await window.webContents.capturePage()).toPNG());
        return;
      } catch {
        await delay(1000);
      }
    }
    report.missingShots = [...(report.missingShots ?? []), name];
  }

  async function showing(text, timeoutMs = 60_000) {
    const check = `document.readyState === "complete" && Boolean(document.body?.innerText.includes(${JSON.stringify(text)}))`;
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      for (const window of BrowserWindow.getAllWindows()) {
        if (window.isDestroyed() || window.webContents.isLoading()) continue;
        if (await window.webContents.executeJavaScript(check).catch(() => false))
          return window;
      }
      await delay(100);
    }
    const screens = await Promise.all(
      BrowserWindow.getAllWindows().map((window) =>
        window.webContents
          .executeJavaScript("document.body?.innerText.slice(0, 600)")
          .catch(String),
      ),
    );
    throw new Error(`Timed out waiting for "${text}", on:\n${screens.join("\n---\n")}`);
  }

  await import(pathToFileURL(join(application, "out/main/index.js")).href);
}

function delay(ms) {
  return new Promise((done) => setTimeout(done, ms));
}
