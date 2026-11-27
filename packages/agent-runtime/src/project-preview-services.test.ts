import assert from "node:assert/strict";
import test from "node:test";

import type { ProjectInitializationScan } from "./project-initialization-scan.js";
import { InitializationSession } from "./initialization-session.js";
import { parseProjectInitializationPayload } from "./project-initialization.js";
import { previewSetupIssues } from "./project-preview-validation.js";
import { parsePreviewManifest } from "./preview-manifest.js";
import type { ProjectInitializationPreferences } from "./types.js";

// Shaped on the preview campaign's service fixtures (express-postgres,
// flask-redis, django-celery) and on what a setup agent drops from them.

type Service = Record<string, unknown> & { id: string };

const http = {
  id: "http",
  protocol: "http",
  port: 3000,
  healthcheck: { type: "http", path: "/", timeoutMs: 30_000 },
};
const postgres: Service = {
  id: "database",
  kind: "dependency",
  container: { image: "postgres:17-bookworm" },
  environment: { POSTGRES_PASSWORD: "blame" },
  endpoints: [{ id: "postgres", protocol: "tcp", port: 5432 }],
};
const redis: Service = {
  id: "redis",
  kind: "dependency",
  container: { image: "redis:7-bookworm" },
  endpoints: [{ id: "redis", protocol: "tcp", port: 6379 }],
};
const databaseUrl = "postgresql://blame:blame@database:5432/blame";

function api(
  environment: Record<string, string> = {},
  extra: Partial<Service> = {},
): Service {
  return {
    id: "api",
    kind: "preview",
    container: { image: "node:22-bookworm" },
    workingDir: "/workspace",
    command: "npm run dev",
    environment,
    endpoints: [http],
    ...extra,
  };
}

function manifest(services: Service[], setup: Service[] = []) {
  const ids = new Set(services.map(({ id }) => id));
  return parsePreviewManifest({
    confidence: "high",
    project: { root: ".", confidence: "high" },
    setup: [
      {
        id: "deps",
        container: { image: "node:22-bookworm" },
        workingDir: "/workspace",
        command: "npm install --no-package-lock",
      },
      ...setup,
    ],
    services: services.map((service) => ({
      ...service,
      dependsOn: ((service.dependsOn as string[] | undefined) ?? []).filter(
        (id) => ids.has(id),
      ),
    })),
    caches: [],
    risks: [],
    probes: [],
  });
}

function scan(files: Record<string, string>) {
  return { files } as unknown as ProjectInitializationScan;
}

function rules(
  services: Service[],
  files: Record<string, string>,
  preferences?: ProjectInitializationPreferences,
  setup: Service[] = [],
) {
  return previewSetupIssues(manifest(services, setup), scan(files), preferences)
    .filter(({ severity }) => severity === "blocking")
    .map(({ rule }) => rule);
}

const pgPackage = '{"name":"app","dependencies":{"express":"^5","pg":"^8"}}';

test("an app whose driver shows a database needs a database service", () => {
  const files = {
    "package.json": pgPackage,
    "server.js": "new pg.Pool({ connectionString: process.env.DATABASE_URL })",
  };
  const [rule, ...others] = rules([api()], files);
  assert.match(
    rule!,
    /must declare a dependency service for a database, which the app uses \(pg in package\.json\)/,
  );
  assert.deepEqual(others, []);
  assert.deepEqual(
    rules(
      [
        postgres,
        api({ DATABASE_URL: databaseUrl }, { dependsOn: ["database"] }),
      ],
      files,
    ),
    [],
  );
});

