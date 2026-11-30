import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { configureAgentBrowserHome } from "../main/preview-runtime/agent-browser-cli.ts";
import { PreviewDevtoolsService } from "../main/preview-runtime/preview-devtools-service.ts";
import {
  findHeadlessChrome,
  HeadlessPreviewBrowser,
  startFailure,
} from "./headless-preview-browser.ts";

// The agent's browser on a Blame server, on a real headless Chrome: the
// page a preview serves, reached through the single-page CDP proxy, and
// read by agent-browser as the agent's preview tools read it.
const chrome = findHeadlessChrome();

test(
  "the agent reads a preview's page on the server's headless Chrome",
  { skip: !chrome && "no headless Chrome here" },
  async () => {
    const scratch = await realpath(
      await mkdtemp(join(tmpdir(), "blame-agent-browser-")),
    );
    const preview = createServer((_request, response) => {
      response.setHeader("content-type", "text/html");
      response.end(
        "<!doctype html><title>Shop</title><h1>Hello agent</h1><button>Buy</button>",
      );
    });
    await new Promise<void>((resolve) =>
      preview.listen(0, "127.0.0.1", resolve),
    );
    const url = `http://127.0.0.1:${(preview.address() as AddressInfo).port}/`;
    const browser = new HeadlessPreviewBrowser({
      profile: join(scratch, "profile"),
      // A Linux CI runner (Ubuntu 24.04) has no AppArmor profile for Chrome:
      // its sandbox is not what this test is about.
      sandbox: process.platform !== "linux",
    });
    configureAgentBrowserHome(join(scratch, "agent-browser"));
    const devtools = new PreviewDevtoolsService();
    try {
      assert.deepEqual(browser.availability(), { available: true });
      // Raw CDP through the proxy: one page, the preview's.
      const endpoint = await browser.openEndpoint("story-1", url);
      const socket = new WebSocket(endpoint.wsEndpoint);
      await new Promise((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
      });
      let next = 0;
      const send = (method: string, params: object = {}, sessionId?: string) =>
        new Promise<Record<string, unknown>>((resolve, reject) => {
          const id = ++next;
          const listener = (data: WebSocket.RawData) => {
            const message = JSON.parse(String(data));
            if (message.id !== id) return;
            socket.off("message", listener);
            if (message.error) reject(new Error(message.error.message));
            else resolve(message.result);
          };
          socket.on("message", listener);
          socket.send(
            JSON.stringify({
              id,
              method,
              params,
              ...(sessionId ? { sessionId } : {}),
            }),
          );
        });
      const { targetInfos } = (await send("Target.getTargets")) as {
        targetInfos: Array<{ targetId: string; type: string; url: string }>;
      };
      const pages = targetInfos.filter((target) => target.type === "page");
      assert.equal(pages.length, 1);
      const { sessionId } = (await send("Target.attachToTarget", {
        targetId: pages[0].targetId,
        flatten: true,
      })) as { sessionId: string };
      await new Promise((resolve) => setTimeout(resolve, 300));
      const title = (await send(
        "Runtime.evaluate",
        { expression: "document.title", returnByValue: true },
        sessionId,
      )) as { result: { value: string } };
      assert.equal(title.result.value, "Shop");
      const size = (await send(
        "Runtime.evaluate",
        { expression: "[innerWidth, innerHeight]", returnByValue: true },
        sessionId,
      )) as { result: { value: number[] } };
      assert.deepEqual(size.result.value, [1440, 900]);
      socket.close();
      await endpoint.close();

      // What the agent's take_snapshot tool returns.
      const snapshot = await devtools.call({
        arguments: { mode: "interactive" },
        currentUrl: url,
        openEndpoint: () => browser.openEndpoint("story-1", url),
        scope: "story-1",
        toolName: "take_snapshot",
        worktree: scratch,
      });
      const text = JSON.stringify(snapshot);
      assert.match(text, /Hello agent/);
      assert.match(text, /Buy/);
      assert.notEqual((snapshot as { isError?: boolean }).isError, true);
    } finally {
      await devtools.dispose().catch(() => undefined);
      await browser.close();
      preview.close();
      // Chrome, asked to stop, still writes to its profile for a moment.
      await rm(scratch, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    }
  },
);

test("without Chrome the agent's browser says what the server needs", async () => {
  const browser = new HeadlessPreviewBrowser({
    profile: "/nonexistent",
    executable: () => undefined,
  });
  const availability = browser.availability();
  assert.equal(availability.available, false);
  assert.match(
    (availability as { message: string }).message,
    /install chromium, or set BLAME_HEADLESS_CHROME/,
  );
});

test("a Chrome that does not start says why", () => {
  assert.match(
    startFailure(
      "[123:123:FATAL:zygote_host_impl_linux.cc(127)] No usable sandbox! If you are running on Ubuntu 23.10+ ...\n",
    ),
    /no usable sandbox here .* BLAME_HEADLESS_CHROME_NO_SANDBOX=1/,
  );
  assert.equal(
    startFailure("\nerror while loading shared libraries: libnss3.so\n"),
    "The agent's browser did not start: error while loading shared libraries: libnss3.so",
  );
  assert.equal(startFailure(""), "The agent's browser did not start.");
});
