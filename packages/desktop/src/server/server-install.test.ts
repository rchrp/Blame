import assert from "node:assert/strict";
import test from "node:test";
import { readCheck, setupScript } from "./server-install.ts";

const preflight = (facts: Record<string, string>) =>
  Object.entries({
    arch: "x86_64",
    os: "Linux",
    distro: "ubuntu",
    node: "24.11.1",
    nodePath: "/usr/bin/node",
    nodeError: "",
    npm: "11.6.2",
    git: "git version 2.43.0",
    systemd: "running",
    linger: "yes",
    docker: "29.1.1",
    dockerCli: "/usr/bin/docker",
    compose: "2.40.3",
    chrome: "/usr/bin/google-chrome",
    installed: "",
    sudo: "yes",
    pm: "apt",
    ...facts,
  })
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

test("a server with everything has nothing to set up", () => {
  const check = readCheck(preflight({}));
  assert.deepEqual(check.problems, []);
  assert.deepEqual(check.notes, []);
  assert.deepEqual(check.fixes, []);
  assert.equal(check.arch, "x64");
});

test("a Node.js of nvm's is found and used, though no SSH command sees it", () => {
  const check = readCheck(
    preflight({
      node: "26.13.1",
      nodePath: "/home/ubuntu/.nvm/versions/node/v26.13.1/bin/node",
    }),
  );
  assert.deepEqual(check.problems, []);
  assert.equal(
    check.facts.nodePath,
    "/home/ubuntu/.nvm/versions/node/v26.13.1/bin/node",
  );
});

test("a Node.js that does not start says why, and NodeSource's is offered", () => {
  const check = readCheck(
    preflight({
      node: "",
      nodePath: "",
      npm: "",
      nodeError:
        "node: error while loading shared libraries: libatomic.so.1: cannot open shared object file: No such file or directory",
    }),
  );
  assert.deepEqual(check.problems, [
    "Its Node.js does not start: node: error while loading shared libraries: libatomic.so.1: cannot open shared object file: No such file or directory",
  ]);
  assert.deepEqual(
    check.fixes.map((fix) => fix.id),
    ["node"],
  );
  assert.match(check.fixes[0]!.command, /deb\.nodesource\.com\/setup_24\.x/);
  assert.match(check.fixes[0]!.command, /install -y -q nodejs libatomic1/);
  assert.ok(check.canFix);
});

test("what a fresh VPS lacks is set up with sudo, in one script", () => {
  const check = readCheck(
    preflight({
      node: "18.19.1",
      git: "",
      linger: "no",
      docker: "",
      dockerCli: "",
      compose: "",
      chrome: "",
    }),
  );
  assert.deepEqual(check.problems, [
    "It needs Node.js 24 or later (found 18.19.1).",
    "It needs git.",
  ]);
  assert.deepEqual(
    check.fixes.map((fix) => fix.id),
    ["node", "git", "docker", "linger", "chrome"],
  );
  const script = setupScript(check);
  assert.match(
    script,
    /^set -e\nsudo apt-get -o DPkg::Lock::Timeout=300 update -q\n/,
  );
  assert.match(script, /get\.docker\.com \| sudo sh/);
  // The service gets the docker group with a new user manager.
  assert.match(script, /sudo usermod -aG docker "\$\(id -un\)"/);
  assert.match(script, /sudo systemctl restart "user@\$\(id -u\)\.service"/);
  assert.match(script, /sudo loginctl enable-linger/);
  assert.match(script, /google-chrome-stable_current_amd64\.deb/);
  assert.deepEqual(setupScript(check, ["linger"]).split("\n"), [
    "set -e",
    'echo "==> Keep it running after you log out"',
    'sudo loginctl enable-linger "$(id -un)"',
  ]);
});

test("Docker installed but out of reach asks for its group only", () => {
  const check = readCheck(preflight({ docker: "", compose: "" }));
  assert.deepEqual(check.notes, [
    "Docker is there, but this user cannot reach it: it needs the docker group.",
  ]);
  assert.match(check.fixes[0]!.command, /^command -v docker >\/dev\/null \|\|/);
});

test("with sudo asking for a password, the commands are for the person to run", () => {
  const check = readCheck(preflight({ sudo: "password", linger: "" }));
  assert.equal(check.canFix, false);
  assert.deepEqual(
    check.fixes.map((fix) => fix.id),
    ["linger"],
  );
});

test("as root, no sudo and no docker group", () => {
  const check = readCheck(
    preflight({ sudo: "root", docker: "", dockerCli: "", compose: "" }),
  );
  assert.equal(check.canFix, true);
  assert.equal(
    check.fixes[0]!.command,
    "command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh",
  );
});

test("Ubuntu on arm64 gets no Chromium (a snap), and an unknown system no fix", () => {
  const ubuntu = readCheck(preflight({ arch: "aarch64", chrome: "" }));
  assert.deepEqual(ubuntu.fixes, []);
  assert.deepEqual(ubuntu.notes, [
    "The agent's DevTools need Chromium or Chrome there.",
  ]);
  const debian = readCheck(
    preflight({ arch: "aarch64", distro: "debian", chrome: "" }),
  );
  assert.equal(debian.fixes[0]?.label, "Chromium");
  const other = readCheck(preflight({ pm: "", git: "", chrome: "" }));
  assert.deepEqual(other.problems, ["It needs git."]);
  assert.deepEqual(other.fixes, []);
});
