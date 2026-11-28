import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type Server,
} from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { IngressKeys } from "./ingress-capability.ts";
import { ingressConfig, ingressRefusal } from "./ingress-config.ts";
import { IngressProxy, ingressOpenUrl } from "./ingress-proxy.ts";
import {
  IngressRouteTable,
  ingressLabel,
  worktreeNames,
  type IngressEndpoint,
} from "./ingress-routes.ts";
import { IngressSessions } from "./ingress-session.ts";
import { startIngress } from "./server-ingress.ts";

const worktree =
  "/home/me/.local/share/blame/runtime/worktrees/express-api/story-CHK-1-preview-check";

function endpoint(overrides: Partial<IngressEndpoint> = {}): IngressEndpoint {
  return {
    routeId: "local:abc:web:http",
    sessionId: "local:abc",
    serviceId: "web",
    endpointId: "http",
    logicalPort: 3000,
    providerUrl: "http://127.0.0.1:38015/",
    ...overrides,
  };
}

test("a story's endpoint gets one DNS label, a subdomain and never a path", () => {
  assert.equal(
    ingressLabel({
      service: "web",
      endpoint: "http",
      ...worktreeNames(worktree),
    }),
    "web--chk-1-preview-check--express-api",
  );
  assert.equal(
    ingressLabel({
      service: "API_Server",
      endpoint: "admin",
      story: "Café--Crème",
      project: "My App",
    }),
    "api-server-admin--cafe-creme--my-app",
  );
  assert.equal(
    ingressLabel({ service: "xn", endpoint: "http", story: "s", project: "p" }),
    "xn-app--s--p",
  );
  const long = ingressLabel({
    service: "web",
    endpoint: "http",
    story: "STORY-42-".padEnd(80, "a"),
    project: "project",
  });
  assert.ok(long.length <= 63, long);
  assert.match(long, /^web--story-42-a+-[0-9a-f]{8}$/);
});

test("the route table takes loopback upstreams only, and bumps a route's generation when its upstream changes", () => {
  const table = new IngressRouteTable("localhost");
  const [route] = table.publish({
    worktree,
    ...worktreeNames(worktree),
    endpoints: [
      endpoint(),
      endpoint({
        routeId: "local:abc:db:http",
        serviceId: "db",
        providerUrl: "http://10.0.0.5:5432/",
      }),
    ],
  });
  assert.equal(table.list().length, 1);
  assert.equal(
    route.hostname,
    "web--chk-1-preview-check--express-api.localhost",
  );
  assert.equal(route.upstream, "http://127.0.0.1:38015");
  assert.equal(route.generation, 1);
  assert.equal(route.sharing, "owner");
  assert.equal(
    table.resolve("WEB--CHK-1-PREVIEW-CHECK--EXPRESS-API.localhost."),
    route,
  );
  assert.equal(
    table.resolve("web--chk-1-preview-check--express-api"),
    undefined,
  );

  const [moved] = table.publish({
    worktree,
    ...worktreeNames(worktree),
    endpoints: [endpoint({ providerUrl: "http://127.0.0.1:40000/" })],
  });
  assert.equal(moved.generation, 2);
  assert.equal(moved.hostname, route.hostname);

  // Two endpoints with the same label are told apart.
  const both = table.publish({
    worktree,
    ...worktreeNames(worktree),
    endpoints: [
      endpoint({ providerUrl: "http://127.0.0.1:40000/" }),
      endpoint({ routeId: "local:abc:web:https", endpointId: "https" }),
    ],
  });
  assert.equal(new Set(both.map((item) => item.hostname)).size, 2);

  // What the preview no longer publishes goes.
  table.publish({
    worktree,
    ...worktreeNames(worktree),
    endpoints: [endpoint({ providerUrl: "http://127.0.0.1:40000/" })],
  });
  assert.equal(table.list().length, 1);
  table.remove(worktree);
  assert.equal(table.list().length, 0);
});

