import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parsePreviewManifest } from "@blame/agent-runtime/preview-manifest";
import { compilePreviewManifest } from "@blame/preview-runtime";
import type { CommandResult, DockerHost } from "@blame/preview-runtime/compose";
import { parse as parseYaml } from "yaml";
import {
  dockerUserMapping,
  localContainerUser,
  parseUserMapping,
  remappedDependencyUser,
  usernsRemapMessage,
} from "./local-preview-container-user.ts";
import { LocalPreviewError } from "./local-preview-files.ts";
import { renderLocalPreview } from "./local-preview-render.ts";

const owner = { uid: 1000, gid: 1000 };
const worktree = "/home/ubuntu/worktrees/story";
const regular = '["name=seccomp,profile=builtin","name=cgroupns"]\n';
const rootless =
  '["name=seccomp,profile=builtin","name=rootless","name=cgroupns"]\n';
const remapped = '["name=seccomp,profile=builtin","name=userns"]\n';

test("reads how Docker maps container users from its security options", () => {
  assert.equal(parseUserMapping(regular), "none");
  assert.equal(parseUserMapping("[]"), "none");
  assert.equal(parseUserMapping(rootless), "rootless");
  assert.equal(parseUserMapping('["rootless"]'), "rootless");
  assert.equal(parseUserMapping(remapped), "userns-remap");
  // A profile's name says nothing of the users.
  assert.equal(
    parseUserMapping('["name=seccomp,profile=/etc/name=rootless.json"]'),
    "none",
  );
  for (const unknown of ["", "null\n", "{}", "not json", '"rootless"'])
    assert.equal(parseUserMapping(unknown), undefined, unknown);
});

test("project code is the worktree's owner with regular Docker and the containers' root with rootless Docker", async () => {
  assert.deepEqual(await onLinux(fakeDocker({ info: regular }).host), {
    user: owner,
    remapsUsers: false,
  });
  assert.deepEqual(await onLinux(fakeDocker({ info: rootless }).host), {
    user: { uid: 0, gid: 0 },
    remapsUsers: true,
  });
});

test("dependencies keep their ids next to the containers' root, and share any other project user's", () => {
  const root = { uid: 0, gid: 0 };
  const mapped = { uid: 24, gid: 25 };
  assert.deepEqual(remappedDependencyUser(owner, root), owner);
  assert.deepEqual(remappedDependencyUser(owner, mapped), mapped);
});

test("asks nothing of the Blame Runtime of macOS and Windows", async () => {
  for (const platform of ["darwin", "win32"] as const) {
    const docker = fakeDocker({ info: rootless });
    assert.deepEqual(
      await localContainerUser(docker.host, worktree, owner, platform),
      { user: owner, remapsUsers: false },
    );
    assert.deepEqual(docker.commands, []);
  }
});

test("keeps the worktree's owner when Docker does not answer, and asks again", async () => {
  const docker = fakeDocker({ info: regular });
  for (const failure of [
    async () => Promise.reject(new Error("spawn docker ENOENT")),
    async () => ({ exitCode: 1, stdout: "", stderr: "no daemon" }),
    async () => ok("null\n"),
  ]) {
    docker.answer = failure;
    assert.deepEqual(await onLinux(docker.host), {
      user: owner,
      remapsUsers: false,
    });
  }
  assert.equal(docker.commands.length, 3);
  docker.answer = async () => ok(rootless);
  assert.deepEqual((await onLinux(docker.host)).user, { uid: 0, gid: 0 });
});

test("keeps Docker's answer for a while, and past that until Docker gives another", async () => {
  const docker = fakeDocker({ info: rootless });
  const start = Date.now();
  const minutes = (count: number) => start + count * 60_000;
  const both = await Promise.all([
    dockerUserMapping(docker.host, start),
    dockerUserMapping(docker.host, start),
  ]);
  assert.deepEqual(both, ["rootless", "rootless"]);
  assert.equal(await dockerUserMapping(docker.host, minutes(4)), "rootless");
  assert.equal(docker.commands.length, 1, "asked once");
  assert.deepEqual(docker.commands[0], [
    "docker",
    "info",
    "--format",
    "{{json .SecurityOptions}}",
  ]);

  docker.answer = async () => ({ exitCode: 1, stdout: "", stderr: "busy" });
  assert.equal(await dockerUserMapping(docker.host, minutes(6)), "rootless");
  docker.answer = async () => ok(regular);
  assert.equal(await dockerUserMapping(docker.host, minutes(7)), "none");
  assert.equal(docker.commands.length, 3);

  const other = fakeDocker({ info: remapped });
  assert.equal(
    await dockerUserMapping(other.host, minutes(7)),
    "userns-remap",
    "another Docker host answers for itself",
  );
});

test("with userns-remap, project code is the container user that owns the worktree", async () => {
  for (const [probe, user] of [
    ["owner 0 0 readonly\n", { uid: 0, gid: 0 }],
    ["owner 24 25 readonly\n", { uid: 24, gid: 25 }],
    ["owner 0 65534 readonly\n", { uid: 0, gid: 0 }],
  ] as const) {
    const docker = fakeDocker({ info: remapped, probe });
    assert.deepEqual(await onLinux(docker.host), { user, remapsUsers: true });
    assert.deepEqual(await onLinux(docker.host), { user, remapsUsers: true });
    const runs = docker.commands.filter(([, command]) => command === "run");
    assert.equal(runs.length, 1, "a worktree is looked at once");
    assert.ok(runs[0]!.includes(`${worktree}:/w`));
    assert.equal(runs[0]![runs[0]!.indexOf("--user") + 1], "1000:1000");
  }
});

