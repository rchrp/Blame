// The agent's browser on a Blame server: a headless Chrome the server starts
// on the first DevTools call, with one page per preview scope, driven by
// agent-browser through the same single-page CDP proxy the app gives it
// (preview-cdp-proxy.ts). It opens the local preview's own URL: it shares no
// cookies or sign-in with a person's preview in the app. Its debugging port
// is on loopback with the server's user only; agent-browser never reaches
// it, only the proxy's tokened endpoint.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import {
  startPreviewCdpProxy,
  type CdpDebuggee,
} from "../main/preview-browser/preview-cdp-proxy.ts";
import { previewNavigationPolicy } from "../main/preview-browser/preview-navigation-policy.ts";

const viewport = { height: 900, width: 1440 };
// A small server, or one busy with previews, can take its time for a
// first start of Chrome.
const startTimeoutMs = 60_000;

type Message = {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { message: string };
  sessionId?: string;
};

type Page = { targetId: string; url: string; title: string };

/** Why Chrome did not start, from what it said. */
export function startFailure(stderr: string) {
  if (/no usable sandbox/i.test(stderr))
    return "The agent's browser did not start: Chrome has no usable sandbox here (Ubuntu 24.04 restricts it without an AppArmor profile for Chrome). Give Chrome such a profile, or set BLAME_HEADLESS_CHROME_NO_SANDBOX=1 for the Blame server.";
  const said = stderr
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1);
  return `The agent's browser did not start${said ? `: ${said.slice(0, 300)}` : "."}`;
}