test("the project's own database or a hosted service needs no container", () => {
  const files = { "package.json": pgPackage };
  assert.deepEqual(
    rules([api()], files, { database: { mode: "existing" } }),
    [],
  );
  const hosted = {
    ...files,
    ".env.example":
      "DATABASE_URL=postgresql://user:pass@ep-cool-name.eu-central-1.aws.neon.tech/app\n",
  };
  assert.deepEqual(rules([api()], hosted), []);
  // An isolated database was asked for: a hosted one does not replace it.
  assert.equal(
    rules([api()], hosted, { database: { mode: "compose" } }).length,
    1,
  );
  // Clients of a hosted HTTP API, SQLite and test-only drivers are no evidence.
  assert.deepEqual(
    rules([api()], {
      "package.json":
        '{"dependencies":{"@neondatabase/serverless":"1","@upstash/redis":"1"}}',
    }),
    [],
  );
  assert.deepEqual(
    rules([api()], {
      "prisma/schema.prisma":
        'datasource db {\n  provider = "sqlite"\n  url = "file:./dev.db"\n}',
    }),
    [],
  );
  assert.deepEqual(
    rules([api()], { "package.json": '{"devDependencies":{"pg":"8"}}' }),
    [],
  );
  assert.deepEqual(
    rules([api()], {
      ".env.example": "DB_CONNECTION=sqlite\nDB_HOST=127.0.0.1\n",
    }),
    [],
  );
  // A package no service runs says nothing about the preview.
  assert.deepEqual(
    rules([api({}, { workingDir: "/workspace/web" })], {
      "web/package.json": '{"name":"web"}',
      "tools/seed/package.json": pgPackage,
      "api/package.json": pgPackage,
    }),
    [],
  );
});

test("Redis, RabbitMQ and Celery's broker come from dependencies and env templates", () => {
  assert.match(
    rules([api()], { "requirements.txt": "flask==3.1.0\nredis==5.2.1\n" })[0]!,
    /for Redis, which the app uses \(redis in requirements\.txt\)/,
  );
  assert.match(
    rules([api()], {
      ".env.example": "REDIS_URL=redis://localhost:6379\n",
    })[0]!,
    /for Redis.*REDIS_URL in \.env\.example/,
  );
  assert.match(
    rules([api()], {
      "package.json": '{"dependencies":{"amqplib":"0.10"}}',
    })[0]!,
    /for RabbitMQ/,
  );
  assert.match(
    rules([api()], { "requirements.txt": "celery==5.5\n" })[0]!,
    /for a Celery broker \(Redis or RabbitMQ\)/,
  );
  assert.deepEqual(
    rules([redis, api({ REDIS_URL: "redis://redis:6379" })], {
      "requirements.txt": "celery==5.5\n",
    }),
    [],
  );
  assert.deepEqual(
    rules([api()], {
      ".env.example":
        "REDIS_URL=rediss://default@eu1-able-cat.upstash.io:6379\n",
    }),
    [],
  );
});

test("every host a setting names is a service of the manifest or outside the preview", () => {
  const files = { "package.json": '{"name":"app"}' };
  const [rule] = rules(
    [api({ S3_ENDPOINT: "http://minio:9000", SMTP_HOST: "mailpit" })],
    files,
  );
  assert.match(
    rule!,
    /must only name hosts the preview has: minio \(api\.S3_ENDPOINT\) is no service of the manifest/,
  );
  assert.equal(
    rules(
      [api({ S3_ENDPOINT: "http://minio:9000", SMTP_HOST: "mailpit" })],
      files,
    ).length,
    2,
  );
  assert.deepEqual(
    rules(
      [
        api({
          HOST: "0.0.0.0",
          NITRO_HOST: "0.0.0.0",
          APP_URL: "http://localhost:3000",
          STRIPE_API: "https://api.stripe.com/v1",
          HOST_DB_URL: "http://host.docker.internal:8080",
          SELF: "http://api:3000",
          FEATURE_FLAGS: "on",
          MISSING: "${UNSET_VALUE}",
        }),
      ],
      files,
    ),
    [],
  );
});

test("a database, cache or queue on localhost is refused", () => {
  const files = { "package.json": pgPackage };
  for (const environment of [
    { DATABASE_URL: "postgresql://blame:blame@localhost:5432/blame" },
    { DB_HOST: "127.0.0.1" },
    { REDIS_URL: "redis://localhost:6379" },
    {
      DATABASE_URL:
        "${DATABASE_URL:-postgresql://blame:blame@localhost:5432/blame}",
    },
  ] as Array<Record<string, string>>)
    assert.match(
      rules([postgres, api(environment)], files).join("\n"),
      /must reach databases, caches and queues at their dependency service id, not localhost/,
      JSON.stringify(environment),
    );
  const migrate = {
    id: "migrate",
    container: { image: "node:22-bookworm" },
    command: "npm run migrate",
    environment: { DATABASE_URL: "postgres://blame:blame@localhost/blame" },
  };
  assert.match(
    rules([postgres, api({ DATABASE_URL: databaseUrl })], files, undefined, [
      migrate,
    ]).join("\n"),
    /not localhost \(migrate\.DATABASE_URL\)/,
  );
});

