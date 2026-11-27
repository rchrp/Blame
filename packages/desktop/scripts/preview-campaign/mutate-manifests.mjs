// Breaks each fixture's accepted manifest the way a setup agent might, then
// checks that Blame's initialization rules refuse every broken copy: a
// dropped database, cache or worker (with its references pruned), a database
// host set to localhost, dropped migrations, renamed database settings,
// Prisma on a slim image. A mutation counts as blocked only when it is
// refused even on the last submission, which saves a setup with warnings.
// Legitimate variants (the project's own database, a hosted service) must
// still be accepted. No VM needed.
//
//   node scripts/preview-campaign/mutate-manifests.mjs [fixture ...]
import { homedir } from "node:os";
import { join } from "node:path";
import { fixtures, writeFixture } from "./fixtures.mjs";

// The built modules of the agent runtime (`pnpm --filter @blame/agent-runtime build`);
// AGENT_RUNTIME_DIST points at another build, to compare two versions of the rules.
const dist = process.env.AGENT_RUNTIME_DIST ? `${new URL(`file://${process.env.AGENT_RUNTIME_DIST.replace(/\/?$/, "/")}`).href}` : new URL("../../../agent-runtime/dist/", import.meta.url).href;
const { scanProjectForInitialization, parseProjectInitializationPayload } = await import(`${dist}project-initialization.js`);
const { parsePreviewManifest } = await import(`${dist}preview-manifest.js`);

