import {
  isEnvironmentTemplatePath,
  isSourceCodePath,
  isTestCodePath,
} from "./project-discovery.js";
import type { ProjectInitializationScan } from "./project-initialization-scan.js";
import {
  ignoredEvidence,
  packageName,
  runsIn,
} from "./project-preview-coverage.js";
import type {
  PreviewManifest,
  ProjectInitializationPreferences,
} from "./types.js";
import {
  packageDependencies,
  pythonDependency,
  workerIssues,
} from "./project-preview-workers.js";

// Checks that a container preview runs every service its app needs and
// wires them together: the databases, caches and queues the project's
// dependencies and env template show, the background workers it defines,
// the hosts its settings name and the connection settings its code reads.
// Each finding is blocking: a preview without them starts, then fails on
// the first page that needs them. A project whose env template points at a
// hosted service, or that keeps the project's own database, needs no
// container for it. Device targets run on the host and are not checked.

type Issue = {
  severity: "blocking" | "warning";
  rule: string;
  warning: string;
};

type Files = Array<[string, string]>;
type Task =
  PreviewManifest["setup"][number] | PreviewManifest["services"][number];
type DataKind = "database" | "redis" | "rabbitmq" | "broker";

export type ServiceCheckInput = {
  manifest: PreviewManifest;
  scan: ProjectInitializationScan;
  /** The scan's files inside the manifest's project scopes. */
  files: Files;
  preferences?: ProjectInitializationPreferences;
};

export function serviceCoverageIssues(input: ServiceCheckInput): Issue[] {
  if (!runsProjectCode(input.manifest)) return [];
  const files = input.files.filter(
    ([path]) =>
      !ignoredEvidence(path) &&
      !isTestCodePath(path) &&
      usedDirectory(input.manifest, input.scan, dirname(path)),
  );
  return [
    ...dataServiceIssues(input, files),
    ...hostIssues(input.manifest),
    ...workerIssues(input.manifest, files),
    ...connectionSettingIssues(input, files),
  ];
}

/** Whether the manifest runs the project in containers, not only on the host. */
export function runsProjectCode(manifest: PreviewManifest) {
  return manifest.services.some(({ kind }) => kind !== "dependency");
}

const kindLabels: Record<DataKind, string> = {
  database: "a database",
  redis: "Redis",
  rabbitmq: "RabbitMQ",
  broker: "a Celery broker (Redis or RabbitMQ)",
};

const kindImages: Record<Exclude<DataKind, "broker">, RegExp> = {
  database:
    /(?:^|\/)[\w.-]*(?:postgres|postgis|pgvector|timescale|mysql|mariadb|percona|mongo|mssql|cockroach|yugabyte)[\w.-]*(?::|@|$)/,
  redis: /(?:^|\/)[\w.-]*(?:redis|valkey|keydb|dragonfly)[\w.-]*(?::|@|$)/,
  rabbitmq: /(?:^|\/)[\w.-]*rabbitmq[\w.-]*(?::|@|$)/,
};

const kindExamples: Record<DataKind, string> = {
  database: "postgres:17-bookworm or mysql:8.4",
  redis: "redis:7-bookworm",
  rabbitmq: "rabbitmq:4-management",
  broker: "redis:7-bookworm",
};

function declares(manifest: PreviewManifest, kind: DataKind): boolean {
  if (kind === "broker")
    return declares(manifest, "redis") || declares(manifest, "rabbitmq");
  return manifest.services.some(({ container }) =>
    kindImages[kind].test(container.image ?? ""),
  );
}

// --- Databases, caches and queues ---------------------------------------

type Evidence = Map<DataKind, string[]>;