test("says that userns-remap is the cause when no container user may write to the worktree", async () => {
  const docker = fakeDocker({
    info: remapped,
    probe: "owner 65534 65534 readonly\n",
  });
  for (let attempt = 0; attempt < 2; attempt += 1)
    await assert.rejects(onLinux(docker.host), (error) => {
      assert.ok(error instanceof LocalPreviewError);
      assert.equal(error.code, "preview_docker_userns_remap");
      assert.equal(error.message, usernsRemapMessage);
      return true;
    });
  assert.match(usernsRemapMessage, /userns-remap/);
  assert.match(usernsRemapMessage, /project's setup is not the cause/);
  assert.doesNotMatch(usernsRemapMessage, /repair/i);
  // Docker may have been set up since: the refusal is not kept.
  docker.probe = async () => ok("owner 0 0 readonly\n");
  assert.deepEqual((await onLinux(docker.host)).user, { uid: 0, gid: 0 });
});

test(
  "with userns-remap, what the container runs writes to the worktree to know",
  {
    skip:
      (process.platform === "win32" && "needs a POSIX shell") ||
      (process.getuid?.() === 0 && "root writes everywhere"),
  },
  async (t) => {
    const docker = fakeDocker({ info: remapped, probe: "" });
    await onLinux(docker.host);
    const script = docker.commands.at(-1)!.at(-1)!;
    const directory = await mkdtemp(join(tmpdir(), "blame-probe-"));
    t.after(async () => {
      await chmod(directory, 0o700);
      await rm(directory, { recursive: true, force: true });
    });
    const bin = join(directory, "bin");
    const story = join(directory, "story");
    await mkdir(bin);
    await mkdir(story);
    // BusyBox's `stat -c`, which macOS does not have.
    await writeFile(join(bin, "stat"), "#!/bin/sh\necho '65534 65534'\n");
    await chmod(join(bin, "stat"), 0o755);
    const probe = () =>
      execFileSync("sh", ["-c", script.replaceAll("/w", story)], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      });
    assert.equal(probe(), "owner 65534 65534 writable\n");
    assert.deepEqual(await readdir(story), [], "its file is gone");
    await chmod(story, 0o555);
    assert.equal(probe(), "owner 65534 65534 readonly\n");
    await chmod(story, 0o755);
  },
);

test("with userns-remap, a worktree open to everyone or that cannot be looked at stays as before", async () => {
  const before = { user: owner, remapsUsers: false };
  const open = fakeDocker({
    info: remapped,
    probe: "owner 65534 65534 writable\n",
  });
  assert.deepEqual(await onLinux(open.host), before);

  const unknown = fakeDocker({ info: remapped, probe: "" });
  for (const answer of [
    async () => ({ exitCode: 125, stdout: "", stderr: "pull failed" }),
    async () => Promise.reject(new Error("timed out")),
    async () => ok("something else"),
  ]) {
    unknown.probe = answer;
    assert.deepEqual(await onLinux(unknown.host), before);
  }
});

test(
  "renders a preview for rootless Docker as the containers' root",
  { skip: process.platform !== "linux" && "Linux only" },
  async (t) => {
    const story = await mkdtemp(join(tmpdir(), "blame-container-user-"));
    t.after(() => rm(story, { recursive: true, force: true }));
    await writeFile(join(story, "package.json"), '{"name":"fixture"}');
    const image = "node:22-bookworm-slim";
    const plan = compilePreviewManifest(
      parsePreviewManifest({
        confidence: "high",
        project: { detectedStack: ["node"] },
        setup: [
          { id: "install", container: { image }, command: "npm install" },
        ],
        services: [
          {
            id: "web",
            kind: "preview",
            container: { image },
            command: "npm run dev",
            endpoints: [
              {
                id: "http",
                protocol: "http",
                port: 3000,
                healthcheck: { type: "http", path: "/", timeoutMs: 10_000 },
              },
            ],
          },
          {
            id: "search",
            kind: "dependency",
            container: { image: "elasticsearch:8.15.0" },
            command: "elasticsearch -E discovery.type=single-node",
            endpoints: [
              {
                id: "http",
                protocol: "tcp",
                port: 9200,
                healthcheck: { type: "tcp", timeoutMs: 10_000 },
              },
            ],
          },
        ],
        caches: [],
        risks: [],
        probes: [],
      }),
    );
    const { uid, gid } = await stat(story);
    for (const [info, user] of [
      [rootless, { uid: 0, gid: 0 }],
      [regular, { uid, gid }],
    ] as const) {
      const local = await renderLocalPreview({
        worktree: story,
        plan,
        dockerHost: fakeDocker({ info }).host,
      });
      const { services } = parseYaml(local.rendered.yaml) as {
        services: Record<string, { user?: string }>;
      };
      assert.deepEqual(local.owner, user, "its volumes are its own too");
      assert.equal(services.search!.user, `${uid}:${gid}`, "as before");
      for (const id of ["web", "setup-install"])
        assert.equal(services[id]!.user, `${user.uid}:${user.gid}`, id);
    }
  },
);

function onLinux(host: DockerHost) {
  return localContainerUser(host, worktree, owner, "linux");
}

function fakeDocker(answers: { info: string; probe?: string }) {
  const docker = {
    commands: [] as string[][],
    answer: async (): Promise<CommandResult> => ok(answers.info),
    probe: async (): Promise<CommandResult> => ok(answers.probe ?? ""),
    host: {
      async run(command, args) {
        docker.commands.push([command, ...args]);
        return args[0] === "info" ? docker.answer() : docker.probe();
      },
      readFile: async () => undefined,
      writeFile: async () => undefined,
    } as DockerHost,
  };
  return docker;
}

function ok(stdout: string): CommandResult {
  return { exitCode: 0, stdout, stderr: "" };
}
