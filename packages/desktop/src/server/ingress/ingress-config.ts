// The ingress's settings: the "ingress" key of the server's config file
// (~/.config/blame-server/config.json). The ingress is off unless enabled,
// and then listens on a Unix socket of the server's state folder (0600),
// reached through SSH only, its stories' hostnames under `localhost`, which
// browsers resolve to loopback by themselves.
//
// A public ingress (a domain of one's own, its wildcard certificate, a port)
// can be written down already: this version reads it, checks it and refuses
// to serve it. Serving stories on the internet needs what is not there yet:
// sharing levels beyond the owner, accounts on the server, rate limits, a
// security review.
//
//   {
//     "ingress": {
//       "enabled": true,
//       "public": {
//         "domain": "preview.example.com",
//         "certificate": "/etc/blame/wildcard.pem",
//         "key": "/etc/blame/wildcard-key.pem",
//         "port": 443
//       }
//     }
//   }

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { IngressSharing } from "./ingress-routes.ts";

export type PublicIngressConfig = {
  /** Stories are served at `<label>.<domain>`: its DNS has a wildcard record. */
  domain: string;
  /** A certificate for `*.<domain>`, and its key. */
  certificate: string;
  key: string;
  port: number;
};

export type IngressConfig = {
  enabled: boolean;
  socket: string;
  /** The hostnames' parent: `localhost`, or the public domain. */
  suffix: string;
  sharing: IngressSharing;
  public?: PublicIngressConfig;
};

/** Whether this version serves a public ingress: not yet. */
export const publicIngressAvailable = false;

const hostnamePattern =
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** The ingress's settings from the server's config file, with what is wrong in them. */
export function ingressConfig(
  configFile: string,
  stateDirectory: string,
): { config: IngressConfig; problems: string[] } {
  const config: IngressConfig = {
    enabled: false,
    socket: join(stateDirectory, "ingress.sock"),
    suffix: "localhost",
    sharing: "owner",
  };
  if (!existsSync(configFile)) return { config, problems: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(configFile, "utf8"));
  } catch (error) {
    return {
      config,
      problems: [`${configFile} is not JSON: ${(error as Error).message}`],
    };
  }
  return readIngress((raw as { ingress?: unknown })?.ingress, config);
}

export function readIngress(value: unknown, defaults: IngressConfig) {
  const config = { ...defaults };
  const problems: string[] = [];
  if (value === undefined) return { config, problems };
  if (!value || typeof value !== "object" || Array.isArray(value))
    return { config, problems: ['"ingress" must be an object.'] };
  const input = value as Record<string, unknown>;
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== "boolean")
      problems.push('"ingress.enabled" must be true or false.');
    else config.enabled = input.enabled;
  }
  if (input.sharing !== undefined && input.sharing !== "owner")
    problems.push(
      '"ingress.sharing" can only be "owner": stories are shared with their owner alone for now.',
    );
  if (input.public !== undefined) {
    const read = readPublic(input.public);
    problems.push(...read.problems);
    if (read.config) {
      config.public = read.config;
      config.suffix = read.config.domain;
    }
  }
  return { config, problems };
}

function readPublic(value: unknown) {
  const problems: string[] = [];
  if (!value || typeof value !== "object" || Array.isArray(value))
    return { problems: ['"ingress.public" must be an object.'] };
  const input = value as Record<string, unknown>;
  const domain =
    typeof input.domain === "string"
      ? input.domain.toLowerCase().replace(/^\*?\.|\.$/g, "")
      : "";
  if (!hostnamePattern.test(domain))
    problems.push('"ingress.public.domain" must be a domain name.');
  for (const name of ["certificate", "key"] as const)
    if (typeof input[name] !== "string" || !input[name])
      problems.push(`"ingress.public.${name}" must be a file's path.`);
    else if (!existsSync(input[name]))
      problems.push(`"ingress.public.${name}": ${input[name]} does not exist.`);
  const port = input.port ?? 443;
  if (
    !Number.isSafeInteger(port) ||
    (port as number) < 1 ||
    (port as number) > 65_535
  )
    problems.push('"ingress.public.port" must be a port number.');
  if (problems.length) return { problems };
  return {
    problems,
    config: {
      domain,
      certificate: input.certificate as string,
      key: input.key as string,
      port: port as number,
    },
  };
}

/**
 * Why the ingress does not start with these settings, if it does not: off,
 * wrong, or public, which this version refuses.
 */
export function ingressRefusal(config: IngressConfig, problems: string[]) {
  if (!config.enabled)
    return 'the ingress is off ("ingress.enabled" in the server\'s config)';
  if (problems.length) return problems.join(" ");
  if (config.public && !publicIngressAvailable)
    return `a public ingress (${config.public.domain}) is not available in this version: remove "ingress.public" to serve stories through SSH`;
  return undefined;
}