function dataServiceIssues(input: ServiceCheckInput, files: Files): Issue[] {
  const mode = input.preferences?.database?.mode;
  // The project's own database: Blame passes the developer's settings for
  // every database, cache and queue, with localhost renamed for containers.
  if (mode === "existing") return [];
  const { evidence, hosted } = dataEvidence(files);
  // A Redis or RabbitMQ the project names already is Celery's broker.
  if (evidence.has("redis") || evidence.has("rabbitmq"))
    evidence.delete("broker");
  for (const kind of manifestHostedKinds(input.manifest)) hosted.add(kind);
  const issues: Issue[] = [];
  for (const [kind, found] of evidence) {
    if (declares(input.manifest, kind)) continue;
    // An isolated database was asked for: a hosted one is not a way out.
    const hostedAllowed = !(kind === "database" && mode === "compose");
    if (
      hostedAllowed &&
      (hosted.has(kind) ||
        (kind === "broker" && (hosted.has("redis") || hosted.has("rabbitmq"))))
    )
      continue;
    issues.push({
      severity: "blocking",
      rule: `must declare a dependency service for ${kindLabels[kind]}, which the app uses (${[...new Set(found)].slice(0, 3).join(", ")}): use the engine's official image (such as ${kindExamples[kind]}), name it in the settings of every service and setup task that connects, and add it to their dependsOn${hostedAllowed ? ". Leave it out only when the project's env template points at a hosted service with a remote host name" : ""}`,
      warning: `The preview has no ${kindLabels[kind].replace(/^a /, "")} although the app uses one.`,
    });
  }
  return issues;
}

// Dependencies that only reach a hosted service over its HTTP API, such as
// @neondatabase/serverless or @upstash/redis, need no container and are not
// listed here.
const nodeDrivers: Array<[RegExp, DataKind]> = [
  [
    /^(?:pg|postgres|pg-promise|mysql|mysql2|mariadb|mongodb|mongoose|tedious|oracledb)$/,
    "database",
  ],
  [
    /^(?:ioredis|redis|bullmq|bull|bee-queue|connect-redis|@socket\.io\/redis-adapter)$/,
    "redis",
  ],
  [/^(?:amqplib|amqp-connection-manager)$/, "rabbitmq"],
];

const pythonDrivers: Array<[string[], DataKind]> = [
  [
    [
      "psycopg",
      "psycopg2",
      "psycopg2-binary",
      "psycopg-binary",
      "asyncpg",
      "pg8000",
      "mysqlclient",
      "pymysql",
      "aiomysql",
      "mysql-connector-python",
      "pymongo",
      "motor",
      "mongoengine",
    ],
    "database",
  ],
  [["redis", "hiredis", "django-redis", "rq", "aioredis", "arq"], "redis"],
  [["pika", "aio-pika"], "rabbitmq"],
  [["celery"], "broker"],
];

