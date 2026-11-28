// The ingress's HTTP and WebSocket proxy: a request names a story's route by
// its hostname (`<service>--<story>--<project>.<suffix>`), or by the
// `x-blame-ingress-route` header for the app's preview bridge, which keeps
// the logical `localhost:PORT` origin. It enters with a capability
// (`x-blame-ingress-capability`, the bridge's) or with the cookie a browser
// got by opening the route once (`/__blame/open#<capability>`). It reaches
// the endpoint on loopback as `localhost:<logicalPort>`, the host the app
// believes it runs on: its own host checks, CSRF origins and redirects stay
// coherent, and its redirects come back with the story's address.

import { randomBytes } from "node:crypto";
import {
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as netConnect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { pipeline } from "node:stream/promises";
import { connect as tlsConnect } from "node:tls";
import type { IngressKeys } from "./ingress-capability.ts";
import type { IngressRoute, IngressRouteTable } from "./ingress-routes.ts";
import type { IngressSessions } from "./ingress-session.ts";

export type IngressProxyOptions = {
  routes: IngressRouteTable;
  keys: IngressKeys;
  sessions: IngressSessions;
  /** "https" behind TLS; "http" through an SSH forward. */
  scheme: "http" | "https";
  log?: (line: string) => void;
};

const routeHeader = "x-blame-ingress-route";
const capabilityHeader = "x-blame-ingress-capability";
const openPath = "/__blame/open";
const maximumOpenBody = 8 * 1024;
const upstreamTimeoutMs = 10 * 60_000;
const hopByHop = new Set([
  "connection",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

class Refusal extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** The address a browser opens to enter a route: the handoff page, the capability in its fragment. */
export function ingressOpenUrl(input: {
  scheme: "http" | "https";
  hostname: string;
  port?: number;
  token: string;
  next?: string;
}) {
  const url = new URL(`${input.scheme}://${input.hostname}${openPath}`);
  if (input.port) url.port = String(input.port);
  if (input.next) url.searchParams.set("next", input.next);
  url.hash = input.token;
  return url.toString();
}

/** Who may enter a route: its owner only, for now (see IngressSharing). */
export function mayEnter(route: IngressRoute, subject: string | null) {
  return route.sharing === "owner" && subject === "owner";
}

export class IngressProxy {
  private readonly options: IngressProxyOptions;

  constructor(options: IngressProxyOptions) {
    this.options = options;
  }

  async handle(request: IncomingMessage, response: ServerResponse) {
    try {
      const target = requestTarget(request.url);
      const { route, byHeader } = this.route(request);
      if (target.pathname === openPath && !byHeader)
        return await this.open(request, response, route);
      if (!mayEnter(route, this.subject(request, route, byHeader)))
        throw new Refusal(
          401,
          "unauthorized",
          "Open this story's preview from Blame.",
        );
      await this.forward(request, response, route, target.path);
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal.status >= 500)
        this.options.log?.(`ingress: ${refusal.code}: ${String(error)}`);
      if (response.headersSent) response.destroy();
      else
        response
          .writeHead(refusal.status, {
            "cache-control": "no-store",
            "content-type": "text/plain; charset=utf-8",
            "x-blame-ingress-error": refusal.code,
          })
          .end(refusal.message);
    }
  }

  upgrade(request: IncomingMessage, client: Duplex, head: Buffer) {
    let upstream: Socket | undefined;
    const close = () => {
      upstream?.destroy();
      client.destroy();
    };
    try {
      const target = requestTarget(request.url);
      const { route, byHeader } = this.route(request);
      if (request.headers.upgrade?.toLowerCase() !== "websocket")
        throw new Refusal(400, "not-websocket", "Only WebSocket upgrades.");
      if (!mayEnter(route, this.subject(request, route, byHeader)))
        throw new Refusal(401, "unauthorized", "Unauthorized");
      const origin = new URL(route.upstream);
      const host = origin.hostname.replace(/^\[|\]$/g, "");
      const port = Number(origin.port);
      const socket: Socket =
        origin.protocol === "https:"
          ? tlsConnect({ host, port, rejectUnauthorized: false })
          : netConnect({ host, port });
      upstream = socket;
      socket.setTimeout(upstreamTimeoutMs, close);
      socket.once(
        origin.protocol === "https:" ? "secureConnect" : "connect",
        () => {
          const headers = {
            ...this.upstreamHeaders(request, route),
            connection: "Upgrade",
            upgrade: request.headers.upgrade ?? "websocket",
          };
          const lines = [`GET ${target.path} HTTP/1.1`];
          for (const [name, value] of Object.entries(headers))
            for (const item of Array.isArray(value) ? value : [value])
              if (item !== undefined) lines.push(`${name}: ${item}`);
          socket.write(`${lines.join("\r\n")}\r\n\r\n`);
          if (head.length) socket.write(head);
          client.pipe(socket).pipe(client);
        },
      );
      socket.once("error", close);
      client.once("error", close);
      client.once("close", close);
    } catch (error) {
      const refusal = refusalOf(error);
      client.end(
        `HTTP/1.1 ${refusal.status} ${refusal.code}\r\nconnection: close\r\nx-blame-ingress-error: ${refusal.code}\r\n\r\n`,
      );
    }
  }

  // A hostname of this ingress; or, for the preview bridge, a route header
  // that only a capability opens.
  private route(request: IncomingMessage) {
    const hostname = (request.headers.host ?? "").replace(/:\d+$/, "");
    const named = this.options.routes.resolve(hostname);
    if (named) return { route: named, byHeader: false };
    const routeId = request.headers[routeHeader];
    const byHeader =
      typeof routeId === "string"
        ? this.options.routes.get(routeId)
        : undefined;
    if (byHeader) return { route: byHeader, byHeader: true };
    throw new Refusal(
      404,
      "route-unknown",
      "No story's preview has this address.",
    );
  }

  private subject(
    request: IncomingMessage,
    route: IngressRoute,
    byHeader: boolean,
  ) {
    const token = request.headers[capabilityHeader];
    if (typeof token === "string")
      return this.options.keys.verify(token, route)?.sub ?? null;
    return byHeader
      ? null
      : this.options.sessions.authenticate(request.headers, route);
  }

  // GET: the handoff page, which posts the fragment's capability (never
  // sent to a server, so never in a log). POST: the capability is spent
  // and the browser gets the route's cookie.
  private async open(
    request: IncomingMessage,
    response: ServerResponse,
    route: IngressRoute,
  ) {
    if (request.method === "GET" || request.method === "HEAD") {
      const nonce = randomBytes(16).toString("base64");
      response
        .writeHead(200, {
          "cache-control": "no-store",
          "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'self'`,
          "content-type": "text/html; charset=utf-8",
          "referrer-policy": "no-referrer",
        })
        .end(request.method === "HEAD" ? undefined : handoffPage(nonce));
      return;
    }
    if (request.method !== "POST")
      throw new Refusal(405, "method", "Open it with GET or POST.");
    const fields = await openFields(request);
    const claims = this.options.keys.verify(fields.ticket, route);
    if (
      !claims ||
      !mayEnter(route, claims.sub) ||
      !this.options.sessions.spend(claims.nonce, claims.exp)
    )
      throw new Refusal(
        401,
        "ticket",
        "This link was used already, or it expired. Open the story's preview from Blame again.",
      );
    response
      .writeHead(303, {
        "cache-control": "no-store",
        location: safeNext(fields.next),
        "set-cookie": this.options.sessions.issue(route, claims.sub),
      })
      .end();
  }

  private async forward(
    request: IncomingMessage,
    response: ServerResponse,
    route: IngressRoute,
    path: string,
  ) {
    const origin = new URL(route.upstream);
    const send = origin.protocol === "https:" ? httpsRequest : httpRequest;
    await new Promise<void>((resolve, reject) => {
      const outgoing = send(
        {
          host: origin.hostname.replace(/^\[|\]$/g, ""),
          port: Number(origin.port),
          method: request.method,
          path,
          headers: this.upstreamHeaders(request, route),
          // Loopback only: a development certificate is not a public one.
          rejectUnauthorized: false,
        },
        (answer) => {
          response.writeHead(
            answer.statusCode ?? 502,
            this.responseHeaders(answer.headers, route, request),
          );
          pipeline(answer, response).then(resolve, reject);
        },
      );
      outgoing.setTimeout(upstreamTimeoutMs, () =>
        outgoing.destroy(new Error("The preview took too long to answer.")),
      );
      outgoing.once("error", (error) =>
        reject(
          response.headersSent
            ? error
            : new Refusal(
                502,
                "upstream-unavailable",
                "This story's preview is not running.",
              ),
        ),
      );
      response.once("close", () => {
        if (!response.writableFinished) outgoing.destroy();
      });
      if (request.method === "GET" || request.method === "HEAD") outgoing.end();
      else pipeline(request, outgoing).catch(reject);
    });
  }

  private upstreamHeaders(request: IncomingMessage, route: IngressRoute) {
    const logical = `${new URL(route.upstream).protocol}//localhost:${route.logicalPort}`;
    const publicOrigin = this.publicOrigin(request);
    const headers: OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (value === undefined || hopByHop.has(name)) continue;
      if (name.startsWith("x-blame-")) continue;
      if (name === "cookie") {
        const kept = this.options.sessions.withoutOwnCookie(value);
        if (kept) headers.cookie = kept;
        continue;
      }
      if (
        (name === "origin" || name === "referer") &&
        typeof value === "string"
      )
        headers[name] = value.startsWith(publicOrigin)
          ? `${logical}${value.slice(publicOrigin.length)}`
          : value;
      else headers[name] = value;
    }
    headers.host = `localhost:${route.logicalPort}`;
    return headers;
  }

  private responseHeaders(
    headers: IncomingHttpHeaders,
    route: IngressRoute,
    request: IncomingMessage,
  ) {
    const result: OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(headers)) {
      if (value === undefined || hopByHop.has(name)) continue;
      if (name.startsWith("x-blame-")) continue;
      if (name === "location" && typeof value === "string")
        result.location = this.publicLocation(value, route, request);
      else if (name === "set-cookie")
        result[name] = (Array.isArray(value) ? value : [value])
          .filter((cookie) => !/^(__Host-)?blame_ingress=/.test(cookie))
          // A cookie of the story's hostname only, never of a parent domain.
          .map((cookie) => cookie.replace(/;\s*Domain=[^;]*/gi, ""));
      else result[name] = value;
    }
    return result;
  }

  // A redirect to the endpoint itself, by its loopback origin or by the
  // logical one, comes back with the story's address.
  private publicLocation(
    value: string,
    route: IngressRoute,
    request: IncomingMessage,
  ) {
    try {
      const location = new URL(value, route.upstream);
      const port = Number(
        location.port || (location.protocol === "https:" ? 443 : 80),
      );
      const own =
        location.origin === route.upstream ||
        (["localhost", "127.0.0.1", "[::1]"].includes(location.hostname) &&
          port === route.logicalPort);
      if (!own) return value;
      return `${this.publicOrigin(request)}${location.pathname}${location.search}${location.hash}`;
    } catch {
      return value;
    }
  }

  private publicOrigin(request: IncomingMessage) {
    return `${this.options.scheme}://${request.headers.host ?? "localhost"}`;
  }
}

