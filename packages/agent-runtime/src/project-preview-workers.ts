import { escape } from "./project-preview-coverage.js";
import type { PreviewManifest } from "./types.js";

// The background workers a project defines (a Celery app, Sidekiq, an RQ
// worker, a queue worker script next to BullMQ) must run as a service of
// its container preview: without one, the jobs the app queues never run.

type Issue = {
  severity: "blocking" | "warning";
  rule: string;
  warning: string;
};

type Files = Array<[string, string]>;

type Worker = {
  engine: string;
  evidence: string;
  example: string;
  runs: (command: string) => boolean;
};

const nodeQueues = /^(?:bullmq|bull|bee-queue|agenda|pg-boss|graphile-worker)$/;
const workerScript =
  /^(?:[\w-]+:)?(?:worker|workers|jobs|queue|queues)(?::[\w-]+)?$/;

export function workerIssues(manifest: PreviewManifest, files: Files): Issue[] {
  const commands = manifest.services
    .filter(({ kind }) => kind !== "dependency")
    .map(({ command, entrypoint }) =>
      [...(entrypoint ?? []), command ?? ""].join(" "),
    );
  return detectedWorkers(files)
    .filter((worker) => !commands.some(worker.runs))
    .map((worker) => ({
      severity: "blocking" as const,
      rule: `must run the ${worker.engine} worker the project defines (${worker.evidence}) as a worker service, for example with the command \`${worker.example}\` and the settings and dependsOn of the service that queues the jobs: without it, queued jobs are never processed`,
      warning: `The ${worker.engine} worker has no preview service: queued jobs never run.`,
    }));
}

function detectedWorkers(files: Files) {
  const workers: Worker[] = [];
  const text = (pattern: RegExp) =>
    files.find(
      ([path, content]) =>
        !/\.(?:md|mdx|rst|txt)$/i.test(path) && pattern.test(content),
    );
  const python = files.filter(([path]) =>
    /(?:^|\/)(?:requirements[\w.-]*\.txt|pyproject\.toml|Pipfile)$/.test(path),
  );
  const gemfile = files.find(([path]) => /(?:^|\/)Gemfile$/.test(path));
  const celeryApp = files.find(
    ([path, content]) => path.endsWith(".py") && /\bCelery\s*\(/.test(content),
  );
  if (
    celeryApp &&
    python.some(([, content]) => pythonDependency(content, "celery"))
  ) {
    const module = celeryApp[0]
      .replace(/\.py$/, "")
      .replace(/\/(?:__init__|celery)$/, "")
      .replaceAll("/", ".");
    workers.push({
      engine: "Celery",
      evidence: `a Celery app in ${celeryApp[0]}`,
      example: `celery -A ${module} worker --loglevel=INFO`,
      runs: (command) => /\bcelery\b[^\n]*\bworker\b/.test(command),
    });
  }
  const rq = text(/\brq\s+worker\b|\brqworker\b/);
  if (rq && python.some(([, content]) => pythonDependency(content, "rq")))
    workers.push({
      engine: "RQ",
      evidence: `rq worker in ${rq[0]}`,
      example: "rq worker",
      runs: (command) => /\brq\s+worker\b|\brqworker\b/.test(command),
    });
  const sidekiq = files.find(
    ([path, content]) =>
      /(?:^|\/)config\/sidekiq\.ya?ml$/.test(path) ||
      (/(?:^|\/)Procfile[\w.-]*$/.test(path) && /\bsidekiq\b/.test(content)),
  );
  if (sidekiq && gemfile && /^\s*gem\s+["']sidekiq["']/m.test(gemfile[1]))
    workers.push({
      engine: "Sidekiq",
      evidence: `Sidekiq in ${sidekiq[0]}`,
      example: "bundle exec sidekiq",
      runs: (command) => /\bsidekiq\b/.test(command),
    });
  for (const [path, content] of files) {
    if (basename(path) !== "package.json") continue;
    if (!packageDependencies(content).some((name) => nodeQueues.test(name)))
      continue;
    const scripts = packageScripts(content).filter(([name]) =>
      workerScript.test(name),
    );
    if (!scripts.length) continue;
    const tokens = scripts.flatMap(([name, body]) => [
      name,
      ...[...body.matchAll(/[\w./-]+\.[cm]?[jt]sx?\b/g)].map(
        (match) => match[0],
      ),
    ]);
    workers.push({
      engine: "queue",
      evidence: `the ${scripts.map(([name]) => `"${name}"`).join(", ")} script in ${path}`,
      example: `npm run ${scripts[0]![0]}`,
      runs: (command) =>
        tokens.some((token) =>
          new RegExp(`(?:^|[\\s"'/=])${escape(token)}(?:$|[\\s"';&|])`).test(
            command,
          ),
        ),
    });
  }
  return workers;
}

function packageScripts(content: string): Array<[string, string]> {
  try {
    const scripts = (JSON.parse(content) as { scripts?: unknown }).scripts;
    return scripts && typeof scripts === "object"
      ? Object.entries(scripts).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        )
      : [];
  } catch {
    return [];
  }
}

export function pythonDependency(content: string, name: string) {
  return new RegExp(
    `(?:^|["'\\s,])${escape(name)}(?=\\s*(?:\\[|[<>=~!;,"']|$))`,
    "im",
  ).test(content);
}

export function packageDependencies(content: string) {
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    // Development dependencies are for tests and tools.
    return ["dependencies", "peerDependencies", "optionalDependencies"].flatMap(
      (field) =>
        parsed[field] && typeof parsed[field] === "object"
          ? Object.keys(parsed[field] as object)
          : [],
    );
  } catch {
    // Scanned manifests can be cut short: read the names as text.
    return [...content.matchAll(/"(@?[\w./-]+)"\s*:\s*"[~^<>=*\d]/g)].map(
      (match) => match[1]!,
    );
  }
}

function basename(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}