const otherDrivers: Array<[RegExp, RegExp, DataKind]> = [
  [
    /(?:^|\/)Gemfile$/,
    /^\s*gem\s+["'](?:pg|mysql2|trilogy|mongoid)["']/m,
    "database",
  ],
  [
    /(?:^|\/)Gemfile$/,
    /^\s*gem\s+["'](?:redis|sidekiq|resque|kredis)["']/m,
    "redis",
  ],
  [/(?:^|\/)Gemfile$/, /^\s*gem\s+["'](?:bunny|sneakers)["']/m, "rabbitmq"],
  [
    /(?:^|\/)go\.mod$/,
    /\b(?:github\.com\/lib\/pq|github\.com\/jackc\/pgx|github\.com\/go-sql-driver\/mysql|go\.mongodb\.org\/mongo-driver)\b/,
    "database",
  ],
  [
    /(?:^|\/)go\.mod$/,
    /\b(?:github\.com\/redis\/go-redis|github\.com\/go-redis\/redis|github\.com\/gomodule\/redigo|github\.com\/redis\/rueidis)\b/,
    "redis",
  ],
  [
    /(?:^|\/)go\.mod$/,
    /\b(?:github\.com\/rabbitmq\/amqp091-go|github\.com\/streadway\/amqp)\b/,
    "rabbitmq",
  ],
  [
    /(?:^|\/)Cargo\.toml$/,
    /^\s*(?:tokio-postgres|postgres|deadpool-postgres|mysql_async|mongodb)\s*=/m,
    "database",
  ],
  [
    /(?:^|\/)Cargo\.toml$/,
    /^\s*(?:redis|deadpool-redis|bb8-redis|fred)\s*=/m,
    "redis",
  ],
  [/(?:^|\/)Cargo\.toml$/, /^\s*lapin\s*=/m, "rabbitmq"],
  [/(?:^|\/)composer\.json$/, /"(?:predis\/predis|ext-redis)"\s*:/, "redis"],
  [/(?:^|\/)composer\.json$/, /"php-amqplib\/php-amqplib"\s*:/, "rabbitmq"],
  [
    /(?:^|\/)(?:pom\.xml|build\.gradle(?:\.kts)?)$/,
    /\b(?:org\.postgresql|mysql-connector|mariadb-java-client|mongodb-driver)\b/,
    "database",
  ],
  [
    /(?:^|\/)(?:pom\.xml|build\.gradle(?:\.kts)?)$/,
    /\b(?:spring-boot-starter-data-redis|jedis|lettuce-core)\b/,
    "redis",
  ],
  [
    /(?:^|\/)(?:pom\.xml|build\.gradle(?:\.kts)?)$/,
    /\bspring-boot-starter-amqp\b/,
    "rabbitmq",
  ],
  [
    /\.py$/,
    /["']django\.db\.backends\.(?:postgresql|postgresql_psycopg2|mysql)["']/,
    "database",
  ],
  [
    /(?:^|\/)schema\.prisma$/,
    /datasource\s+\w+\s*\{[^}]*provider\s*=\s*"(?:postgresql|postgres|mysql|mongodb|sqlserver|cockroachdb)"/,
    "database",
  ],
];

const templateKeys: Array<[RegExp, DataKind]> = [
  [
    /^(?:DATABASE_URL|DATABASE_HOST|DB_HOST|DB_URL|POSTGRES_(?:URL|HOST|PRISMA_URL)|PGHOST|MYSQL_(?:URL|HOST)|MONGO(?:DB)?_(?:URL|URI|HOST))$/,
    "database",
  ],
  [/^REDIS_(?:URL|URI|HOST)$/, "redis"],
  [/^(?:RABBITMQ_URL|AMQP_URL|CLOUDAMQP_URL)$/, "rabbitmq"],
];

function dataEvidence(files: Files) {
  const evidence: Evidence = new Map();
  const hosted = new Set<DataKind>();
  const add = (kind: DataKind, text: string) =>
    evidence.set(kind, [...(evidence.get(kind) ?? []), text]);
  for (const [path, content] of files) {
    const name = basename(path);
    if (name === "package.json")
      for (const dependency of packageDependencies(content))
        for (const [pattern, kind] of nodeDrivers)
          if (pattern.test(dependency)) add(kind, `${dependency} in ${path}`);
    if (/^(?:requirements[\w.-]*\.txt|pyproject\.toml|Pipfile)$/.test(name)) {
      for (const [names, kind] of pythonDrivers)
        for (const dependency of names)
          if (pythonDependency(content, dependency))
            add(kind, `${dependency} in ${path}`);
      if (/\b[\w.-]+\[[^\]\n]*\bredis\b[^\]\n]*\]/i.test(content))
        add("redis", `a redis extra in ${path}`);
    }
    for (const [file, pattern, kind] of otherDrivers)
      if (file.test(path) && pattern.test(content))
        add(
          kind,
          `${kind === "database" ? "database settings" : kindLabels[kind]} in ${path}`,
        );
    if (isEnvironmentTemplatePath(path))
      templateEvidence(path, content, add, hosted);
  }
  return { evidence, hosted };
}

function templateEvidence(
  path: string,
  content: string,
  add: (kind: DataKind, text: string) => void,
  hosted: Set<DataKind>,
) {
  const entries = envEntries(content);
  const sqlite = entries.some(
    ([key, value]) => key === "DB_CONNECTION" && /sqlite/i.test(value),
  );
  for (const [key, value] of entries) {
    const brokerKind =
      key === "CELERY_BROKER_URL" ? schemeKind(value) : undefined;
    const kind =
      brokerKind ?? templateKeys.find(([pattern]) => pattern.test(key))?.[1];
    if (!kind) continue;
    if (
      kind === "database" &&
      (sqlite || /^(?:file:|sqlite)|\.(?:db|sqlite3?)$/i.test(value))
    )
      continue;
    const host = settingHosts(key, value)[0];
    if (host && remoteHost(host)) hosted.add(kind);
    else add(kind, `${key} in ${path}`);
  }
}

// A setting the manifest points at a hosted service, without credentials:
// the user gives those as a project variable.
function manifestHostedKinds(manifest: PreviewManifest) {
  const kinds = new Set<DataKind>();
  for (const task of consumers(manifest))
    for (const [key, value] of environments(task)) {
      const kind = schemeKind(value) ?? connectionKind(key);
      const host = settingHosts(key, value)[0];
      if (kind && host && remoteHost(host)) kinds.add(kind);
    }
  return kinds;
}

// --- Hosts ---------------------------------------------------------------

const loopbackHost = /^(?:localhost|127(?:\.\d+){3}|0\.0\.0\.0|::1|\[::1\])$/i;

function hostIssues(manifest: PreviewManifest): Issue[] {
  const ids = new Set(manifest.services.map(({ id }) => id));
  const dependencies = manifest.services.filter(
    ({ kind }) => kind === "dependency",
  );
  const unknown = new Map<string, string[]>();
  const loopback: string[] = [];
  for (const task of [...manifest.setup, ...manifest.services]) {
    const dependency = "kind" in task && task.kind === "dependency";
    for (const [key, raw] of environments(task)) {
      const value = withComposeDefaults(raw);
      if (value === undefined) continue;
      for (const host of settingHosts(key, value)) {
        if (ids.has(host)) continue;
        if (loopbackHost.test(host)) {
          if (!dependency && dataSetting(key, value))
            loopback.push(`${task.id}.${key}`);
          continue;
        }
        if (remoteHost(host) || /^\d+$/.test(host)) continue;
        unknown.set(host, [...(unknown.get(host) ?? []), `${task.id}.${key}`]);
      }
    }
  }
  const issues: Issue[] = [];
  if (loopback.length) {
    const example = dependencies[0]?.id ?? "database";
    issues.push({
      severity: "blocking",
      rule: `must reach databases, caches and queues at their dependency service id, not localhost (${listed(loopback)}): in a container localhost is the container itself. Use the service id as host, for example ${example}, with the container port, and add it to dependsOn`,
      warning: "A service looks for its database on localhost.",
    });
  }
  for (const [host, places] of unknown)
    issues.push({
      severity: "blocking",
      rule: `must only name hosts the preview has: ${host} (${listed(places)}) is no service of the manifest. Declare that service, use an existing service id, or a remote host name for something outside the preview`,
      warning: `A service calls ${host}, which the preview does not run.`,
    });
  return issues;
}

const hostKey = /(?:^|_)(?:HOST|HOSTNAME|SERVER)$/;
const urlPattern =
  /\b([a-z][a-z0-9+.-]*):\/\/(?:[^@/\s,;'"]*@)?(\[[^\]]+\]|[^:/?#\s,;'"]+)/gi;

/** The hosts a setting points at: the hosts of its URLs, or its value for a host setting. */
function settingHosts(key: string, value: string) {
  const urls = [...value.matchAll(urlPattern)].map((match) =>
    match[2]!.toLowerCase(),
  );
  if (urls.length) return urls.filter((host) => host && !host.startsWith("$"));
  const bare = /^([a-z0-9_][a-z0-9_.-]*)(?::\d+)?$/i.exec(value.trim())?.[1];
  if (
    !bare ||
    /^(?:true|false|yes|no|on|off|none|null|auto|any|all)$/i.test(bare)
  )
    return [];
  const hostSetting =
    (hostKey.test(key) &&
      !/^(?:HOST|HOSTNAME|SERVER)$/.test(key) &&
      !/BIND|LISTEN|ALLOWED|TRUSTED/.test(key)) ||
    (/_ADDR$/.test(key) && dataSetting(key, value));
  return hostSetting ? [bare.toLowerCase()] : [];
}

// A host with a dot is outside the preview: a hosted service, the
// developer's computer (host.docker.internal) or an IP address.
function remoteHost(host: string) {
  return host.includes(".") && !loopbackHost.test(host);
}

const dataKey =
  /^(?:DB|DATABASE|MYSQL|MARIADB|POSTGRES|POSTGRESQL|PG|MONGO|MONGODB|REDIS|MSSQL|AMQP|RABBITMQ|CELERY_BROKER|CELERY_RESULT|MEMCACHED?|KAFKA)(?:_|$)|^PGHOST$|^DIRECT_URL$|_(?:DATABASE_URL|DB_URL|DB_HOST|REDIS_URL|BROKER_URL)$/;
const dataSchemes: Array<[RegExp, DataKind]> = [
  [
    /^(?:postgres|postgresql|postgis|mysql|mysql2|mariadb|mongodb(?:\+srv)?|mssql|sqlserver|cockroachdb)$/,
    "database",
  ],
  [/^rediss?(?:\+\w+)?$/, "redis"],
  [/^amqps?$/, "rabbitmq"],
];

function schemeKind(value: string) {
  const scheme = /^\s*(?:jdbc:)?([a-z][a-z0-9+.-]*):\/\//i
    .exec(value)?.[1]
    ?.toLowerCase();
  return scheme
    ? dataSchemes.find(([pattern]) => pattern.test(scheme))?.[1]
    : undefined;
}

function dataSetting(key: string, value: string) {
  return (
    dataKey.test(key) ||
    Boolean(schemeKind(value)) ||
    /\b(?:memcached?|kafka|nats):\/\//i.test(value)
  );
}

// Compose fills `${NAME:-default}` from an environment the preview does not
// set: the default is what the container gets. A bare `${NAME}` is unknown.
function withComposeDefaults(value: string) {
  const expanded = value.replace(
    /\$\{[A-Za-z_][A-Za-z0-9_]*:?-([^}]*)\}/g,
    "$1",
  );
  return /\$\{?[A-Za-z_]/.test(expanded) ? undefined : expanded;
}

// --- Connection settings the code reads ---------------------------------

const envReads = [
  /\bprocess\.env\.([A-Z_][A-Z0-9_]*)/g,
  /\b(?:process\.env|os\.environ|ENV)\[\s*["']([A-Z_][A-Z0-9_]*)["']\s*\]/g,
  /\b(?:os\.environ\.get|os\.getenv|getenv|env|config|ENV\.fetch|Deno\.env\.get|os\.Getenv|env\.get|Env\.get)\(\s*["']([A-Z_][A-Z0-9_]*)["']/g,
];

// The settings that say where a database or cache is. Frameworks read
// DATABASE_URL and REDIS_URL by convention, without naming them in code.
function connectionKind(key: string): "database" | "redis" | undefined {
  if (/^REDIS_(?:URL|URI|HOST|ADDR|DSN)$/.test(key)) return "redis";
  if (
    /^(?:DATABASE_(?:URL|HOST|DSN)|DB_(?:URL|HOST|DSN)|POSTGRES(?:QL)?_(?:URL|HOST|PRISMA_URL)|PGHOST|MYSQL_(?:URL|HOST)|MARIADB_HOST|MONGO(?:DB)?_(?:URL|URI|HOST)|DIRECT_URL)$/.test(
      key,
    )
  )
    return "database";
  return undefined;
}
const conventionKeys = { database: "DATABASE_URL", redis: "REDIS_URL" };

function connectionSettingIssues(
  input: ServiceCheckInput,
  files: Files,
): Issue[] {
  // The project's own database: its settings come from the developer's env files.
  if (input.preferences?.database?.mode === "existing") return [];
  const read = new Map<"database" | "redis", Map<string, string>>();
  for (const [path, content] of files) {
    if (!isSourceCodePath(path) && !path.endsWith(".prisma")) continue;
    for (const pattern of envReads)
      for (const match of content.matchAll(pattern)) {
        const key = match[1]!;
        const kind = connectionKind(key);
        if (!kind) continue;
        const keys = read.get(kind) ?? new Map<string, string>();
        if (!keys.has(key)) keys.set(key, path);
        read.set(kind, keys);
      }
  }
  const set = new Set(
    consumers(input.manifest).flatMap((task) => [
      ...environments(task).map(([key]) => key),
      ...("bindings" in task
        ? (task.bindings ?? []).map(({ target }) => target.key)
        : []),
    ]),
  );
  const issues: Issue[] = [];
  for (const [kind, keys] of read) {
    if (!declares(input.manifest, kind)) continue;
    if (
      set.has(conventionKeys[kind]) ||
      [...keys.keys()].some((key) => set.has(key))
    )
      continue;
    const names = [...keys.keys()];
    issues.push({
      severity: "blocking",
      rule: `must set ${names.join(" or ")} in the services and setup tasks that connect to ${kindLabels[kind]}: the code reads ${names.length > 1 ? "these settings" : "this setting"} (${[...new Set(keys.values())].slice(0, 3).join(", ")}) and no service or setup task sets ${names.length > 1 ? "any of them" : "it"}. Use the names the code reads, with the dependency service id as host`,
      warning: `The app may not find ${kindLabels[kind].replace(/^a /, "its ")}: ${names.join(", ")} ${names.length > 1 ? "are" : "is"} set nowhere.`,
    });
  }
  return issues;
}

// --- Helpers -------------------------------------------------------------

function consumers(manifest: PreviewManifest): Task[] {
  return [
    ...manifest.setup,
    ...manifest.services.filter(({ kind }) => kind !== "dependency"),
  ];
}

function environments(task: Task): Array<[string, string]> {
  return [
    ...Object.entries(task.environment ?? {}),
    ...("production" in task
      ? Object.entries(task.production?.environment ?? {})
      : []),
  ];
}

// Evidence counts in the project root and in the directories a service or
// setup task runs: a package nothing starts says nothing about the preview.
function usedDirectory(
  manifest: PreviewManifest,
  scan: ProjectInitializationScan,
  directory: string,
) {
  if (directory === ".") return true;
  const parts = directory.split("/");
  return parts.some((_, index) => {
    const prefix = parts.slice(0, index + 1).join("/");
    const name = packageName(scan, prefix);
    return consumers(manifest).some((task) => runsIn(task, prefix, name));
  });
}

function envEntries(content: string): Array<[string, string]> {
  return content.split("\n").flatMap((line) => {
    const match =
      /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) return [];
    const value = match[2]!
      .replace(/\s+#.*$/, "")
      .replace(/^(["'])(.*)\1$/, "$2");
    return [[match[1]!, value] as [string, string]];
  });
}

function listed(places: string[]) {
  const unique = [...new Set(places)];
  return unique.length > 4
    ? `${unique.slice(0, 4).join(", ")} and ${unique.length - 4} more`
    : unique.join(", ");
}

function dirname(path: string) {
  const index = path.lastIndexOf("/");
  return index < 0 ? "." : path.slice(0, index);
}

function basename(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}
