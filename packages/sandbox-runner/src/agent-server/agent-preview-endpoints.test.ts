import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { shareEndpointsWithAgent } from "./agent-preview-endpoints.js";

const endpoints = {
  revision: 2,
  primaryRouteId: "r1",
  routes: [
    {
      routeId: "r1",
      serviceId: "web",
      endpointId: "http",
      logicalPort: 3000,
      targetHost: "172.18.0.2",
      targetPort: 3000,
      sandboxPort: 43000,
    },
  ],
};

test("the agent learns where the preview's services are, readable by it", async () => {
  const home = await mkdtemp(join(tmpdir(), "blame-agent-home-"));
  try {
    const file = join(home, "preview-endpoints.json");
    await shareEndpointsWithAgent(endpoints, file);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {
      revision: 2,
      primaryRouteId: "r1",
      routes: [
        {
          routeId: "r1",
          serviceId: "web",
          endpointId: "http",
          logicalPort: 3000,
          targetHost: "172.18.0.2",
          targetPort: 3000,
        },
      ],
    });
    assert.equal((await stat(file)).mode & 0o777, 0o644);
    // No agent home: nothing written, nothing thrown.
    await shareEndpointsWithAgent(endpoints, join(home, "none", "file.json"));
    await assert.rejects(stat(join(home, "none")));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
