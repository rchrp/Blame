// More scenarios of story-ux-drive.mjs: what comes late, twice or not at all
// (a server out of reach when the app opens, a run configuration chosen
// during a start, an API that restarts, two sends at once).
import { randomBytes } from "node:crypto";
import { admin, ago, delay, quoted, web } from "./story-ux-page.mjs";

const offline = "server:driveoffline";

/** With the app's own servers: before any scenario scripts them. */
export async function offlineServer({ until }, page) {
  const { both, card, change, check, drawer, evaluate, expectText, make } = page;
  const { never, open, run, shot, stateCall, text, watch, watched, worktree } = page;
  await run("offline-server", async () => {
    // What is asked of it waits for its link, then fails.
    const lost = { delay: 3_000, error: "The Blame server is not reachable.", errorName: "ServerCallError" };
    worktree("/drive/offline", Object.fromEntries([stateCall, "list-project-services", "read-file", "git-diff-from"].map((name) => [name, lost])));
    let servers = [];
    const server = () => servers.find(({ runnerId }) => runnerId === offline);
    await until(
      async () => {
        servers = await evaluate("window.blame.storyServers.list()");
        return server()?.state === "unreachable";
      },
      20_000,
      "the real server's link",
    ).catch((error) => {
      throw new Error(`${error.message}: ${JSON.stringify(servers)}`);
    });
    const { reason } = server();
    check("the app says why its server is out of reach", /Connection refused/.test(reason), reason);
    const queued = await make({ title: "Waits for its server", status: "ready", runMode: "local-container", runnerId: offline });
    const away = "offline-vps is not connected";
    await expectText(`${away}: the story starts once it answers`, 5_000, card(queued));
    const review = await make(
      { title: "Reviewed on its server", status: "backlog" },
      { status: "in-review", worktree: "/drive/offline", workspaceMode: "local-container", runMode: "local-container", runnerId: offline, previewUrl: "http://127.0.0.1:9/" },
    );
    await expectText(away, 5_000, card(review));
    // Tried again meanwhile: nothing comes and goes.
    const said = [];
    for (let index = 0; index < 8; index += 1) {
      said.push(await text(card(queued)));
      await delay(700);
    }
    check("its next tries change nothing", said.every((each) => each.includes(away) && !each.includes("Connecting")));
    await watch();
    await open(review, "Preview");
    await expectText("The preview is back here once it answers", 5_000, drawer);
    await delay(2_000);
    const { seen } = await watched();
    // Nor the page it had another day.
    for (const guess of ["Loading the preview", "not started", "127.0.0.1:9"]) never(seen, guess);
    check("the page it had another day is not opened", !(await evaluate(`${drawer}.innerHTML.includes("127.0.0.1:9")`)));
    await both("45-server-offline-at-launch");
    await page.closeDrawer();
    await shot("46-board-server-offline-at-launch");
    await change(queued, { status: "backlog" });
  });
}