test("a worker the project defines runs as a service", () => {
  const files = {
    "requirements.txt": "Django==5.2\ncelery[redis]==5.5\n",
    "jobs.py":
      'from celery import Celery\ncelery = Celery("app", broker=os.environ["REDIS_URL"])\n',
  };
  const services = [redis, api({ REDIS_URL: "redis://redis:6379/0" })];
  assert.match(
    rules(services, files)[0]!,
    /must run the Celery worker the project defines \(a Celery app in jobs\.py\) as a worker service, for example with the command `celery -A jobs worker --loglevel=INFO`/,
  );
  const worker = {
    id: "worker",
    kind: "worker",
    container: { image: "python:3.13-bookworm" },
    command: "/opt/venv/bin/celery -A jobs worker --pool=solo",
    environment: { REDIS_URL: "redis://redis:6379/0" },
    endpoints: [],
  };
  assert.deepEqual(rules([...services, worker], files), []);

  const queue = {
    "package.json":
      '{"name":"app","scripts":{"dev":"node server.js","worker":"node src/worker.js"},"dependencies":{"bullmq":"5"}}',
  };
  const nodeServices = [redis, api({ REDIS_URL: "redis://redis:6379" })];
  assert.match(
    rules(nodeServices, queue)[0]!,
    /must run the queue worker the project defines \(the "worker" script in package\.json\)/,
  );
  for (const command of ["npm run worker", "node src/worker.js"])
    assert.deepEqual(
      rules(
        [
          ...nodeServices,
          { ...worker, container: { image: "node:22-bookworm" }, command },
        ],
        queue,
      ),
      [],
      command,
    );
  // Jobs processed inside the API process need no separate worker.
  assert.deepEqual(
    rules(nodeServices, {
      "package.json":
        '{"scripts":{"dev":"nest start"},"dependencies":{"bullmq":"5"}}',
    }),
    [],
  );
});

test("the services that connect read their connection settings under the code's names", () => {
  const files = {
    "package.json": pgPackage,
    "server.js": "new pg.Pool({ connectionString: process.env.DATABASE_URL })",
  };
  const renamed = rules(
    [postgres, api({ DB_URL: databaseUrl }, { dependsOn: ["database"] })],
    files,
  );
  assert.match(
    renamed.join("\n"),
    /must set DATABASE_URL in the services and setup tasks that connect to a database: the code reads this setting \(server\.js\)/,
  );
  // The code reads one of several names; frameworks read DATABASE_URL by convention.
  const either = {
    "package.json": pgPackage,
    "db.js": "process.env.POSTGRES_URL ?? `postgres://${process.env.DB_HOST}`",
  };
  assert.deepEqual(rules([postgres, api({ DB_HOST: "database" })], either), []);
  assert.deepEqual(
    rules([postgres, api({ DATABASE_URL: databaseUrl })], either),
    [],
  );
  // The project's own database: the settings come from the developer's env files.
  assert.deepEqual(
    rules([api()], files, { database: { mode: "existing" } }),
    [],
  );
});

test("a manifest that only runs on the host or has no app service is not checked", () => {
  const files = { "package.json": pgPackage, "requirements.txt": "celery\n" };
  assert.deepEqual(rules([], files), []);
  assert.deepEqual(rules([{ ...postgres }], files), []);
});

test("a missing service is never saved, even when the agent resends it", () => {
  const files = scan({ "package.json": pgPackage });
  const session = new InitializationSession((input, options) =>
    parseProjectInitializationPayload(input, files, undefined, options),
  );
  const submission = {
    previewManifest: manifest([api()]),
    runConfigurations: [
      {
        id: "web",
        name: "Web",
        command: "npm run dev",
        cwd: ".",
        default: true,
        category: "web",
        services: ["api"],
        previewService: "api",
        scopes: ["."],
      },
    ],
    cloudPreviewIgnore: [],
  };
  for (const attempt of [1, 2])
    assert.throws(
      () => session.submit(submission),
      /\[must fix\] The previewManifest must declare a dependency service for a database/,
      `attempt ${attempt}`,
    );
  assert.deepEqual(
    { ...session.submit(submission), reason: undefined },
    { accepted: false, stopped: true, reason: undefined },
  );
  assert.equal(session.outcome().type, "stopped");
});