/** Where a headless Chrome is on this computer, if there is one. */
export function findHeadlessChrome(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string | undefined {
  const configured = env.BLAME_HEADLESS_CHROME?.trim();
  if (configured) return existsSync(configured) ? configured : undefined;
  // Puppeteer's chrome-headless-shell, the newest first.
  const shells = join(home, ".cache", "puppeteer", "chrome-headless-shell");
  const fromCache = existsSync(shells)
    ? readdirSync(shells)
        .sort()
        .reverse()
        .flatMap((version) =>
          readdirSync(join(shells, version)).map((folder) =>
            join(shells, version, folder, "chrome-headless-shell"),
          ),
        )
    : [];
  return [
    ...fromCache,
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].find((path) => existsSync(path));
}

export class HeadlessPreviewBrowser {
  private readonly profile: string;
  private readonly executable: () => string | undefined;
  private readonly sandbox: boolean;
  private browser:
    | Promise<{ child: ChildProcess; socket: WebSocket; version: Version }>
    | undefined;
  private readonly pages = new Map<string, Page>();
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  private readonly listeners = new Set<(message: Message) => void>();

  constructor(options: {
    profile: string;
    executable?: () => string | undefined;
    /**
     * Chrome's own sandbox, on unless said otherwise (or
     * BLAME_HEADLESS_CHROME_NO_SANDBOX=1): a server that runs as root, or
     * an Ubuntu without an AppArmor profile for Chrome, has none to give it.
     */
    sandbox?: boolean;
  }) {
    this.profile = options.profile;
    this.executable = options.executable ?? (() => findHeadlessChrome());
    this.sandbox =
      options.sandbox ?? process.env.BLAME_HEADLESS_CHROME_NO_SANDBOX !== "1";
  }

  /** Whether this computer has a Chrome to run, and if not, what to do. */
  availability(): { available: true } | { available: false; message: string } {
    return this.executable()
      ? { available: true }
      : {
          available: false,
          message:
            "The agent's browser needs Chrome on this Blame server: install chromium, or set BLAME_HEADLESS_CHROME.",
        };
  }

  /** The scope's page, opened on `url` the first time or when it went elsewhere. */
  async page(scope: string, url: string) {
    const known = this.pages.get(scope);
    if (known && sameOrigin(known.url, url)) return known;
    if (known) await this.closePage(scope);
    // A window of its own: newer Chrome sizes only a new window, not a tab.
    const { targetId } = (await this.command("Target.createTarget", {
      url,
      newWindow: true,
      width: viewport.width,
      height: viewport.height,
    })) as { targetId: string };
    const page = { targetId, url, title: "" };
    this.pages.set(scope, page);
    return page;
  }

  /** A fresh CDP proxy on the scope's page, for agent-browser. */
  async openEndpoint(scope: string, url: string, previewOrigin?: string) {
    const page = await this.page(scope, url);
    const proxy = await startPreviewCdpProxy(
      await this.debuggee(page),
      previewNavigationPolicy(previewOrigin ?? new URL(url).origin),
    );
    return { ...proxy, pageUrl: () => page.url, viewport };
  }

  async closePage(scope: string) {
    const page = this.pages.get(scope);
    this.pages.delete(scope);
    if (page)
      await this.command("Target.closeTarget", {
        targetId: page.targetId,
      }).catch(() => undefined);
  }

  async close() {
    const browser = await this.browser?.catch(() => undefined);
    this.browser = undefined;
    this.pages.clear();
    if (!browser) return;
    browser.socket.close();
    browser.child.kill("SIGTERM");
  }

  private async debuggee(page: Page): Promise<CdpDebuggee> {
    const { version } = await this.started();
    let session: string | undefined;
    const children = new Set<string>();
    const detachListeners = new Set<() => void>();
    const messageListeners = new Set<
      (method: string, params: unknown, sessionId?: string) => void
    >();
    const route = (message: Message) => {
      if (!message.method) return;
      if (message.method === "Target.targetInfoChanged") {
        const info = message.params?.targetInfo as
          { targetId: string; url: string; title: string } | undefined;
        if (info?.targetId === page.targetId)
          Object.assign(page, { url: info.url, title: info.title });
        return;
      }
      if (message.method === "Target.detachedFromTarget") {
        const detached = message.params?.sessionId as string | undefined;
        if (detached === session) {
          session = undefined;
          for (const listener of detachListeners) listener();
          return;
        }
        if (detached) children.delete(detached);
      }
      if (
        message.method === "Target.attachedToTarget" &&
        message.sessionId === session
      )
        children.add(String(message.params?.sessionId ?? ""));
      if (message.sessionId === session)
        for (const listener of messageListeners)
          listener(message.method, message.params ?? {}, undefined);
      else if (message.sessionId && children.has(message.sessionId))
        for (const listener of messageListeners)
          listener(message.method, message.params ?? {}, message.sessionId);
    };
    this.listeners.add(route);
    const baseline = () =>
      this.command(
        "Emulation.setDeviceMetricsOverride",
        { deviceScaleFactor: 1, mobile: false, ...viewport },
        session,
      );
    return {
      attach: async () => {
        const attached = (await this.command("Target.attachToTarget", {
          targetId: page.targetId,
          flatten: true,
        })) as { sessionId: string };
        session = attached.sessionId;
        await baseline();
        return { targetId: page.targetId };
      },
      detach: () => {
        const leaving = session;
        session = undefined;
        this.listeners.delete(route);
        if (leaving)
          void this.command("Target.detachFromTarget", {
            sessionId: leaving,
          }).catch(() => undefined);
      },
      onDetach: (listener) => {
        detachListeners.add(listener);
        return () => detachListeners.delete(listener);
      },
      onMessage: (listener) => {
        messageListeners.add(listener);
        return () => messageListeners.delete(listener);
      },
      sendCommand: (method, params, sessionId) => {
        if (!session) return Promise.reject(new Error("Target closed"));
        // Clearing the emulation puts the page's own size back.
        if (method === "Emulation.clearDeviceMetricsOverride" && !sessionId)
          return baseline();
        return this.command(method, params, sessionId ?? session);
      },
      title: () => page.title,
      url: () => page.url,
      userAgent: () => version.userAgent,
      versions: {
        chrome: version.product.replace(/^[^/]*\//, ""),
        v8: version.jsVersion,
      },
    };
  }

  private command(
    method: string,
    params: Record<string, unknown> | undefined,
    sessionId?: string,
  ) {
    return this.started().then(
      ({ socket }) =>
        new Promise<unknown>((resolve, reject) => {
          const id = this.nextId++;
          this.pending.set(id, { resolve, reject });
          socket.send(
            JSON.stringify({
              id,
              method,
              params: params ?? {},
              ...(sessionId ? { sessionId } : {}),
            }),
          );
        }),
    );
  }

  private started() {
    this.browser ??= this.start().catch((error: unknown) => {
      this.browser = undefined;
      throw error;
    });
    return this.browser;
  }

  private async start() {
    const executable = this.executable();
    if (!executable)
      throw new Error((this.availability() as { message: string }).message);
    await mkdir(this.profile, { recursive: true, mode: 0o700 });
    const activePort = join(this.profile, "DevToolsActivePort");
    await rm(activePort, { force: true });
    const child = spawn(
      executable,
      [
        "--headless=new",
        "--remote-debugging-address=127.0.0.1",
        "--remote-debugging-port=0",
        `--user-data-dir=${this.profile}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        ...(this.sandbox ? [] : ["--no-sandbox"]),
        `--window-size=${viewport.width},${viewport.height}`,
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    // What Chrome says when it does not start.
    let stderr = "";
    child.stderr!.on("data", (chunk) => {
      stderr = `${stderr}${String(chunk)}`.slice(-4_000);
    });
    child.once("exit", () => {
      this.browser = undefined;
      this.pages.clear();
      for (const pending of this.pending.values())
        pending.reject(new Error("The agent's browser stopped."));
      this.pending.clear();
    });
    const deadline = Date.now() + startTimeoutMs;
    let endpoint: string | undefined;
    while (!endpoint) {
      // Chrome that finds no usable sandbox dies of a signal (SIGTRAP).
      if (
        Date.now() > deadline ||
        child.exitCode !== null ||
        child.signalCode !== null
      ) {
        child.kill("SIGKILL");
        throw new Error(startFailure(stderr));
      }
      const text = await readFile(activePort, "utf8").catch(() => "");
      const [port, path] = text.split("\n");
      if (port && path)
        endpoint = `ws://127.0.0.1:${port.trim()}${path.trim()}`;
      else await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const socket = new WebSocket(endpoint, {
      perMessageDeflate: false,
      maxPayload: 256 * 1024 * 1024,
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    socket.on("message", (data) => this.receive(String(data)));
    socket.once("close", () => child.kill("SIGTERM"));
    const send = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<unknown>((resolve, reject) => {
        const id = this.nextId++;
        this.pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    await send("Target.setDiscoverTargets", { discover: true });
    const version = (await send("Browser.getVersion")) as Version;
    return { child, socket, version };
  }

  private receive(text: string) {
    let message: Message;
    try {
      message = JSON.parse(text) as Message;
    } catch {
      return;
    }
    if (message.id !== undefined && !message.method) {
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) pending?.reject(new Error(message.error.message));
      else pending?.resolve(message.result);
      return;
    }
    for (const listener of this.listeners) listener(message);
  }
}

type Version = { product: string; jsVersion: string; userAgent: string };

function sameOrigin(left: string, right: string) {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
}