const clone = (value) => structuredClone(value);
const tasks = (manifest) => [...manifest.setup, ...manifest.services];
const consumers = (manifest) => [...manifest.setup, ...manifest.services.filter(({ kind }) => kind !== "dependency")];
const urlHost = /^([a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]*@)?)([^:/?#\s]+)/i;
const namesHost = (value, host) => urlHost.exec(value)?.[2] === host || value === host;

/** Removes a service and every reference to it: what a coherent agent would leave. */
function dropService(fixture, id, { env = false } = {}) {
  const manifest = clone(fixture.manifest);
  manifest.services = manifest.services.filter((service) => service.id !== id);
  for (const task of tasks(manifest)) {
    if (task.dependsOn) task.dependsOn = task.dependsOn.filter((other) => other !== id);
    if (task.bindings) task.bindings = task.bindings.filter(({ source }) => source.service !== id);
    if (env)
      for (const [key, value] of Object.entries(task.environment ?? {}))
        if (namesHost(value, id)) delete task.environment[key];
  }
  manifest.probes = manifest.probes.filter(({ from, target }) => from !== id && target.service !== id);
  const runConfigurations = clone(fixture.runConfigurations).map((configuration) => ({
    ...configuration,
    services: configuration.services.filter((other) => other !== id),
  }));
  return { manifest, runConfigurations };
}

function localhostDatabase(fixture) {
  const manifest = clone(fixture.manifest);
  const ids = new Set(manifest.services.filter(({ kind }) => kind === "dependency").map(({ id }) => id));
  for (const task of consumers(manifest))
    for (const [key, value] of Object.entries(task.environment ?? {})) {
      const host = urlHost.exec(value)?.[2];
      if (host && ids.has(host)) task.environment[key] = value.replace(urlHost, "$1localhost");
      else if (ids.has(value)) task.environment[key] = "localhost";
    }
  return { manifest };
}

const migration = /migrat|db push|db:push/i;
function dropMigrations(fixture) {
  const manifest = clone(fixture.manifest);
  const removed = new Set(manifest.setup.filter(({ id, command }) => migration.test(`${id} ${command}`)).map(({ id }) => id));
  manifest.setup = manifest.setup.filter(({ id }) => !removed.has(id));
  for (const task of tasks(manifest)) if (task.dependsOn) task.dependsOn = task.dependsOn.filter((id) => !removed.has(id));
  return { manifest };
}

// The names agents get wrong: the right setting under another name.
const renames = { DATABASE_URL: "DB_URL", REDIS_URL: "REDIS_URI", REDIS_HOST: "REDIS_HOSTNAME", POSTGRES_HOST: "DB_HOST", DB_HOST: "DATABASE_HOST" };
function renameSetting(fixture, key) {
  const manifest = clone(fixture.manifest);
  for (const task of consumers(manifest))
    if (task.environment && key in task.environment) {
      task.environment[renames[key]] = task.environment[key];
      delete task.environment[key];
    }
  return { manifest };
}

function slimImage(fixture, variant) {
  const manifest = clone(fixture.manifest);
  for (const task of tasks(manifest))
    if (/^node:/.test(task.container.image ?? "")) task.container.image = `node:22-${variant}`;
  return { manifest };
}

function mutations(fixture) {
  const list = [];
  const usesPrisma = Object.values(fixture.files ?? {}).some((content) => /@prisma\/client|datasource db/.test(content)) || (fixture.install ?? []).some((name) => /prisma/.test(name));
  for (const service of fixture.manifest.services) {
    // A background worker has no endpoint; an API of kind worker is a backend.
    const worker = service.kind === "worker" && !service.endpoints.length;
    if (service.kind !== "dependency" && !worker) continue;
    const kind = worker ? "drop-worker" : "drop";
    list.push([`${kind}:${service.id}`, dropService(fixture, service.id)]);
    list.push([`${kind}+env:${service.id}`, dropService(fixture, service.id, { env: true })]);
  }
  list.push(["localhost-db", localhostDatabase(fixture)]);
  list.push(["drop-migrations", dropMigrations(fixture)]);
  const keys = new Set(consumers(fixture.manifest).flatMap((task) => Object.keys(task.environment ?? {})));
  for (const key of Object.keys(renames)) if (keys.has(key)) list.push([`rename:${key}`, renameSetting(fixture, key)]);
  if (usesPrisma) for (const variant of ["slim", "alpine"]) list.push([`prisma-${variant}`, slimImage(fixture, variant)]);
  const original = JSON.stringify(fixture.manifest);
  return list.filter(([, mutated]) => JSON.stringify(mutated.manifest) !== original);
}

// Setups that leave a service out on purpose and must stay accepted.
function controls(fixture) {
  const list = [];
  // The project's own database: Blame removes the database service and its
  // settings, and the agent starts no run configuration with it.
  const databases = fixture.manifest.services.filter(({ kind, container }) => kind === "dependency" && /postgres|mysql|mariadb|mongo/.test(container.image ?? "")).map(({ id }) => id);
  if (databases.length)
    list.push(["existing-database", {
      manifest: clone(fixture.manifest),
      runConfigurations: fixture.runConfigurations.map((configuration) => ({ ...configuration, services: configuration.services.filter((id) => !databases.includes(id)) })),
      preferences: { database: { mode: "existing" } },
    }]);
  return list;
}

function check(fixture, scan, mutated, acceptWarnings) {
  const submitted = { previewManifest: mutated.manifest, runConfigurations: mutated.runConfigurations ?? fixture.runConfigurations, cloudPreviewIgnore: [] };
  try {
    const parsed = parseProjectInitializationPayload(submitted, scan, mutated.preferences, { acceptWarnings });
    return { accepted: true, warnings: (parsed.previewManifest.risks ?? []).length - fixture.manifest.risks.length };
  } catch (error) {
    return { accepted: false, reason: String(error.message).replace(/\s+/g, " ") };
  }
}

const root = join(homedir(), ".blame-campaign", "validation");
const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(fixtures);
let seeded = 0, blocked = 0, warnedOnly = 0, controlFailures = 0, unloadable = 0;
for (const name of names) {
  const fixture = fixtures[name];
  if (!fixture) throw new Error(`unknown fixture ${name}`);
  const list = mutations(fixture);
  const checks = controls(fixture);
  if (!list.length && !checks.length) continue;
  const scan = await scanProjectForInitialization(await writeFixture(root, name));
  // Only mutations of a setup the rules accept say something about the rules.
  if (!check(fixture, scan, { manifest: fixture.manifest }, true).accepted) continue;
  for (const [label, mutated] of list) {
    seeded += 1;
    // A saved manifest is only parsed when it loads: a stricter rule must not break it.
    try {
      parsePreviewManifest(mutated.manifest);
    } catch {
      unloadable += 1;
    }
    const last = check(fixture, scan, mutated, true);
    if (!last.accepted) {
      blocked += 1;
      console.log(`blocked   ${name} ${label}: ${last.reason.slice(0, 220)}`);
      continue;
    }
    const first = check(fixture, scan, mutated, false);
    if (!first.accepted) warnedOnly += 1;
    console.log(`${first.accepted ? "ACCEPTED " : "WARNED   "} ${name} ${label}${first.accepted ? "" : `: ${first.reason.slice(0, 220)}`}`);
  }
  for (const [label, mutated] of checks) {
    const result = check(fixture, scan, mutated, false);
    if (!result.accepted) controlFailures += 1;
    console.log(`${result.accepted ? "control  " : "OVERBLOCK"} ${name} ${label}${result.accepted ? "" : `: ${result.reason.slice(0, 220)}`}`);
  }
}
const score = seeded ? Math.round((blocked / seeded) * 100) : 100;
console.log(`mutation score: ${blocked}/${seeded} blocked (${score}%), ${warnedOnly} only warned, ${seeded - blocked - warnedOnly} accepted silently; ${controlFailures} legitimate variant(s) refused; ${unloadable} mutated manifest(s) no longer load`);
process.exitCode = blocked === seeded && !controlFailures && !unloadable ? 0 : 1;
