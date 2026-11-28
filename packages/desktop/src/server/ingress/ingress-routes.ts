// The per-story addresses of a Blame server's ingress (docs: ~/Documents/
// Blame-server/DESIGN.md, tranche 4). Each preview endpoint of a story gets
// one DNS label under the ingress's suffix, `<service>--<story>--<project>`:
// a subdomain, never a path, so that each story's app keeps an origin of its
// own (cookies, storage, service workers), and one label only, so that a
// wildcard certificate covers them all. The table maps a hostname back to
// the endpoint's port on this computer's loopback, the only upstream it
// takes: the ingress is never a proxy to anywhere else.

import { createHash } from "node:crypto";

/**
 * Who may enter a route. Only its owner for now: the person who reached
 * the server through SSH. "authenticated" and "public" come with accounts on
 * a server and a public ingress (see ingress-config.ts).
 */
export type IngressSharing = "owner";

/** A preview endpoint as the server's bridge grant names it. */
export type IngressEndpoint = {
  routeId: string;
  sessionId: string;
  serviceId: string;
  endpointId: string;
  logicalPort: number;
  providerUrl: string;
};

export type IngressRoute = {
  routeId: string;
  /** The story's preview session. */
  sessionId: string;
  serviceId: string;
  endpointId: string;
  worktree: string;
  hostname: string;
  /** The port the app believes it runs on (`localhost:PORT`). */
  logicalPort: number;
  /** The endpoint's origin on this computer's loopback. */
  upstream: string;
  /** Bumped when the upstream changes: capabilities for the previous one stop working. */
  generation: number;
  sharing: IngressSharing;
};

const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
const maximumLabel = 63;

export class IngressRouteTable {
  private readonly suffix: string;
  private readonly byHostname = new Map<string, IngressRoute>();
  private readonly byId = new Map<string, IngressRoute>();

  constructor(suffix: string) {
    this.suffix = suffix.toLowerCase().replace(/^\.+|\.+$/g, "");
  }

  /**
   * A story's endpoints as its preview publishes them now. Its routes that
   * are not among them go. An endpoint whose upstream is not on loopback is
   * left out.
   */
  publish(input: {
    worktree: string;
    project: string;
    story: string;
    endpoints: IngressEndpoint[];
  }) {
    const kept = new Set<string>();
    const published: IngressRoute[] = [];
    for (const endpoint of input.endpoints) {
      const upstream = loopbackOrigin(endpoint.providerUrl);
      if (!upstream) continue;
      const previous = this.byId.get(endpoint.routeId);
      const hostname =
        previous?.worktree === input.worktree
          ? previous.hostname
          : this.freeHostname(
              ingressLabel({
                service: endpoint.serviceId,
                endpoint: endpoint.endpointId,
                story: input.story,
                project: input.project,
              }),
              endpoint.routeId,
            );
      const route: IngressRoute = {
        routeId: endpoint.routeId,
        sessionId: endpoint.sessionId,
        serviceId: endpoint.serviceId,
        endpointId: endpoint.endpointId,
        worktree: input.worktree,
        hostname,
        logicalPort: endpoint.logicalPort,
        upstream,
        generation:
          previous && previous.upstream !== upstream
            ? previous.generation + 1
            : (previous?.generation ?? 1),
        sharing: previous?.sharing ?? "owner",
      };
      if (previous && previous.hostname !== hostname)
        this.byHostname.delete(previous.hostname);
      this.byId.set(route.routeId, route);
      this.byHostname.set(route.hostname, route);
      kept.add(route.routeId);
      published.push(route);
    }
    for (const route of this.byId.values())
      if (route.worktree === input.worktree && !kept.has(route.routeId))
        this.delete(route);
    return published;
  }

  /** A story's routes go: its preview stopped, or its worktree was removed. */
  remove(worktree: string) {
    for (const route of [...this.byId.values()])
      if (route.worktree === worktree) this.delete(route);
  }

  /** The route a request's hostname names, if it is one of this ingress's. */
  resolve(hostname: string) {
    const name = hostname.toLowerCase().replace(/\.$/, "");
    if (!name.endsWith(`.${this.suffix}`)) return undefined;
    return this.byHostname.get(name);
  }

  get(routeId: string) {
    return this.byId.get(routeId);
  }

  list() {
    return [...this.byId.values()];
  }

  private delete(route: IngressRoute) {
    this.byId.delete(route.routeId);
    if (this.byHostname.get(route.hostname) === route)
      this.byHostname.delete(route.hostname);
  }

  // Two endpoints with the same label (an http and an https one of the same
  // service, say) are told apart by a short hash of their route.
  private freeHostname(label: string, routeId: string) {
    const taken = (name: string) => {
      const holder = this.byHostname.get(name);
      return holder !== undefined && holder.routeId !== routeId;
    };
    let hostname = `${label}.${this.suffix}`;
    if (taken(hostname))
      hostname = `${withHash(label, routeId)}.${this.suffix}`;
    return hostname;
  }
}

/**
 * The DNS label of a story's endpoint: lowercase letters, digits and
 * single hyphens in each part, `--` between them, at most 63 characters (a
 * longer one is cut and ends with a hash of the whole).
 */
export function ingressLabel(parts: {
  service: string;
  endpoint: string;
  story: string;
  project: string;
}) {
  const endpoint = slug(parts.endpoint);
  let service = slug(parts.service) || "app";
  if (endpoint && !["http", "https", "web", "default"].includes(endpoint))
    service = `${service}-${endpoint}`;
  // "xn--" starts a punycode label: browsers would read it as one.
  if (service === "xn") service = "xn-app";
  const label = [service, slug(parts.story), slug(parts.project)]
    .filter(Boolean)
    .join("--");
  return label.length <= maximumLabel ? label : withHash(label, label);
}

/** A worktree's story and project names, from its path (`…/<project>/story-<ref>-<slug>`). */
export function worktreeNames(worktree: string) {
  const parts = worktree.replace(/\/+$/, "").split("/");
  const story = (parts.at(-1) ?? "").replace(/^story-/, "");
  return { story, project: parts.at(-2) ?? "" };
}

function withHash(label: string, seed: string) {
  const hash = createHash("sha256").update(seed).digest("hex").slice(0, 8);
  const room = maximumLabel - hash.length - 1;
  return `${label.slice(0, room).replace(/-+$/, "")}-${hash}`;
}

function slug(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function loopbackOrigin(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (!loopbackHosts.has(url.hostname) || !url.port) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}