test("a capability opens its route at its generation only, for a short while", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bi-"));
  try {
    const keys = IngressKeys.load(directory);
    assert.equal(
      statSync(join(directory, "ingress-keys.json")).mode & 0o777,
      0o600,
    );
    // The same keys when the server starts again.
    const again = IngressKeys.load(directory);
    const table = new IngressRouteTable("localhost");
    const [route] = table.publish({
      worktree,
      ...worktreeNames(worktree),
      endpoints: [endpoint()],
    });
    const { token } = keys.sign(route);
    assert.equal(again.verify(token, route)?.sub, "owner");

    const [other] = table.publish({
      worktree: `${worktree}-2`,
      project: "express-api",
      story: "CHK-2",
      endpoints: [
        endpoint({ routeId: "local:def:web:http", sessionId: "local:def" }),
      ],
    });
    assert.equal(keys.verify(token, other), null);
    assert.equal(keys.verify(token, { ...route, generation: 2 }), null);
    assert.equal(
      keys.verify(token, route, Math.floor(Date.now() / 1000) + 61),
      null,
    );
    const [header, payload, signature] = token.split(".");
    const forged = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(payload, "base64url").toString()),
        sub: "someone",
      }),
    ).toString("base64url");
    assert.equal(keys.verify(`${header}.${forged}.${signature}`, route), null);
    assert.equal(keys.verify("not.a.token", route), null);

    // A token of the cloud's Preview Edge, even signed by the same key, is not one.
    const { privateKey } = generateKeyPairSync("ed25519");
    const edgeKeys = new IngressKeys({
      capabilityKeyPem: privateKey
        .export({ type: "pkcs8", format: "pem" })
        .toString(),
      sessionSecret: Buffer.alloc(32, 1),
    });
    const now = Math.floor(Date.now() / 1000);
    const edgeHeader = Buffer.from(
      JSON.stringify({ alg: "EdDSA", typ: "JWT" }),
    ).toString("base64url");
    const edgePayload = Buffer.from(
      JSON.stringify({
        iss: "blame-preview-edge",
        aud: "blame-sandbox-gateway",
        sub: "owner",
        sessionId: route.sessionId,
        routeId: route.routeId,
        serviceId: route.serviceId,
        endpointId: route.endpointId,
        generation: route.generation,
        iat: now,
        exp: now + 30,
        nonce: "0123456789abcdefghij",
      }),
    ).toString("base64url");
    const edgeSignature = sign(
      null,
      Buffer.from(`${edgeHeader}.${edgePayload}`),
      privateKey,
    ).toString("base64url");
    assert.equal(
      edgeKeys.verify(`${edgeHeader}.${edgePayload}.${edgeSignature}`, route),
      null,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the ingress is off unless enabled, and refuses a public domain in this version", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bi-"));
  try {
    const file = join(directory, "config.json");
    const off = ingressConfig(file, directory);
    assert.equal(off.config.enabled, false);
    assert.match(ingressRefusal(off.config, off.problems) ?? "", /is off/);

    writeFileSync(file, JSON.stringify({ ingress: { enabled: true } }));
    const on = ingressConfig(file, directory);
    assert.equal(ingressRefusal(on.config, on.problems), undefined);
    assert.equal(on.config.socket, join(directory, "ingress.sock"));
    assert.equal(on.config.suffix, "localhost");

    writeFileSync(
      file,
      JSON.stringify({ ingress: { enabled: true, sharing: "public" } }),
    );
    const shared = ingressConfig(file, directory);
    assert.match(shared.problems.join(" "), /can only be "owner"/);

    writeFileSync(join(directory, "cert.pem"), "");
    writeFileSync(join(directory, "key.pem"), "");
    writeFileSync(
      file,
      JSON.stringify({
        ingress: {
          enabled: true,
          public: {
            domain: "*.Preview.Example.com",
            certificate: join(directory, "cert.pem"),
            key: join(directory, "key.pem"),
          },
        },
      }),
    );
    const open = ingressConfig(file, directory);
    assert.deepEqual(open.problems, []);
    assert.equal(open.config.public?.domain, "preview.example.com");
    assert.equal(open.config.public?.port, 443);
    assert.match(
      ingressRefusal(open.config, open.problems) ?? "",
      /public ingress \(preview\.example\.com\) is not available/,
    );

    writeFileSync(
      file,
      JSON.stringify({
        ingress: {
          enabled: true,
          public: { domain: "nope", certificate: "/missing" },
        },
      }),
    );
    const wrong = ingressConfig(file, directory);
    assert.equal(wrong.problems.length, 3, wrong.problems.join("\n"));
    writeFileSync(file, "{");
    assert.match(ingressConfig(file, directory).problems[0], /is not JSON/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

type Answer = { status: number; headers: IncomingHttpHeaders; body: string };

function call(
  target: { port?: number; socketPath?: string },
  host: string,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
) {
  return new Promise<Answer>((resolve, reject) => {
    const outgoing = httpRequest(
      {
        ...(target.socketPath
          ? { socketPath: target.socketPath }
          : { host: "127.0.0.1", port: target.port }),
        method: options.method ?? "GET",
        path,
        headers: { host, ...options.headers },
      },
      (answer) => {
        let body = "";
        answer.on("data", (chunk) => (body += chunk));
        answer.on("end", () =>
          resolve({
            status: answer.statusCode ?? 0,
            headers: answer.headers,
            body,
          }),
        );
      },
    );
    outgoing.once("error", reject);
    outgoing.end(options.body);
  });
}

function listening(server: Server) {
  return new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    }),
  );
}

