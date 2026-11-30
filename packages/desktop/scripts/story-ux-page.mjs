// What the scenarios of story-ux-drive.mjs share: the page (its texts, clicks,
// screenshots and layout), the account's API, and the desktop's answers.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export const delay = (ms) => new Promise((done) => setTimeout(done, ms));
export const quoted = JSON.stringify;

export const web = {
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
export const admin = { ...web, id: "admin", name: "Admin (story's own)", default: false };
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
export const manifest = {
  confidence: "high",
  project: { root: "." },
  setup: [],
  services: [service("web", 3000), service("database", 5432)],
  caches: [],
  risks: [],
  probes: [],
};
export const ago = (ms) => new Date(Date.now() - ms).toISOString();

export async function drivePage({ account, cdp, options, tell, until }) {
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
  const watchRejections = () =>
    evaluate(`(() => {
      window.__rejections = [];
      window.addEventListener("unhandledrejection", (event) => window.__rejections.push(String(event.reason)));
    })()`);
  await watchRejections();
  // As the person would with the app's menu, or by opening it again.
  const reload = async (story) => {
    await send("Page.reload");
    await delay(1_000);
    await until(
      () => evaluate(`Boolean(${card(story)})`).catch(() => false),
      30_000,
      "the board after a reload",
    );
    await watchRejections();
  };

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
  const initialize = async (runConfigurations = [web]) => {
    await api(`/projects/${project.id}/initialization/start`, "POST", {
      providerId: "anthropic",
      modelId: "claude-sonnet-5-5",
    }).catch(() => undefined);
    await api(`/projects/${project.id}/initialization/complete`, "POST", {
      previewManifest: manifest,
      runConfigurations,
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

  return {
    api,
    both,
    button,
    card,
    change,
    check,
    click,
    closeDrawer,
    drawer,
    evaluate,
    expectText,
    failures: () => failures,
    initialize,
    key,
    listed,
    make,
    never,
    open,
    project,
    refreshSetup,
    reload,
    run,
    runtime,
    send,
    shot,
    show,
    showView,
    shows,
    stateCall,
    text,
    theme,
    vps,
    watch,
    watched,
    worktree,
  };
}