export async function edgeScenarios(drive, page) {
  const { account, calls, model, tell, until } = drive;
  const { api, button, card, change, check, click, closeDrawer, drawer } = page;
  const { evaluate, expectText, initialize, listed, make, never, open } = page;
  const { project, reload, run, runtime, send, shot, shows } = page;
  const { stateCall, text, vps, watch, watched, worktree } = page;
  const row = (story) => api(`/projects/user-stories/${story.id}`);
  const now = () => new Date().toISOString();
  const session = (story, state = {}, desired = {}) => ({
    id: `preview_${randomBytes(16).toString("hex")}`,
    userStoryId: story.id,
    ownerUserId: "1",
    profile: "vercel-compose",
    desired: { host: "suspended", services: "stopped", preview: "closed", agent: "idle", ...desired },
    state: { host: "suspended", engine: "stopped", preview: "closed", agent: "idle", sync: "agent", ...state },
    revision: 1,
    generation: 1,
    planHash: "plan",
    planVersion: 1,
    sourceRevision: "agent:abc",
    resourceSize: { vcpus: 4, memoryGb: 8 },
    lastActivityAt: now(),
    stateChangedAt: now(),
    createdAt: ago(3_600_000),
    usage: { activeSeconds: 100, estimatedCostUsd: 0, observedAt: now() },
  });
  const inReview = (title, path, fields) =>
    make({ title, status: "backlog" }, { status: "in-review", worktree: path, ...fields });
  const cloud = { runMode: "vercel-compose", workspaceMode: "cloud-mirror" };
  const local = { runMode: "local-container", workspaceMode: "local-container" };
  const sleeping = {
    [stateCall]: { error: "The story's cloud sandbox is asleep." },
    "read-file": { error: "The story's cloud sandbox is asleep." },
  };

  // A Local Container story, as its host starts it: in progress while its
  // run configuration is being chosen, its agent not there yet.
  await run("chosen-configuration", async () => {
    vps("connected");
    await initialize([web, admin]);
    tell({ runtimeReady: true });
    await evaluate(`localStorage.setItem("blame.ui.story-preview-auto-start", "true"), true`);
    // Another story's title may still be tried again meanwhile.
    const summary = `Show each visitor's name in the admin (${Date.now()}).`;
    const asked = () => model.requests.filter(({ about, kind }) => kind === "title" && about.includes(summary)).length;
    model.title = { delay: 3_500, text: "Show visitor names", configuration: "admin" };
    const story = await make({ title: "Untitled user story", summary, status: "backlog", runMode: "local-container" });
    const path = `/drive/chosen-${story.id}`;
    const running = runtime([web, admin], { desiredStatus: "running", lifecycle: { phase: "ready", status: "ready", since: ago(0) } });
    worktree(path, {
      [stateCall]: { value: runtime([]) },
      "list-project-services": { value: [] },
      "prepare-project-preview": { value: { prepared: true } },
      "control-project-preview": { value: running },
    });
    tell({ worktrees: { [`engine:storyEnqueue:${story.id}`]: { value: { ...(await row(story)), status: "ready" } } } });
    calls.length = 0;
    const made = (name) => calls.find((call) => call.name === name && call.path === path);
    await click(button("Send to Dev Agent", card(story)));
    await until(() => asked() > 0, 10_000, "the title to be asked for");
    const started = await api(`/projects/user-stories/${story.id}`, "PATCH", { ...local, status: "in-progress", worktree: path });
    const { initialization } = await api(`/projects/${project.id}/initialization`);
    tell({ event: { type: "story", projectId: project.id, storyId: story.id, story: started, started: { environment: initialization } } });
    await delay(1_500);
    check("its preview waits for its run configuration, its start does not", !made("prepare-project-preview") && (await row(story)).status === "in-progress");
    await until(() => made("prepare-project-preview"), 15_000, "its preview's preparation");
    check("its preview is prepared with the one chosen", made("prepare-project-preview").runConfigurationId === "admin", JSON.stringify(made("prepare-project-preview")));
    await until(() => made("control-project-preview"), 10_000, "its preview to start by itself").catch(() => undefined);
    check("and starts by itself with it", made("control-project-preview")?.configurationId === "admin", JSON.stringify(made("control-project-preview")));
    await until(async () => (await row(story)).runConfigurationId === "admin", 5_000, "its run configuration");
    check("it is saved while its title still waits", (await row(story)).title === "Untitled user story", (await row(story)).title);

    // Closed and opened again before its title could be saved.
    await reload(story);
    await change(story, { agentStatus: "Running" });
    await until(async () => (await row(story)).title === "Show visitor names", 10_000, "the title kept over a reload").catch(() => undefined);
    const kept = await row(story);
    check("its title, kept over a reload, is saved once its agent works", kept.title === "Show visitor names", kept.title);
    check("with its run configuration as it was, and nothing asked twice", kept.runConfigurationId === "admin" && asked() === 1, `${kept.runConfigurationId}, ${asked()} request(s)`);
    const left = () => evaluate(`localStorage.getItem("blame.queued-story-titles.v1") ?? ""`);
    await until(async () => !(await left()).includes(story.id), 3_000, "it to be let go").catch(() => undefined);
    check("nothing of it is left to save", !(await left()).includes(story.id), await left());
    await evaluate(`localStorage.removeItem("blame.ui.story-preview-auto-start"), true`);
    tell({ runtimeReady: false });
    await change(story, { status: "in-review", agentStatus: null });
  });

  await run("recovery", async () => {
    await initialize();
    // What opening Blame, then every 30 seconds, asks of each kind of story.
    worktree("/drive/kept-up", { "ensure-project-preview-url": { value: null } });
    worktree("/drive/asleep", sleeping);
    calls.length = 0;
    const fields = { previewUrl: "https://preview.example.test", runConfigurationId: "web" };
    await inReview("Sleeping sandbox", "/drive/asleep", { ...cloud, ...fields });
    const kept = await inReview("Kept up", "/drive/kept-up", { ...local, runConfigurationId: "web" });
    const recovered = (path) => calls.filter((call) => call.name === "ensure-project-preview-url" && call.path === path).length;
    await until(() => recovered("/drive/kept-up"), 10_000, "recovery");
    const first = recovered("/drive/kept-up");
    await reload(kept);
    await until(() => recovered("/drive/kept-up") > first, 15_000, "recovery once the app opens again");
    await evaluate(`document.dispatchEvent(new Event("visibilitychange")), true`);
    await delay(1_500);
    const asked = calls.filter(({ path }) => path === "/drive/asleep");
    check(
      "recovery asks nothing of a Cloud Sandbox story, and nothing else would wake it",
      !recovered("/drive/asleep") && asked.every(({ background }) => background),
      JSON.stringify(asked.map(({ background, name }) => `${name}${background ? " (background)" : ""}`)),
    );
    // Its agent, or any other story, changes: its machine is not asked again.
    const steady = recovered("/drive/kept-up");
    for (let index = 0; index < 6; index += 1) {
      await change(kept, { title: `Kept up ${index}` });
      await delay(250);
    }
    check("a story that changes does not ask its machine again", recovered("/drive/kept-up") - steady <= 1, `${recovered("/drive/kept-up") - steady} more for 6 changes`);
    await change(kept, { status: "backlog", worktree: null });
  });

  await run("cloud-restart", async () => {
    await initialize();
    worktree("/drive/restart", sleeping);
    const story = await inReview("API restarting", "/drive/restart", cloud);
    account.sessions.set(story.id, session(story));
    account.commands.length = 0;
    // It restarts as the drawer opens, and the person starts the preview.
    const restarting = async (_method, path) =>
      path.startsWith("/preview-sessions") ? { status: 503, body: { message: "Restarting" } } : undefined;
    account.intercept = restarting;
    await watch();
    await open(story, "Preview");
    await until(() => evaluate(`Boolean(${drawer}.querySelector("[data-runner-start]"))`), 5_000, "its Start button");
    await click(`${drawer}.querySelector("[data-runner-start]")`);
    check("a start it fails says so", (await shows("Blame can't reach the cloud", 12_000, drawer)) || (await shows("The cloud couldn't run the preview", 500, drawer)));
    await shot("57-cloud-api-restarting");
    account.intercept = async () => undefined;
    await expectText("The sandbox is asleep", 15_000, drawer);
    const { seen } = await watched();
    never(seen, "sandbox is gone");
    check("no other sandbox was made", !account.commands.length, JSON.stringify(account.commands));
    const asleep = await text(drawer);
    check("nothing of it is left once it answers", !/can't reach|couldn't run/.test(asleep));

    // One answer that fails changes nothing shown.
    let failed = 0;
    account.intercept = async (method, path) =>
      path.startsWith("/preview-sessions") && !failed++ ? restarting(method, path) : undefined;
    await watch();
    await open(story, "Preview");
    await delay(6_000);
    const once = await watched();
    account.intercept = async () => undefined;
    check("one answer failed", failed > 1, `${failed} requests`);
    never(once.seen, "Blame can't reach the cloud");

    // Its sandbox wakes and sleeps for its agent: its preview does nothing.
    await watch();
    await open(story, "Preview");
    await expectText("The sandbox is asleep", 8_000, drawer);
    account.set(story.id, session(story, { host: "resuming" }, { host: "active", agent: "running" }));
    await expectText("The preview is not started", 8_000, drawer);
    account.set(story.id, session(story, { host: "running", agent: "running" }, { host: "active", agent: "running" }));
    await delay(2_500);
    account.set(story.id, session(story, { host: "suspending" }));
    await expectText("The sandbox is asleep", 8_000, drawer);
    const agent = await watched();
    for (const wrong of ["Starting the preview", "Stopping the preview"]) never(agent.seen, wrong);
  });

  await run("clock", async () => {
    // This computer's clock is five minutes ahead of the API's.
    await initialize();
    worktree("/drive/clock", sleeping);
    const story = await inReview("Clock ahead", "/drive/clock", cloud);
    const began = Date.now();
    const usage = () => ({
      activeSeconds: 100 + Math.floor((Date.now() - began) / 1000),
      estimatedCostUsd: 0.02,
      observedAt: new Date(Date.now() - 300_000).toISOString(),
    });
    account.sessions.set(story.id, { ...session(story, { host: "running" }, { host: "active" }), usage: usage() });
    const tick = setInterval(() => (account.sessions.get(story.id).usage = usage()), 250);
    await open(story, "Preview");
    await expectText("1m 4", 8_000, `${drawer}?.querySelector('[role="timer"]')`);
    const read = [];
    for (let index = 0; index < 8; index += 1) {
      const [, minutes, seconds] = /(\d+)m (\d+)s/.exec(await text(`${drawer}?.querySelector('[role="timer"]')`)) ?? [];
      read.push([Number(minutes) * 60 + Number(seconds), 100 + (Date.now() - began) / 1000]);
      await delay(900);
    }
    clearInterval(tick);
    check(
      "the time is the API's, and goes on, whatever this computer's clock says",
      read.every(([shown, real], index) => Math.abs(shown - real) < 4 && (!index || shown >= read[index - 1][0])) && read.at(-1)[0] > read[0][0],
      read.map(([shown, real]) => `${shown} (${real.toFixed(1)})`).join(", "),
    );
  });

  await run("twice", async () => {
    // Sent from its card, slowly, then again from its drawer with changes.
    const story = await make({ title: "Sent twice", status: "backlog", runMode: "direct" });
    const sent = { ...(await row(story)), status: "backlog" };
    tell({ worktrees: { [`engine:storyEnqueue:${story.id}`]: { delay: 6_000, value: sent } } });
    await click(button("Send to Dev Agent", card(story)));
    await expectText("Joining the queue", 2_000, card(story));
    await open(story);
    const editor = `${drawer}.querySelector('[data-markdown-editor-input="true"][contenteditable="true"]')`;
    await click(editor);
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "End", code: "End", windowsVirtualKeyCode: 35, modifiers: 4 });
    await send("Input.insertText", { text: " And on the profile page." });
    await until(() => evaluate(`Boolean(${button("Send to Dev Agent", drawer)})`), 3_000, "its Send button");
    await click(button("Send to Dev Agent", drawer));
    await expectText("Your last changes weren't sent", 12_000, drawer);
    // Only its run configuration is being chosen: its title is its own.
    check("its own title stays in sight", !(await evaluate(`Boolean(document.querySelector(".user-story-title-cloud-active"))`)));
    check("its changes stay in its drawer", (await text(editor)).includes("And on the profile page."));
    check("and were not saved behind its agent's back", !(await row(story)).summary.includes("profile page"));
    await shot("58-sent-twice");
  });

  await run("unsent", async () => {
    // Its message fails minutes later, with another story open.
    const story = (await listed()).find(({ engineSessionId, status }) => status === "in-review" && engineSessionId);
    if (!story) return check("a Direct story is in review (run `direct` too)", false);
    const other = await make({ title: "Another story", status: "backlog" });
    tell({ worktrees: { [`engine:storySend:${story.id}`]: { delay: 4_000, error: "The story's cloud sandbox did not wake in time." } } });
    const composer = `[...${drawer}.querySelectorAll('[data-markdown-editor-input="true"][contenteditable="true"]')].at(-1)`;
    await open(story, "User Story");
    await click(composer);
    await send("Input.insertText", { text: "Make the names bold." });
    await until(() => evaluate(`Boolean(${button("Request Changes", drawer)}) || Boolean(${button("Send", drawer)})`), 3_000, "its send button");
    await click(`${button("Request Changes", drawer)} ?? ${button("Send", drawer)}`);
    await until(async () => !(await text(composer)).includes("Make the names bold."), 5_000, "its composer to empty");
    await open(other);
    const failure = `${story.title}: The story's cloud sandbox did not wake`;
    check("the failure names its story", await shows(failure, 10_000));
    check("nothing of it is in the other story", !(await text(drawer)).includes("Make the names bold."));
    // Its message lies over the board until it goes.
    await until(async () => !(await text()).includes(failure), 20_000, "its message to go");
    await open(story, "User Story");
    await delay(500);
    check("its text is back in its own story", (await text(composer)).includes("Make the names bold."), (await text(composer)).slice(0, 80));
    await shot("59-unsent-message-back");
    // Not left for the next scenarios.
    await evaluate(`Object.keys(localStorage).filter((key) => key.includes(${quoted(story.id)})).forEach((key) => localStorage.removeItem(key)), true`);
    await closeDrawer();
  });
}
