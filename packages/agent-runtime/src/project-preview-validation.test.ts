import assert from "node:assert/strict";
import test from "node:test";

import type { ProjectInitializationScan } from "./project-initialization-scan.js";
import { parseProjectInitializationPayload } from "./project-initialization.js";
import { validatePreviewSetup } from "./project-preview-validation.js";
import { parsePreviewManifest } from "./preview-manifest.js";

const scan = {
  files: { "package.json": '{"name":"app"}' },
  discovery: { migrationPaths: ["database/migrations"] },
} as unknown as ProjectInitializationScan;

function manifest(setupCommand: string, serviceCommand = "node server.js") {
  return parsePreviewManifest({
    confidence: "high",
    project: { root: ".", detectedStack: ["node"], confidence: "high" },
    setup: [
      {
        id: "deps",
        container: { image: "node:22-bookworm" },
        workingDir: "/workspace",
        command: setupCommand,
        dependsOn: ["db"],
      },
    ],
    services: [
      {
        id: "db",
        kind: "dependency",
        container: { image: "mysql:8.0" },
        endpoints: [{ id: "mysql", protocol: "tcp", port: 3306 }],
      },
      {
        id: "api",
        kind: "preview",
        container: { image: "node:22-bookworm" },
        workingDir: "/workspace",
        command: serviceCommand,
        dependsOn: ["db"],
        endpoints: [
          {
            id: "http",
            protocol: "http",
            port: 3333,
            healthcheck: { type: "http", path: "/", timeoutMs: 30_000 },
          },
        ],
      },
    ],
    caches: [],
    risks: [],
    probes: [],
  });
}

test("recognizes migration commands across ecosystems and package scripts", () => {
  for (const command of [
    "npm install && node ace migration:run --force",
    "npm install && php artisan migrate --force",
    "npm install && python manage.py migrate",
    "npm install && alembic upgrade head",
    "npm install && npx prisma migrate deploy",
    "npm install && npx prisma db push",
    "npm install && npx knex migrate:latest",
    "npm install && pnpm --filter api run db:migrate",
    "npm install && pnpm migrate",
    "npm install && yarn run migrations:apply",
    "npm install && mix ecto.migrate",
  ]) {
    assert.deepEqual(
      validatePreviewSetup(manifest(command), scan),
      [],
      command,
    );
  }
});

test("keeps heuristic rules as warnings that the last attempt may accept", () => {
  const setup = manifest("node ace migration:run");
  assert.throws(
    () => validatePreviewSetup(setup, scan),
    /must install detected Node dependencies/,
  );
  const warnings = validatePreviewSetup(setup, scan, { acceptWarnings: true });
  assert.deepEqual(
    warnings.map(({ severity }) => severity),
    ["warning"],
  );
  assert.match(warnings[0]!.warning, /Node dependencies/);
});

test("a container preview without its migrations is refused even on the last attempt", () => {
  assert.throws(
    () =>
      validatePreviewSetup(manifest("npm install"), scan, {
        acceptWarnings: true,
      }),
    /must run detected database migrations/,
  );
  // An app that migrates itself at startup needs no setup task.
  const selfMigrating = {
    ...scan,
    files: {
      ...scan.files,
      "src/data-source.ts": "export default { migrationsRun: true }",
    },
  } as unknown as ProjectInitializationScan;
  assert.deepEqual(
    validatePreviewSetup(manifest("npm install"), selfMigrating),
    [],
  );
});

test("recognizes the migration commands agents write for Django, Prisma and plain scripts", () => {
  for (const command of [
    "npm install && /opt/venv/bin/python -m django migrate --noinput",
    "npm install && node migrate.js",
    "npm install && node scripts/migrate.mjs",
    "npm install && bin/rails db:prepare",
    "npm install && yarn db:push",
  ])
    assert.deepEqual(
      validatePreviewSetup(manifest(command), scan),
      [],
      command,
    );
});

test("blocking rules still fail even when warnings are accepted", () => {
  assert.throws(
    () =>
      validatePreviewSetup(manifest("npm ci && node ace migration:run"), scan, {
        acceptWarnings: true,
      }),
    /npm install --no-package-lock/,
  );
});

test("a setup accepted with warnings lists them as risks", () => {
  const result = parseProjectInitializationPayload(
    {
      previewManifest: manifest("node ace migration:run"),
      runConfigurations: [
        {
          id: "api",
          name: "API",
          command: "npm start",
          cwd: ".",
          default: true,
          category: "web",
          services: ["api"],
          previewService: "api",
          scopes: ["api"],
        },
      ],
    },
    scan,
    undefined,
    { acceptWarnings: true },
  );
  assert.deepEqual(
    result.previewManifest.risks.map(({ level }) => level),
    ["medium"],
  );
  assert.match(result.previewManifest.risks[0]!.message, /Node dependencies/);
});
