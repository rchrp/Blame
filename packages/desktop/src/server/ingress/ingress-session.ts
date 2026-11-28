// What a browser carries once its owner opened a story's address: a cookie
// of that hostname alone (no Domain), signed by the server (HMAC), bound to
// the route and to whom it was signed for, as Preview Edge's own
// (preview-session-auth.ts). Over TLS it is a `__Host-` cookie, Secure;
// through an SSH forward on loopback it cannot be either. Opening spends a
// capability: its nonce stays spent until it expires.

import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import type { IngressRoute } from "./ingress-routes.ts";

type IngressCookie = {
  routeId: string;
  hostname: string;
  sub: string;
  exp: number;
};

const sessionSeconds = 8 * 60 * 60;

export class IngressSessions {
  readonly cookieName: string;
  private readonly secure: boolean;
  private readonly secret: Buffer;
  private readonly spent = new Map<string, number>();

  constructor(secret: Buffer, options: { secure: boolean }) {
    this.secret = secret;
    this.secure = options.secure;
    this.cookieName = options.secure ? "__Host-blame_ingress" : "blame_ingress";
  }

  /** The Set-Cookie of a session on this route's hostname. */
  issue(route: IngressRoute, sub: string, ttlSeconds = sessionSeconds) {
    const session: IngressCookie = {
      routeId: route.routeId,
      hostname: route.hostname,
      sub,
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    };
    const encoded = Buffer.from(JSON.stringify(session)).toString("base64url");
    return [
      `${this.cookieName}=${encoded}.${this.signature(encoded)}`,
      "Path=/",
      `Max-Age=${ttlSeconds}`,
      "HttpOnly",
      "SameSite=Lax",
      ...(this.secure ? ["Secure"] : []),
    ].join("; ");
  }

  /** Whom the request's cookie was signed for, if it holds one for this route. */
  authenticate(headers: IncomingHttpHeaders, route: IngressRoute) {
    try {
      const value = cookies(headers.cookie).get(this.cookieName);
      if (!value) return null;
      const [encoded, signature, extra] = value.split(".");
      if (!encoded || !signature || extra !== undefined) return null;
      if (!safeEqual(signature, this.signature(encoded))) return null;
      const session = JSON.parse(
        Buffer.from(encoded, "base64url").toString("utf8"),
      ) as IngressCookie;
      if (
        session.routeId !== route.routeId ||
        session.hostname !== route.hostname ||
        typeof session.sub !== "string" ||
        !session.sub ||
        !Number.isSafeInteger(session.exp) ||
        session.exp <= Math.floor(Date.now() / 1000)
      )
        return null;
      return session.sub;
    } catch {
      return null;
    }
  }

  /** Spends a capability's nonce: false when it was already. */
  spend(nonce: string, expiresAt: number) {
    const now = Math.floor(Date.now() / 1000);
    for (const [spent, until] of this.spent)
      if (until <= now) this.spent.delete(spent);
    if (this.spent.has(nonce)) return false;
    this.spent.set(nonce, expiresAt);
    return true;
  }

  /** The request's cookies for the upstream: without the ingress's own. */
  withoutOwnCookie(value: string | string[] | undefined) {
    const joined = Array.isArray(value) ? value.join("; ") : (value ?? "");
    return joined
      .split(";")
      .map((cookie) => cookie.trim())
      .filter(
        (cookie) =>
          cookie &&
          !cookie.startsWith(`${this.cookieName}=`) &&
          !cookie.startsWith("__Host-blame_ingress=") &&
          !cookie.startsWith("blame_ingress="),
      )
      .join("; ");
  }

  private signature(value: string) {
    return createHmac("sha256", this.secret).update(value).digest("base64url");
  }
}

function cookies(value: string | undefined) {
  const result = new Map<string, string>();
  for (const part of (value ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0) result.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  return result;
}

function safeEqual(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
