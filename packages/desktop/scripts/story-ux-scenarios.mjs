// The scenarios of story-ux-drive.mjs: what each one scripts, does and checks.
import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const quoted = JSON.stringify;

const web = {
  id: "web",
  name: "Web",
  command: "pnpm dev",
  cwd: ".",
  default: true,
  category: "web",
  services: ["web", "database"],
  previewService: "web",
  scopes: ["frontend"],
};
const admin = { ...web, id: "admin", name: "Admin (story's own)", default: false };
const service = (id, port) => ({
  id,
  kind: id === "database" ? "dependency" : "preview",
  container: { image: "node:24" },
  command: "pnpm dev",
  endpoints: [
    {
      id: "http",
      protocol: "http",
      port,
      healthcheck: { type: "http", path: "/", timeoutMs: 30_000 },
    },
  ],
});
const manifest = {
  confidence: "high",
  project: { root: "." },
  setup: [],
  services: [service("web", 3000), service("database", 5432)],
  caches: [],
  risks: [],
  probes: [],
};
const ago = (ms) => new Date(Date.now() - ms).toISOString();

export async function scenarios({
  account,
  calls,
  cdp,
  model,
  options,
  tell,
  until,
}) {
  let current = "setup";
  let failures = 0;
  const problems = [];
  const check = (what, ok, detail = "") => {
    if (!ok) failures += 1;
    if (!ok) process.exitCode = 1;
    console.log(
      `${ok ? "PASS" : "FAIL"} [${current}] ${what}${detail ? `: ${detail}` : ""}`,
    );
  };
  const { evaluate, send } = cdp;
  cdp.on(({ method, params }) => {
    if (method === "Runtime.exceptionThrown")
      problems.push(
        params.exceptionDetails.exception?.description?.split("\n")[0] ??
          params.exceptionDetails.text,
      );
  });
  await send("Runtime.enable");
  await send("Page.enable");
  // Only what the person sees of a failure: never an unhandled one.
  await evaluate(`(() => {
    window.__rejections = [];
    window.addEventListener("unhandledrejection", (event) => window.__rejections.push(String(event.reason)));
  })()`);

  // ------------------------------------------------------------ the page

  const text = (scope = "document.body") =>
    evaluate(`${scope}?.innerText ?? ""`);
  const drawer = `document.querySelector('[data-vaul-drawer]')`;
  const shows = (what, timeoutMs = 10_000, scope) =>
    until(
      async () => (await text(scope)).includes(what),
      timeoutMs,
      `"${what}"`,
    ).then(
      () => true,
      () => false,
    );
  const expectText = async (what, timeoutMs, scope) =>
    check(`shows "${what}"`, await shows(what, timeoutMs, scope));
  const frame = () =>
    evaluate(
      `new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`,
    );
  // The app follows the system's theme; its window is see-through.
  const theme = async (dark) => {
    await send("Emulation.setEmulatedMedia", {
      features: [
        { name: "prefers-color-scheme", value: dark ? "dark" : "light" },
      ],
    });
    await send("Emulation.setDefaultBackgroundColorOverride", {
      color: dark
        ? { r: 30, g: 30, b: 32, a: 1 }
        : { r: 236, g: 236, b: 238, a: 1 },
    });
  };
  const shot = async (name, { dark = false, width } = {}) => {
    await theme(dark);
    if (width)
      await send("Emulation.setDeviceMetricsOverride", {
        width,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
    await delay(700);
    await frame();
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(
      join(options.out, `${name}.png`),
      Buffer.from(data, "base64"),
    );
    if (width) await send("Emulation.clearDeviceMetricsOverride");
    await theme(false);
  };
  const both = async (name) => {
    await shot(name);
    await shot(`${name}-dark`, { dark: true });
  };
  const click = async (expression) => {
    const point = await evaluate(`(async () => {
      const element = ${expression};
      if (!element) return null;
      element.scrollIntoView({ behavior: "instant", block: "nearest", inline: "nearest" });
      await new Promise((done) => requestAnimationFrame(() => done()));
      const box = element.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    if (!point) throw new Error(`Nothing matches ${expression}`);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    for (const type of ["mousePressed", "mouseReleased"])
      await send("Input.dispatchMouseEvent", {
        type,
        ...point,
        button: "left",
        clickCount: 1,
      });
  };
  const button = (label, scope = "document") =>
    `[...(${scope}?.querySelectorAll("button") ?? [])].find((b) => b.innerText.trim().startsWith(${quoted(label)}) || b.getAttribute("aria-label") === ${quoted(label)})`;
  const tab = (label) =>
    `[...document.querySelectorAll('[role="tab"]')].find((b) => b.innerText.trim() === ${quoted(label)})`;
  const card = (story) =>
    `document.querySelector('[data-story-id="${story.id}"]')`;
  const key = async (name, code, keyCode) => {
    for (const type of ["keyDown", "keyUp"])
      await send("Input.dispatchKeyEvent", {
        type,
        key: name,
        code,
        windowsVirtualKeyCode: keyCode,
      });
  };
  const closeDrawer = async () => {
    if (!(await evaluate(`Boolean(${drawer})`))) return;
    await evaluate(
      `[...${drawer}.querySelectorAll("button")].find((b) => b.innerText.trim() === "Close")?.click(), true`,
    );
    await until(
      async () => !(await evaluate(`Boolean(${drawer})`)),
      5_000,
      "the drawer to close",
    ).catch(() => key("Escape", "Escape", 27));
    await delay(300);
  };
  const open = async (story, name) => {
    await closeDrawer();
    await click(
      `[...${card(story)}.querySelectorAll("button")].find((b) => b.innerText.trim() === ${quoted(story.title)})`,
    );
    await until(
      () => evaluate(`Boolean(${drawer})`),
      10_000,
      "the drawer to open",
    );
    // It slides in: a click aims at where it ends.
    await delay(800);
    if (name) await click(tab(name));
    await delay(50);
  };
  const showView = (label) =>
    click(`${drawer}.querySelector('[aria-label="${label}"]')`);
  // Every text the drawer shows from now on, and how far its layout moves.
  // From a closed drawer: what the last story showed is not this one's.
  const watch = async () => {
    await closeDrawer();
    return evaluate(`(() => {
      window.__watch?.stop();
      const seen = new Set();
      const read = () => seen.add((${drawer}?.innerText ?? "").replace(/\\s+/g, " "));
      const mutations = new MutationObserver(read);
      mutations.observe(document.body, { characterData: true, childList: true, subtree: true });
      const shifts = [], began = performance.now();
      const layout = new PerformanceObserver((list) => {
        for (const entry of list.getEntries())
          for (const source of entry.sources ?? [])
            if (source.node?.closest?.("[data-vaul-drawer]"))
              shifts.push({ at: Math.round(entry.startTime - began), value: Math.round(entry.value * 1000) / 1000, from: source.previousRect.toJSON(), to: source.currentRect.toJSON(), node: (source.node.className || source.node.nodeName).toString().slice(0, 80) });
      });
      layout.observe({ type: "layout-shift" });
      read();
      window.__watch = { seen, shifts, stop() { mutations.disconnect(); layout.disconnect(); } };
      return true;
    })()`);
  };
  const watched = () =>
    evaluate(`(() => {
      window.__watch.stop();
      return { seen: [...window.__watch.seen], shifts: window.__watch.shifts };
    })()`);
  const never = (seen, what) =>
    check(
      `never showed "${what}"`,
      !seen.some((each) => each.includes(what)),
      seen.find((each) => each.includes(what))?.slice(0, 160),
    );

  // -------------------------------------------------------------- the API

  const api = async (path, method = "GET", body) => {
    const response = await fetch(
      `${account.target.url.replace(/\/$/, "")}${path}`,
      {
        method,
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${account.target.token}`,
          "Content-Type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
    );
    if (!response.ok)
      throw new Error(`${path}: ${response.status} ${await response.text()}`);
    const flat = (value) =>
      value && typeof value === "object"
        ? "data" in value
          ? flat(value.data)
          : (value.transformerData?.[0] ?? value)
        : value;
    return flat(await response.json());
  };
  const project = (await api("/projects")).map?.(
    (each) => each.transformerData?.[0] ?? each,
  )[0];
  const listed = async () =>
    (
      await api(`/projects/user-stories?projectId=${project.id}&view=summary`)
    ).map((each) => each.transformerData?.[0] ?? each);
  const show = (story) =>
    tell({
      event: {
        type: "story",
        projectId: project.id,
        storyId: story.id,
        story,
      },
    });
  const make = async (input, then) => {
    let story = await api("/projects/user-stories", "POST", {
      projectId: project.id,
      summary: "Show each visitor's name on the home page.",
      ...input,
    });
    if (then) story = await api(`/projects/user-stories/${story.id}`, "PATCH", then);
    show(story);
    await until(
      () => evaluate(`Boolean(${card(story)})`),
      10_000,
      `the card of ${story.title}`,
    );
    return story;
  };
  const change = async (story, update) => {
    const next = await api(`/projects/user-stories/${story.id}`, "PATCH", update);
    show(next);
    return next;
  };
  const refreshSetup = () =>
    evaluate(
      `window.dispatchEvent(new CustomEvent("project-initialization:updated", { detail: ${quoted(project.id)} })), true`,
    );
  const initialize = async () => {
    await api(`/projects/${project.id}/initialization/start`, "POST", {
      providerId: "anthropic",
      modelId: "claude-sonnet-5-5",
    }).catch(() => undefined);
    await api(`/projects/${project.id}/initialization/complete`, "POST", {
      previewManifest: manifest,
      runConfigurations: [web],
    });
    await refreshSetup();
  };
  const vps = (state, reason) =>
    tell({
      servers: [
        {
          runnerId: "server:vps1",
          host: "my-vps",
          name: "my-vps",
          state,
          ...(reason ? { reason } : {}),
        },
      ],
    });
  const runtime = (configurations, more = {}) => ({
    configurations,
    desiredStatus: "stopped",
    lifecycle: { phase: "idle", status: "idle", since: ago(60_000) },
    selectedConfigurationId: configurations[0]?.id,
    statuses: Object.fromEntries(configurations.map(({ id }) => [id, "stopped"])),
    ...more,
  });
  const stateCall = "project-preview-runtime-state";
  const worktree = (path, answers) => tell({ worktrees: { [path]: answers } });

  const run = async (name, scenario) => {
    if (options.only && !options.only.has(name)) return;
    current = name;
    console.log(`--- ${name}`);
    try {
      await scenario();
    } catch (error) {
      check("the scenario ran to its end", false, error.stack);
      await shot(`failed-${name}`);
    }
    await closeDrawer().catch(() => undefined);
    const rejections = await evaluate(`window.__rejections.splice(0)`);
    check(
      "no failure went unhandled",
      !rejections.length && !problems.length,
      [...rejections, ...problems.splice(0)].join(" | "),
    );
  };

  // A project nothing is set up for asks to; not what this is about.
  await shows("Set up previews for", 4_000);
  await evaluate(`(() => {
    const dialog = [...document.querySelectorAll("[role=dialog]")].find((each) => each.innerText.includes("Set up previews for"));
    dialog?.querySelector("[role=checkbox], input[type=checkbox]")?.click();
    [...(dialog ?? document).querySelectorAll("button")].find((b) => b.innerText.trim() === "Not now")?.click();
    return true;
  })()`);
  vps("connected");
  await theme(false);
  // The dialog is gone, with what it laid over the board.
  await delay(1_000);

  // --------------------------------------------------------------- stories

  await run("direct", async () => {
    // Nothing is set up: Direct stories run all the same.
    model.hold = true;
    model.title = { delay: 4_000, text: "Greet people by name" };
    const before = model.requests.length;
    await click(`[...document.querySelectorAll("button")].filter((b) => b.innerText.trim() === "New User Story").at(-1)`);
    await until(() => evaluate(`Boolean(${drawer})`), 5_000, "the new story");
    await delay(800);
    // Nothing written: it says what is missing, and asks nothing of the API.
    await click(button("Send to Dev Agent", drawer));
    await expectText("Describe what the agent should do", 3_000);
    await shot("01-empty-story-refused");
    const editor = `${drawer}.querySelector('[data-markdown-editor-input="true"][contenteditable="true"]')`;
    await click(editor);
    await send("Input.insertText", {
      text: "Show each visitor's name on the home page.",
    });
    // The API does not answer: it says so, and the text stays.
    account.intercept = async (method, path) =>
      method === "POST" && path === "/projects/user-stories" ? "cut" : undefined;
    await click(button("Send to Dev Agent", drawer));
    await expectText("Blame couldn't reach its API", 10_000);
    check(
      "the text stays after a failed send",
      (await text(editor)).includes("Show each visitor's name"),
    );
    await shot("02-send-failed-text-kept");
    account.intercept = async () => undefined;
    const sent = Date.now();
    await click(button("Send to Dev Agent", drawer));
    let story;
    await until(
      async () => (story = (await listed())[0]) !== undefined,
      10_000,
      "the story",
    );
    await until(
      async () => model.requests.some(({ kind }) => kind === "story"),
      30_000,
      "its agent's first request",
    );
    check(
      "its agent started before its title was written",
      (await listed())[0].title === "Untitled user story",
      `${Date.now() - sent} ms after it was sent`,
    );
    await both("03-direct-running-title-coming");
    await until(
      async () => (await listed())[0].title === "Greet people by name",
      15_000,
      "the late title",
    );
    check("the late title is written", true, `${Date.now() - sent} ms`);
    check(
      "it kept the project folder's branch",
      (await listed())[0].branch === "main",
      (await listed())[0].branch,
    );
    check(
      "one title was asked for",
      model.requests.slice(before).filter(({ kind }) => kind === "title")
        .length === 1,
    );
    model.release();
    await until(
      async () => (await listed())[0].status === "in-review",
      30_000,
      "the review",
    );
    await closeDrawer();
    story = (await listed())[0];
    await expectText("Review", 5_000, card(story));

    // From the backlog, with a title that fails: it starts all the same.
    model.hold = true;
    model.title = { delay: 300, error: "overloaded" };
    const draft = await make({ title: "Untitled user story", status: "backlog" });
    const queued = Date.now();
    await click(button("Send to Dev Agent", card(draft)));
    const heard = await shows("Joining the queue", 1_500, card(draft));
    await until(
      async () =>
        (await listed()).find(({ id }) => id === draft.id).status !== "backlog",
      10_000,
      "the queue",
    );
    check(
      "a story from the backlog is queued at once",
      Date.now() - queued < 3_000,
      `${Date.now() - queued} ms, said at once: ${heard}`,
    );
    await until(
      async () =>
        (await listed()).find(({ id }) => id === draft.id).agentStatus ===
        "Running",
      30_000,
      "its agent",
    );
    check("a title that failed did not stop its start", true);
    const shown = () => evaluate(`!${card(draft)}.querySelector(".user-story-title-cloud-active")`);
    const loaded = await until(shown, 18_000, "its title").then(() => true, () => false);
    check("a title that does not come stops loading", loaded, `${Date.now() - queued} ms`);
    model.release();
    await until(
      async () =>
        (await listed()).find(({ id }) => id === draft.id).status ===
        "in-review",
      30_000,
      "the second review",
    );
  });

  await run("queue", async () => {
    const base = { status: "ready" };
    const stories = {
      direct: await make({ ...base, title: "Direct story", runMode: "vercel-compose" }),
      local: await make({ ...base, title: "Local Container story", runMode: "vercel-compose" }),
      server: await make({ ...base, title: "Server story", runMode: "local-container", runnerId: "server:vps1" }),
      cloud: await make({ ...base, title: "Cloud Sandbox story", runMode: "vercel-compose" }),
    };
    // Kept from starting for real (another machine's), then shown as theirs.
    for (const [place, runMode] of [["direct", "direct"], ["local", "local-container"]])
      show({ ...(await api(`/projects/user-stories/${stories[place].id}`)), runMode, updatedAt: new Date(Date.now() + 3_600_000).toISOString() });
    const all = Object.values(stories);
    const wait = (story, reason) => ({
      storyId: story.id,
      projectId: project.id,
      title: story.title,
      reason,
    });
    await expectText("Waiting to start", 5_000, card(stories.local));

    // The same steps, each in its mode's words.
    for (const [step, words] of [
      ["machine", ["Checking this computer", "Starting Blame Runtime", "Connecting to my-vps", "Starting its sandbox"]],
      ["workspace", ["Opening the project folder", "Creating its worktree", "Sending the project to my-vps", "Sending the project to its sandbox"]],
      ["agent", all.map(() => "Starting its agent")],
    ]) {
      tell({
        queue: {
          starting: all.map(({ id }) => id),
          steps: Object.fromEntries(all.map(({ id }) => [id, step])),
        },
      });
      for (const [index, story] of all.entries())
        check(
          `${story.title}, ${step}: ${words[index]}`,
          await shows(words[index], 3_000, card(story)),
        );
      if (step === "workspace") await both("10-queue-steps-every-mode");
    }
    // Its drawer, opened halfway: the steps, and no made-up duration.
    tell({ queue: { starting: [stories.cloud.id], steps: { [stories.cloud.id]: "machine" } } });
    await open(stories.cloud);
    await expectText("Starting its sandbox", 3_000, drawer);
    tell({ queue: { starting: [stories.cloud.id], steps: { [stories.cloud.id]: "workspace" } } });
    await expectText("Sandbox is ready", 3_000, drawer);
    await delay(1_500);
    await both("11-drawer-cloud-start");
    await shot("11-drawer-cloud-start-narrow", { width: 760 });
    await open(stories.server);
    tell({ queue: { starting: [stories.server.id], steps: { [stories.server.id]: "workspace" } } });
    await expectText("Sending the project to my-vps", 3_000, drawer);
    await shot("12-drawer-server-start");

    // An older host says that it starts, and nothing more.
    tell({ queue: { starting: all.map(({ id }) => id), steps: {} } });
    await closeDrawer();
    await expectText("Starting", 3_000, card(stories.local));

    // Waits and failures; a try does not make them blink.
    const failure = "The cloud sandbox refused start (503): no sandbox is available right now";
    const waiting = [
      wait(stories.direct, { kind: "git-identity" }),
      wait(stories.local, { kind: "runtime", phase: "checking" }),
      wait(stories.cloud, { kind: "error", message: failure }),
    ];
    tell({ queue: { waiting } });
    await expectText("Git needs your name and email", 3_000, card(stories.direct));
    await evaluate(`[...document.querySelectorAll("[role=dialog] button")].find((b) => /Not now|Cancel|Close/.test(b.innerText))?.click(), true`);
    await expectText("Waits for Blame Runtime", 3_000, card(stories.local));
    await expectText("Couldn't start: The cloud sandbox refused start", 3_000, card(stories.cloud));
    vps("unreachable", "ssh: connect to host my-vps port 22: Operation timed out");
    await expectText("my-vps is not connected", 3_000, card(stories.server));
    await both("13-queue-waits-and-failures");
    const blink = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      tell({ queue: { waiting, starting: [stories.local.id, stories.cloud.id], steps: { [stories.local.id]: "machine", [stories.cloud.id]: "machine" } } });
      await delay(120);
      blink.push((await text(card(stories.local))).includes("Waits for Blame Runtime"));
      blink.push((await text(card(stories.cloud))).includes("Couldn't start:"));
      tell({ queue: { waiting } });
      await delay(120);
    }
    check("a wait and a failure stay while they are tried again", blink.every(Boolean));
    await open(stories.cloud);
    await expectText("Try again now", 3_000, drawer);
    await both("14-drawer-failed-start");
    await closeDrawer();
    // The server is back, and the error is over.
    vps("connected");
    tell({ queue: { waiting: [wait(stories.cloud, { kind: "cloud-sandbox" })] } });
    await expectText("Waiting to start", 3_000, card(stories.server));
    await expectText("Starting its sandbox", 3_000, card(stories.cloud));
    check(
      "the error goes once it is over",
      !(await text(card(stories.cloud))).includes("Couldn't start"),
    );
    tell({ queue: {} });
    for (const story of all) {
      await api(`/projects/user-stories/${story.id}`, "PATCH", { status: "backlog" });
      show({ ...(await api(`/projects/user-stories/${story.id}`)), updatedAt: new Date(Date.now() + 7_200_000).toISOString() });
    }
    // A cleanup says what it cleans, where.
    tell({ event: { type: "story-cleanup", projectId: project.id, storyId: stories.cloud.id, workspaceMode: "cloud-mirror", cleaning: true } });
    await expectText("Cleaning up its sandbox", 3_000, card(stories.cloud));
    tell({ event: { type: "story-cleanup", projectId: project.id, storyId: stories.cloud.id, workspaceMode: "cloud-mirror", cleaning: false } });
  });

  // -------------------------------------------------------------- previews

  const reviewed = (title, place) =>
    make(
      { title, status: "backlog" },
      {
        status: "in-review",
        worktree: `/drive/${place}`,
        ...(place === "cloud"
          ? { workspaceMode: "cloud-mirror", runMode: "vercel-compose" }
          : { workspaceMode: "local-container", runMode: "local-container" }),
        ...(place.startsWith("server") ? { runnerId: "server:vps1" } : {}),
      },
    );
  const previewTab = `${drawer}?.querySelector('[role="tabpanel"][data-state="active"]')`;

  await run("not-set-up", async () => {
    worktree("/drive/bare", { [stateCall]: { value: runtime([]) }, "list-project-services": { value: [] } });
    const story = await reviewed("Nothing set up", "bare");
    // Slow, then failing, then back: each is said for what it is.
    account.intercept = async (_method, path) => {
      if (!path.endsWith("/initialization")) return undefined;
      return { status: 502, body: { message: "Bad gateway" } };
    };
    await refreshSetup();
    account.intercept = async () => undefined;
    await open(story, "Preview");
    await expectText("No preview environment yet", 10_000, drawer);
    await expectText("Open environment", 2_000, drawer);
    await both("20-preview-not-set-up");
    await showView("Run logs");
    check("its logs say the same, not that they load", await shows("No preview environment yet", 3_000, drawer) && !(await text(drawer)).includes("Open environment"));
    await shot("20-logs-not-set-up");
  });

  await run("local", async () => {
    await initialize();
    worktree("/drive/local", {
      [stateCall]: { delay: 1_800, value: runtime([web]) },
      "list-project-services": { delay: 1_800, value: ["web", "database"] },
      "read-file": { value: JSON.stringify(manifest) },
    });
    const story = await reviewed("Local preview", "local");
    await watch();
    await open(story, "Preview");
    await expectText("The preview is not started", 8_000, drawer);
    const { seen, shifts } = await watched();
    never(seen, "No services");
    never(seen, "Cloud preview");
    never(seen, "No preview environment");
    check("the layout stayed put while it loaded", shifts.length === 0, JSON.stringify(shifts.slice(0, 3)));
    await both("30-preview-not-started");

    // A start, opened halfway, then its steps.
    const started = ago(42_000);
    const starting = (step) =>
      worktree("/drive/local", {
        [stateCall]: { value: runtime([web], { desiredStatus: "running", lifecycle: { phase: "starting", status: "pending", since: started, step }, statuses: { web: "starting" } }) },
        "list-project-services": { value: ["web", "database"] },
        "read-file": { value: JSON.stringify(manifest) },
      });
    starting("Installing dependencies");
    tell({ changed: "/drive/local" });
    await expectText("Installing dependencies", 8_000, drawer);
    await delay(1_200);
    starting("Starting web");
    tell({ changed: "/drive/local" });
    await expectText("Starting web", 8_000, drawer);
    await delay(1_500);
    await both("31-preview-starting");

    // Failures: the setup's, then one it has nothing to do with.
    const failing = (message) =>
      worktree("/drive/local", {
        [stateCall]: { value: runtime([web], { desiredStatus: "running", lifecycle: { phase: "failed", status: "error", since: ago(1_000), failure: { message } }, statuses: { web: "error" } }) },
      });
    failing("Preview container cannot become ready (exited): [web] Error: Cannot find module 'next'");
    tell({ changed: "/drive/local" });
    await expectText("The app could not start", 8_000, drawer);
    await expectText("Repair setup", 2_000, drawer);
    await both("32-preview-app-failed");
    failing("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?");
    tell({ changed: "/drive/local" });
    await expectText("Docker doesn't answer", 8_000, drawer);
    check("no repair for Docker", !(await text(drawer)).includes("Repair setup"));
    await shot("33-preview-docker-failed");
    await closeDrawer();
  });

  await run("no-files", async () => {
    // A story with no setup of its own starts with the project's.
    await initialize();
    let prepared = false;
    worktree("/drive/nofiles", {
      [stateCall]: { value: runtime([]) },
      "list-project-services": { value: [] },
      "prepare-project-preview": { value: { prepared: true } },
      "control-project-preview": { value: runtime([web], { desiredStatus: "running", lifecycle: { phase: "starting", status: "pending", since: ago(0), step: "Preparing containers" }, statuses: { web: "starting" } }) },
    });
    const story = await reviewed("No files of its own", "nofiles");
    calls.length = 0;
    await open(story, "Preview");
    await expectText("The preview is not started", 8_000, drawer);
    await click(`${drawer}.querySelector("[data-runner-start]")`);
    await until(
      async () => calls.some(({ name }) => name === "control-project-preview"),
      10_000,
      "its start",
    );
    prepared = calls.findIndex(({ name }) => name === "prepare-project-preview");
    check(
      "the project's setup was written before its start",
      prepared >= 0 &&
        prepared <
          calls.findIndex(({ name }) => name === "control-project-preview"),
      calls.map(({ name }) => name).join(", "),
    );
    await expectText("Starting the preview", 5_000, drawer);
  });

  await run("server", async () => {
    await initialize();
    vps("connected");
    worktree("/drive/server", {
      [stateCall]: { delay: 2_500, value: runtime([web, admin]) },
      "list-project-services": { delay: 2_500, value: ["web", "database"] },
      "read-file": { value: JSON.stringify(manifest) },
    });
    const story = await reviewed("Server preview", "server");
    await watch();
    await open(story, "Preview");
    await delay(350);
    check("nothing is said of it before its server answers", !(await text(drawer)).includes("not started"));
    await shot("40-server-loading");
    await expectText("The preview is not started", 8_000, drawer);
    await delay(3_000);
    const { seen, shifts } = await watched();
    never(seen, "No services");
    never(seen, "No preview environment");
    check("the layout stayed put while it loaded", shifts.length === 0, JSON.stringify(shifts.slice(0, 4)));
    await showView("Run logs");
    await delay(600);
    await shot("42-server-logs");

    // Opened on its logs, on a slow link, while it starts there.
    worktree("/drive/server-busy", {
      [stateCall]: { delay: 4_000, value: runtime([web], { desiredStatus: "running", lifecycle: { phase: "starting", status: "pending", since: ago(0), step: "Preparing containers" }, statuses: { web: "starting" } }) },
      "list-project-services": { delay: 4_000, value: ["web", "database"] },
      "read-file": { value: JSON.stringify(manifest) },
    });
    const busy = await reviewed("Already starting", "server-busy");
    await watch();
    await open(busy, "Preview");
    await showView("Run logs");
    await expectText("Loading logs", 1_500, drawer);
    await shot("41-server-logs-loading");
    await showView("Preview");
    await expectText("Starting the preview", 8_000, drawer);
    const { seen: early } = await watched();
    for (const guess of ["not started", "No services"]) never(early, guess);
    await open(story, "Preview");

    // What the VPS really answered: no repair, and where it happened.
    const denied = "Compose run failed (exit code 1): Error: EACCES: permission denied, open '/workspace/_tmp_42_5f1c'";
    worktree("/drive/server", {
      [stateCall]: { value: runtime([web, admin]) },
      "list-project-services": { value: ["web", "database"] },
      "control-project-preview": { delay: 1_200, error: denied, errorName: "ServerCallError" },
      "read-file": { value: JSON.stringify(manifest) },
    });
    tell({ changed: "/drive/server" });
    await until(() => evaluate(`Boolean(${drawer}.querySelector("[data-runner-start]"))`), 5_000, "its Start button");
    await click(`${drawer}.querySelector("[data-runner-start]")`);
    await expectText("Starting the preview", 1_000, drawer);
    await expectText("The preview can't access the story's files", 5_000, drawer);
    check("no repair for its files", !(await text()).includes("Repair setup"));
    await expectText("on my-vps", 1_000, drawer);
    await both("43-server-files-failed");
    await shot("43-server-files-failed-narrow", { width: 760 });

    // The link is lost, then back.
    vps("unreachable", "The SSH connection to the server is closed.");
    await expectText("my-vps is not connected", 3_000, drawer);
    await both("44-server-away");
    vps("connecting");
    vps("connected");
    check(
      "what was there is back with the link",
      !(await shows("my-vps is not connected", 600, drawer)),
    );
  });

  await run("cloud", async () => {
    await initialize();
    const asleep = "The story's cloud sandbox is asleep.";
    worktree("/drive/cloud", {
      [stateCall]: { error: asleep },
      "read-file": { error: asleep },
    });
    const story = await reviewed("Cloud preview", "cloud");
    const now = () => new Date().toISOString();
    account.sessions.set(story.id, {
      id: `preview_${randomBytes(16).toString("hex")}`,
      userStoryId: story.id,
      ownerUserId: "1",
      profile: "vercel-compose",
      desired: { host: "suspended", services: "stopped", preview: "closed", agent: "idle" },
      state: { host: "suspended", engine: "stopped", preview: "closed", agent: "idle", sync: "agent" },
      revision: 1,
      generation: 1,
      planHash: "plan",
      planVersion: 1,
      sourceRevision: "agent:abc",
      resourceSize: { vcpus: 4, memoryGb: 8 },
      lastActivityAt: now(),
      stateChangedAt: now(),
      createdAt: ago(3_600_000),
      usage: { activeSeconds: 754, estimatedCostUsd: 0.000001, observedAt: now() },
    });
    calls.length = 0;
    account.commands.length = 0;
    await watch();
    await open(story, "Preview");
    await expectText("The sandbox is asleep", 8_000, drawer);
    const first = await watched();
    never(first.seen, "No services");
    never(first.seen, "No preview environment");
    check(
      "the controls are there without the story's files",
      await evaluate(`Boolean(${drawer}.querySelector("[data-runner-start]"))`),
    );
    const waking = calls.filter(
      ({ background, name, path }) =>
        path === "/drive/cloud" &&
        !background &&
        // The story's diff, which its card and drawer ask for: not its preview.
        !name.startsWith("git-"),
    );
    console.log(
      `calls about it: ${calls.filter(({ path }) => path === "/drive/cloud").map(({ background, name }) => `${name}${background ? " (background)" : ""}`).join(", ")}`,
    );
    check(
      "only background reads were made, and nothing woke it",
      !waking.length && !account.commands.length,
      JSON.stringify([waking, account.commands]),
    );
    const time = () =>
      evaluate(`${drawer}?.querySelector('[role="timer"]')?.innerText ?? ""`);
    check("the time holds while it sleeps", (await time()).includes("12m 34s"), await time());
    check("the cost is worth reading", (await time()).includes("<$0.01"), await time());
    await both("50-cloud-asleep");
    await showView("Run logs");
    await expectText("Start the preview to wake it", 3_000, drawer);
    check("its services are listed while it sleeps", (await text(drawer)).includes("database"));
    await both("51-cloud-logs-asleep");
    await showView("Preview");

    // The person starts it: it wakes, and each state shows. The API counts
    // the run from there, with an answer of now.
    let runs;
    let counts = true;
    const tick = setInterval(() => {
      if (!runs) return;
      account.sessions.get(story.id).usage = {
        activeSeconds: counts ? 754 + Math.floor((Date.now() - runs) / 1000) : 0,
        estimatedCostUsd: 0.0312,
        observedAt: now(),
      };
    }, 250);
    account.onCommand = async (session, command) => {
      if (command.type === "resume-host") {
        // Its total is first still the one from before it slept.
        setTimeout(() => { runs = Date.now() - 1_500; }, 5_500);
        setTimeout(() => account.set(story.id, { desired: { ...account.sessions.get(story.id).desired, host: "active" }, state: { ...account.sessions.get(story.id).state, host: "running" } }), 4_000);
        return { ...session, desired: { ...session.desired, host: "active" }, state: { ...session.state, host: "resuming" }, stateChangedAt: now() };
      }
      if (command.type === "start-services") {
        await delay(2_000);
        return { ...session, desired: { ...session.desired, services: "running", preview: "open" }, state: { ...session.state, engine: "preparing", preview: "opening" }, stateChangedAt: now(), selection: { configurationId: command.configurationId, serviceIds: command.serviceIds } };
      }
      return session;
    };
    await click(`${drawer}.querySelector("[data-runner-start]")`);
    await expectText("Waking the sandbox", 2_000, drawer);
    await both("52-cloud-waking");
    await expectText("Preparing its containers", 15_000, drawer);
    await shot("53-cloud-starting");
    const start = account.commands.find(({ type }) => type === "start-services");
    check(
      "it started what the account's setup says",
      start?.configurationId === "web" && start.primaryRoute?.serviceId === "web",
      JSON.stringify(start),
    );

    // The timer: an API that counts the run, closed, opened, then an older one.
    const seconds = async () => {
      const [, hours, minutes, rest] = /(?:(\d+)h )?(?:(\d+)m )?(?:(\d+)s)?/.exec((await time()).replace(/^.*?· /, "")) ?? [];
      return Number(hours ?? 0) * 3600 + Number(minutes ?? 0) * 60 + Number(rest ?? 0);
    };
    await until(() => runs, 10_000, "the run to be counted");
    await delay(3_000);
    const read = [];
    for (let index = 0; index < 4; index += 1) {
      read.push(await seconds());
      await delay(700);
    }
    await closeDrawer();
    await delay(2_500);
    await open(story, "Preview");
    await delay(1_200);
    read.push(await seconds());
    check(
      "the time goes on when the drawer closes and opens again",
      read.every((value, index) => !index || value >= read[index - 1]) &&
        Math.abs(read.at(-1) - (754 + (Date.now() - runs) / 1000)) < 4,
      `${read.join(", ")}; expected about ${Math.round(754 + (Date.now() - runs) / 1000)}`,
    );
    check("the cost is to the cent", (await time()).includes("$0.03"), await time());
    counts = false;
    const older = [];
    for (let index = 0; index < 6; index += 1) {
      older.push(await seconds());
      await delay(1_000);
    }
    await closeDrawer();
    await delay(1_500);
    await open(story, "Preview");
    await delay(2_500);
    older.push(await seconds());
    clearInterval(tick);
    check(
      "an older API never sends it back",
      older.every((value, index) => !index || value >= older[index - 1]) &&
        older[0] >= read.at(-1) &&
        older.at(-1) > older[0],
      older.join(", "),
    );

    // Refused by the provider: what it says, and no repair.
    account.set(story.id, {
      desired: { host: "suspended", services: "stopped", preview: "closed", agent: "idle" },
      state: { host: "suspended", engine: "stopped", preview: "closed", agent: "idle", sync: "agent" },
    });
    await expectText("The sandbox is asleep", 8_000, drawer);
    account.onCommand = async () => {
      throw Object.assign(new Error("No sandbox is available right now."), { code: "PROVIDER_UNAVAILABLE", status: 503 });
    };
    await click(`${drawer}.querySelector("[data-runner-start]")`);
    await expectText("The cloud couldn't run the preview", 15_000, drawer);
    check("no repair for the provider", !(await text()).includes("Repair setup"));
    await both("54-cloud-provider-failed");

    // The API is lost, then back: the connection's error goes by itself.
    account.intercept = async (_method, path) =>
      path.startsWith("/preview-sessions") ? "cut" : undefined;
    await expectText("Blame can't reach the cloud", 15_000, drawer);
    await both("55-cloud-away");
    account.intercept = async () => undefined;
    await until(
      async () => !(await text(drawer)).includes("Blame can't reach the cloud"),
      15_000,
      "the API to be back",
    );
    check("it is back once the API answers", true);
    // Silent rather than cut: the same, after a while, and asked once.
    let asked = 0;
    account.intercept = async (_method, path) => {
      if (!path.startsWith("/preview-sessions")) return undefined;
      if (path === "/preview-sessions") asked += 1;
      return "hang";
    };
    await expectText("Blame can't reach the cloud", 20_000, drawer);
    check("a silent API is asked once, not again and again", asked === 1, `${asked} requests`);
    account.intercept = async () => undefined;
    account.server.closeAllConnections();
    await until(
      async () => !(await text(drawer)).includes("Blame can't reach the cloud"),
      15_000,
      "the silent API to be back",
    );
    check("it is back after the silence too", true);

    // Awake, the story's own setup wins.
    worktree("/drive/cloud", {
      [stateCall]: { value: runtime([admin]) },
      "read-file": { value: JSON.stringify(manifest) },
    });
    await closeDrawer();
    account.set(story.id, {
      desired: { host: "active", services: "stopped", preview: "closed", agent: "idle" },
      state: { host: "running", engine: "stopped", preview: "closed", agent: "idle", sync: "agent" },
      failure: undefined,
    });
    await open(story, "Preview");
    await expectText("Admin (story's own)", 8_000, drawer);
    await shot("56-cloud-own-setup");
  });

  await run("direct-preview", async () => {
    await initialize();
    const story = (await listed()).find(({ status, workspaceMode }) => status === "in-review" && workspaceMode === "direct");
    if (!story) return check("a Direct story is in review (run `direct` too)", false);
    await open(story, "Preview");
    await expectText("The preview is not started", 8_000, drawer);
    await both("60-direct-not-started");
  });

  await closeDrawer().catch(() => undefined);
  await both("90-board");
  await shot("90-board-narrow", { width: 900 });
  console.log(failures ? `${failures} check(s) failed` : "every check passed");
}