// The story's app: it tells what it received, redirects to itself on its
// logical origin, sets a cookie for a parent domain, and echoes WebSockets.
async function storyApp() {
  const server = createServer((request, response) => {
    if (request.url === "/redirect") {
      response
        .writeHead(302, { location: "http://localhost:3000/landed?x=1" })
        .end();
      return;
    }
    if (request.url === "/cookie") {
      response
        .writeHead(200, {
          "set-cookie": [
            "app=1; Domain=localhost; Path=/",
            "blame_ingress=forged; Path=/",
          ],
        })
        .end("ok");
      return;
    }
    response.writeHead(200, {
      "content-type": "application/json",
      "x-blame-secret": "no",
    });
    response.end(
      JSON.stringify({
        path: request.url,
        host: request.headers.host,
        origin: request.headers.origin,
        cookie: request.headers.cookie,
        blame: Object.keys(request.headers).filter((name) =>
          name.startsWith("x-blame-"),
        ),
      }),
    );
  });
  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (socket, request) =>
    socket.on("message", (data) =>
      socket.send(`${request.headers.host} ${String(data)}`),
    ),
  );
  return { server, port: await listening(server) };
}

test("the proxy lets a story's owner in, through a capability or the cookie its link gives, and keeps the app on its logical origin", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bi-"));
  const app = await storyApp();
  const keys = IngressKeys.load(directory);
  const routes = new IngressRouteTable("localhost");
  const sessions = new IngressSessions(keys.sessionSecret, { secure: false });
  const proxy = new IngressProxy({ routes, keys, sessions, scheme: "http" });
  const ingress = createServer(
    (request, response) => void proxy.handle(request, response),
  );
  ingress.on("upgrade", (request, socket, head) =>
    proxy.upgrade(request, socket, head),
  );
  const port = await listening(ingress);
  try {
    const [route] = routes.publish({
      worktree,
      ...worktreeNames(worktree),
      endpoints: [endpoint({ providerUrl: `http://127.0.0.1:${app.port}/` })],
    });
    const host = `${route.hostname}:${port}`;
    const at = { port };

    const unknown = await call(
      at,
      `nothing--here--at-all.localhost:${port}`,
      "/",
    );
    assert.equal(unknown.status, 404);
    const stranger = await call(at, host, "/");
    assert.equal(stranger.status, 401);
    assert.equal(stranger.headers["x-blame-ingress-error"], "unauthorized");

    // The preview bridge: the route by header, a capability each time.
    const bridged = await call(at, "localhost:3000", "/page?q=1", {
      headers: {
        "x-blame-ingress-route": route.routeId,
        "x-blame-ingress-capability": keys.sign(route).token,
      },
    });
    assert.equal(bridged.status, 200);
    const seen = JSON.parse(bridged.body);
    assert.equal(seen.host, "localhost:3000");
    assert.equal(seen.path, "/page?q=1");
    assert.deepEqual(seen.blame, []);
    assert.equal(bridged.headers["x-blame-secret"], undefined);
    // By header, a cookie never opens a route.
    assert.equal(
      (
        await call(at, "localhost:3000", "/", {
          headers: { "x-blame-ingress-route": route.routeId },
        })
      ).status,
      401,
    );

    // A browser: the link's handoff page, then its capability spent once.
    const link = new URL(
      ingressOpenUrl({
        scheme: "http",
        hostname: route.hostname,
        port,
        token: keys.sign(route).token,
        next: "/page",
      }),
    );
    assert.equal(link.hostname, route.hostname);
    const page = await call(at, host, `${link.pathname}${link.search}`);
    assert.equal(page.status, 200);
    assert.match(
      String(page.headers["content-security-policy"]),
      /script-src 'nonce-/,
    );
    assert.ok(!page.body.includes(link.hash.slice(1)));
    const ticket = link.hash.slice(1);
    const opened = await call(at, host, "/__blame/open", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ticket, next: "/page" }).toString(),
    });
    assert.equal(opened.status, 303);
    assert.equal(opened.headers.location, "/page");
    const cookie = String(opened.headers["set-cookie"]?.[0]).split(";")[0];
    assert.match(cookie, /^blame_ingress=/);
    const again = await call(at, host, "/__blame/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket }),
    });
    assert.equal(again.status, 401);
    const away = await call(at, host, "/__blame/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ticket: keys.sign(route).token,
        next: "//evil.example/",
      }),
    });
    assert.equal(away.headers.location, "/");

    const inside = await call(at, host, "/page", {
      headers: { cookie: `theme=dark; ${cookie}`, origin: `http://${host}` },
    });
    assert.equal(inside.status, 200);
    const received = JSON.parse(inside.body);
    assert.equal(received.host, "localhost:3000");
    assert.equal(received.cookie, "theme=dark");
    assert.equal(received.origin, "http://localhost:3000");

    // Another story's hostname: the cookie is not its.
    const [other] = routes.publish({
      worktree: `${worktree}-2`,
      project: "express-api",
      story: "CHK-2",
      endpoints: [
        endpoint({
          routeId: "local:def:web:http",
          sessionId: "local:def",
          providerUrl: `http://127.0.0.1:${app.port}/`,
        }),
      ],
    });
    assert.equal(
      (
        await call(at, `${other.hostname}:${port}`, "/", {
          headers: { cookie },
        })
      ).status,
      401,
    );

    const redirect = await call(at, host, "/redirect", { headers: { cookie } });
    assert.equal(redirect.headers.location, `http://${host}/landed?x=1`);
    const cookies = await call(at, host, "/cookie", { headers: { cookie } });
    assert.deepEqual(cookies.headers["set-cookie"], ["app=1; Path=/"]);

    // A WebSocket (a dev server's hot reload) with the cookie.
    const socket = new WebSocket(`ws://127.0.0.1:${port}/hmr`, {
      headers: { host, cookie },
    });
    const echoed = await new Promise<string>((resolve, reject) => {
      socket.once("open", () => socket.send("ping"));
      socket.once("message", (data) => resolve(String(data)));
      socket.once("error", reject);
    });
    socket.close();
    assert.equal(echoed, "localhost:3000 ping");
    const refused = new WebSocket(`ws://127.0.0.1:${port}/hmr`, {
      headers: { host },
    });
    const status = await new Promise<number>((resolve) => {
      refused.once("unexpected-response", (_request, response) =>
        resolve(response.statusCode ?? 0),
      );
      refused.once("error", () => resolve(-1));
    });
    assert.equal(status, 401);

    // The preview stopped.
    await new Promise<void>((resolve) => {
      app.server.closeAllConnections();
      app.server.close(() => resolve());
    });
    const down = await call(at, host, "/", { headers: { cookie } });
    assert.equal(down.status, 502);
    assert.equal(down.headers["x-blame-ingress-error"], "upstream-unavailable");
  } finally {
    ingress.closeAllConnections();
    ingress.close();
    app.server.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("the server's ingress listens on its own socket and publishes a story's routes for its owner", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bi-"));
  const app = await storyApp();
  const socket = join(directory, "ingress.sock");
  const ingress = await startIngress({
    config: { enabled: true, socket, suffix: "localhost", sharing: "owner" },
    dataDirectory: directory,
    grant: async (path) => {
      if (path !== worktree)
        throw new Error("Local preview has no published endpoint");
      return {
        sessionId: "local:abc",
        endpointRevision: 1,
        integratedPreviewRequired: true,
        primaryRouteId: "local:abc:web:http",
        routes: [
          {
            routeId: "local:abc:web:http",
            serviceId: "web",
            endpointId: "http",
            logicalHost: "localhost",
            logicalPort: 3000,
            protocol: "http",
            providerUrl: `http://127.0.0.1:${app.port}/`,
            provider: "local",
            capabilityExpiresAt: new Date().toISOString(),
          },
        ],
      };
    },
    log: () => undefined,
  });
  try {
    assert.equal(statSync(socket).mode & 0o777, 0o600);
    const access = await ingress.access({ worktree });
    assert.equal(access.socket, socket);
    assert.equal(access.routes.length, 1);
    const [route] = access.routes;
    assert.equal(
      route.hostname,
      "web--chk-1-preview-check--express-api.localhost",
    );
    assert.equal(route.primary, true);
    const answer = await call({ socketPath: socket }, route.hostname, "/", {
      headers: { "x-blame-ingress-capability": route.token },
    });
    assert.equal(answer.status, 200);
    assert.equal(JSON.parse(answer.body).host, "localhost:3000");

    await assert.rejects(
      ingress.access({ worktree: "/elsewhere" }),
      /no published endpoint/,
    );
    await assert.rejects(ingress.access({}), /worktree is missing/);
    ingress.forget(worktree);
    assert.equal(
      (
        await call({ socketPath: socket }, route.hostname, "/", {
          headers: { "x-blame-ingress-capability": route.token },
        })
      ).status,
      404,
    );
  } finally {
    await ingress.close();
    app.server.close();
    assert.equal(existsSync(socket), false);
    await rm(directory, { recursive: true, force: true });
  }
});