function requestTarget(value: string | undefined) {
  if (
    !value ||
    value.length > 16_384 ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    /[\0\r\n\s]/.test(value)
  )
    throw new Refusal(400, "target", "Bad request");
  const base = new URL("http://ingress.invalid/");
  const url = new URL(value, base);
  if (url.origin !== base.origin)
    throw new Refusal(400, "target", "Bad request");
  return { pathname: url.pathname, path: `${url.pathname}${url.search}` };
}

async function openFields(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > maximumOpenBody)
      throw new Refusal(413, "too-large", "Request too large");
    chunks.push(chunk as Buffer);
  }
  const body = Buffer.concat(chunks).toString("utf8");
  const type = request.headers["content-type"]?.split(";")[0]?.trim();
  if (type === "application/json") {
    const parsed = JSON.parse(body) as { ticket?: unknown; next?: unknown };
    return {
      ticket: typeof parsed.ticket === "string" ? parsed.ticket : undefined,
      next: typeof parsed.next === "string" ? parsed.next : undefined,
    };
  }
  const form = new URLSearchParams(body);
  return {
    ticket: form.get("ticket") ?? undefined,
    next: form.get("next") ?? undefined,
  };
}

// Where the browser goes once in: a path of the story's own address.
function safeNext(value: string | undefined) {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return "/";
  try {
    return requestTarget(value).path;
  } catch {
    return "/";
  }
}

function refusalOf(error: unknown) {
  if (error instanceof Refusal) return error;
  if (error instanceof SyntaxError)
    return new Refusal(400, "bad-request", "Bad request");
  return new Refusal(502, "proxy-failed", "The preview could not be reached.");
}

function handoffPage(nonce: string) {
  return `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Opening the preview…</title>
<form method="post" action="${openPath}"><input type="hidden" name="ticket"><input type="hidden" name="next"></form>
<script nonce="${nonce}">
const ticket = decodeURIComponent(location.hash.slice(1));
const next = new URLSearchParams(location.search).get("next") || "/";
history.replaceState(null, "", location.pathname);
const form = document.forms[0];
form.elements.ticket.value = ticket;
form.elements.next.value = next;
if (ticket) form.submit();
else document.body.append("Open this story's preview from Blame.");
</script>
`;
}
