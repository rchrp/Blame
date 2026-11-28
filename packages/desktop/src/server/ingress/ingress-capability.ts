// Short capabilities to enter a story's route, in the format of the cloud's
// Preview Edge (packages/preview-edge, upstream-capability-signer.ts, and
// the sandbox gateway's preview-auth.ts that verifies it): a JWT signed with
// Ed25519, bound to the route and its generation, two minutes at most. The
// issuer and audience are the server's own, so that a token for one never
// opens the other. The server signs them for the clients attached to it,
// who reached it through SSH (its owner), and its ingress verifies them.
//
// The signer is written again here rather than imported: no workspace
// package shares it yet (the API has its own copy too).

import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IngressRoute } from "./ingress-routes.ts";

export type IngressCapabilityClaims = {
  iss: "blame-server";
  aud: "blame-server-ingress";
  /** Who it was signed for: "owner" until servers have accounts. */
  sub: string;
  sessionId: string;
  routeId: string;
  serviceId: string;
  endpointId: string;
  generation: number;
  iat: number;
  exp: number;
  nonce: string;
};

const issuer = "blame-server";
const audience = "blame-server-ingress";
const longestLifetime = 120;

/** The ingress's keys: its capability key pair and its cookie secret, in one 0600 file. */
export class IngressKeys {
  private readonly privateKey: KeyObject;
  private readonly publicKey: KeyObject;
  readonly sessionSecret: Buffer;

  constructor(input: { capabilityKeyPem: string; sessionSecret: Buffer }) {
    this.privateKey = createPrivateKey(input.capabilityKeyPem);
    if (this.privateKey.asymmetricKeyType !== "ed25519")
      throw new Error("The ingress's capability key must be Ed25519.");
    this.publicKey = createPublicKey(this.privateKey);
    if (input.sessionSecret.length < 32)
      throw new Error("The ingress's cookie secret is too short.");
    this.sessionSecret = input.sessionSecret;
  }

  /** The keys in `directory`, made the first time. */
  static load(directory: string) {
    const file = join(directory, "ingress-keys.json");
    if (!existsSync(file)) {
      const { privateKey } = generateKeyPairSync("ed25519");
      writeFileSync(
        file,
        `${JSON.stringify({
          capabilityKey: privateKey
            .export({ type: "pkcs8", format: "pem" })
            .toString(),
          sessionSecret: randomBytes(32).toString("base64"),
        })}\n`,
        { mode: 0o600, flag: "wx" },
      );
    }
    const saved = JSON.parse(readFileSync(file, "utf8")) as {
      capabilityKey: string;
      sessionSecret: string;
    };
    return new IngressKeys({
      capabilityKeyPem: saved.capabilityKey,
      sessionSecret: Buffer.from(saved.sessionSecret, "base64"),
    });
  }

  sign(route: IngressRoute, subject = "owner", ttlSeconds = 60) {
    const now = Math.floor(Date.now() / 1000);
    const claims: IngressCapabilityClaims = {
      iss: issuer,
      aud: audience,
      sub: subject,
      sessionId: route.sessionId,
      routeId: route.routeId,
      serviceId: route.serviceId,
      endpointId: route.endpointId,
      generation: route.generation,
      iat: now,
      exp: now + Math.min(longestLifetime, Math.max(5, ttlSeconds)),
      nonce: randomBytes(16).toString("base64url"),
    };
    const header = encode({ alg: "EdDSA", typ: "JWT" });
    const payload = encode(claims);
    const signature = sign(
      null,
      Buffer.from(`${header}.${payload}`),
      this.privateKey,
    ).toString("base64url");
    return {
      token: `${header}.${payload}.${signature}`,
      expiresAt: new Date(claims.exp * 1000).toISOString(),
    };
  }

  /** The claims of a capability for this route as it is now, or null. */
  verify(
    token: string | undefined,
    route: IngressRoute,
    now = Math.floor(Date.now() / 1000),
  ): IngressCapabilityClaims | null {
    try {
      if (!token || token.length > 4096) return null;
      const [header, payload, signature, extra] = token.split(".");
      if (!header || !payload || !signature || extra !== undefined) return null;
      const parsedHeader = decode(header) as { alg?: string; typ?: string };
      if (parsedHeader.alg !== "EdDSA" || parsedHeader.typ !== "JWT")
        return null;
      if (
        !verify(
          null,
          Buffer.from(`${header}.${payload}`),
          this.publicKey,
          Buffer.from(signature, "base64url"),
        )
      )
        return null;
      const claims = decode(payload) as IngressCapabilityClaims;
      if (
        claims.iss !== issuer ||
        claims.aud !== audience ||
        typeof claims.sub !== "string" ||
        !claims.sub ||
        claims.sessionId !== route.sessionId ||
        claims.routeId !== route.routeId ||
        claims.serviceId !== route.serviceId ||
        claims.endpointId !== route.endpointId ||
        claims.generation !== route.generation ||
        !Number.isSafeInteger(claims.exp) ||
        !Number.isSafeInteger(claims.iat) ||
        claims.exp <= now ||
        claims.iat > now + 5 ||
        claims.exp - claims.iat > longestLifetime ||
        typeof claims.nonce !== "string" ||
        claims.nonce.length < 16
      )
        return null;
      return claims;
    } catch {
      return null;
    }
  }
}

function encode(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function decode(value: string): unknown {
  return JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
}
