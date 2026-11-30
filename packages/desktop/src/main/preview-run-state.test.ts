import assert from "node:assert/strict";
import test from "node:test";
import type {
  PreviewLifecycleState,
  PreviewManifest,
} from "@blame/agent-runtime";

import {
  initialPreviewRuntimeSelection,
  preparedPreviewRuntimeSelection,
  repairedPreviewRuntimeSelection,
  previewRunConfigurationStatus,
  previewRunConfigurationServiceIds,
  selectedPreviewRuntimeServiceIds,
  selectedPreviewRunConfiguration,
  shouldStartBrowserPreview,
  type PreviewRuntimeSelectionState,
} from "./preview-run-state.ts";

const configurations = [
  {
    id: "marketing",
    name: "Marketing",
    command: "pnpm dev",
    cwd: "apps/marketing",
    default: true,
    category: "web" as const,
    previewService: "marketing",
    scopes: ["apps/marketing"],
    services: ["marketing"],
  },
  {
    id: "app",
    name: "App",
    command: "pnpm dev",
    cwd: "apps/app",
    default: false,
    category: "web" as const,
    previewService: "app",
    scopes: ["apps/app"],
    services: ["app"],
  },
];
const browserPreviewManifest = {
  confidence: "high",
  project: {},
  setup: [],
  services: [
    {
      id: "web",
      kind: "preview",
      container: { image: "node:24" },
      command: "node web.js",
      endpoints: [
        {
          id: "http",
          protocol: "http",
          port: 3000,
          healthcheck: { type: "http", path: "/", timeoutMs: 30_000 },
        },
      ],
    },
  ],
  caches: [],
  risks: [],
  probes: [],
} as PreviewManifest;

test("selects the story recommendation before the project default", () => {
  const state = initialPreviewRuntimeSelection(configurations, "app");
  assert.equal(
    selectedPreviewRunConfiguration(configurations, state)?.id,
    "app",
  );
});

test("keeps preview stopped when no run configuration was requested", () => {
  for (const requestedId of [null, undefined]) {
    assert.deepEqual(
      initialPreviewRuntimeSelection(configurations, requestedId),
      {
        desiredStatus: "stopped",
        selectedConfigurationId: "marketing",
      },
    );
  }
});

test("a prepared preview only has its configuration selected, or stays as it was used", () => {
  const prepared = (
    before: PreviewRuntimeSelectionState,
    requestedId: string | null = "app",
  ) => preparedPreviewRuntimeSelection(configurations, requestedId, before);
  const lifecycle = (
    phase: PreviewLifecycleState["phase"],
    status: PreviewLifecycleState["status"],
  ) => ({ phase, since: "2026-11-30T10:00:00.000Z", status });
  const selected = { desiredStatus: "stopped", selectedConfigurationId: "app" };
  assert.deepEqual(prepared({ desiredStatus: "stopped" }), selected);
  // Meant to run by an older Blame, with no start.
  assert.deepEqual(prepared({ desiredStatus: "running" }), selected);

  // Started: preparing it again changes nothing.
  for (const state of [
    lifecycle("starting", "pending"),
    lifecycle("ready", "ready"),
  ])
    for (const requested of ["app", "marketing", null]) {
      const before = {
        desiredStatus: "running",
        lifecycle: state,
        selectedConfigurationId: "app",
      } as const;
      assert.deepEqual(prepared(before, requested), before);
      assert.deepEqual(prepared(prepared(before, requested)), before);
    }
  // What failed is over: its new setup may fix it.
  for (const desiredStatus of ["running", "stopped"] as const) {
    const failed = prepared({
      desiredStatus,
      lifecycle: lifecycle("failed", "error"),
      selectedConfigurationId: "app",
    });
    assert.deepEqual(failed, {
      desiredStatus,
      lifecycle: lifecycle("idle", "idle"),
      selectedConfigurationId: "app",
    });
    assert.deepEqual(prepared(failed), failed);
  }
  // On a configuration its new setup no longer has.
  assert.deepEqual(
    prepared({
      desiredStatus: "running",
      lifecycle: lifecycle("ready", "ready"),
      selectedConfigurationId: "gone",
    }),
    {
      desiredStatus: "running",
      lifecycle: lifecycle("ready", "ready"),
      selectedConfigurationId: "app",
    },
  );

  // Asleep, it wakes on what it ran. Stopped by the person, it stays so.
  const asleep = {
    desiredStatus: "stopped",
    lifecycle: lifecycle("suspended", "idle"),
    selectedConfigurationId: "marketing",
  } as const;
  assert.deepEqual(prepared(asleep), asleep);
  assert.deepEqual(
    prepared({ ...asleep, lifecycle: lifecycle("idle", "idle") }),
    { ...selected, lifecycle: lifecycle("idle", "idle") },
  );
});

test("a repair selects what its preview is on or its story has, never the default", () => {
  const repaired = (
    before: PreviewRuntimeSelectionState,
    requestedId?: string | null,
    available = configurations,
  ) => repairedPreviewRuntimeSelection(available, requestedId, before);
  const unprepared = { desiredStatus: "stopped" } as const;
  const on = (selectedConfigurationId: string) =>
    ({ desiredStatus: "stopped", selectedConfigurationId }) as const;

  assert.deepEqual(repaired(unprepared, "app"), on("app"));
  for (const unknown of [undefined, null, "gone"])
    assert.deepEqual(repaired(unprepared, unknown), unprepared);
  // The default is selected when it is the story's, or the only one.
  assert.deepEqual(repaired(unprepared, "marketing"), on("marketing"));
  assert.deepEqual(
    repaired(unprepared, undefined, configurations.slice(1)),
    on("app"),
  );

  // Prepared, it stays on its own, and what it was used for too. One its
  // setup no longer has is replaced, as when it is prepared again.
  assert.deepEqual(repaired(on("app"), "marketing"), on("app"));
  assert.deepEqual(repaired(on("gone"), "app"), on("marketing"));
  for (const phase of ["idle", "suspended"] as const) {
    const before = {
      ...on("app"),
      lifecycle: {
        phase,
        since: "2026-11-30T10:00:00.000Z",
        status: "idle",
      },
    } as const;
    assert.deepEqual(repaired(before, "marketing"), before);
  }
});

test("reports a selected configuration as running from its target service", () => {
  const state = initialPreviewRuntimeSelection(configurations, "app");
  assert.equal(
    previewRunConfigurationStatus(
      configurations[1],
      [{ service: "app", status: "running" }],
      state,
    ),
    "running",
  );
});

test("treats an intentional clean stop as stopped", () => {
  assert.equal(
    previewRunConfigurationStatus(
      configurations[1],
      [{ exitCode: 0, service: "app", status: "exited" }],
      { desiredStatus: "stopped", selectedConfigurationId: "app" },
    ),
    "stopped",
  );
});

test("treats a container stopped by a signal as stopped, not failed", () => {
  for (const exitCode of [130, 137, 143]) {
    assert.equal(
      previewRunConfigurationStatus(
        configurations[1],
        [{ exitCode, service: "app", status: "exited" }],
        { desiredStatus: "stopped", selectedConfigurationId: "app" },
      ),
      "stopped",
    );
  }
});

test("keeps a restarting configuration starting while its services are stopped", () => {
  assert.equal(
    previewRunConfigurationStatus(
      configurations[1],
      [{ exitCode: 143, service: "app", status: "exited" }],
      {
        desiredStatus: "running",
        selectedConfigurationId: "app",
        lifecycle: {
          phase: "starting",
          status: "pending",
          since: new Date().toISOString(),
        },
      },
    ),
    "starting",
  );
});

test("reports a crash as an error even while starting", () => {
  assert.equal(
    previewRunConfigurationStatus(
      configurations[1],
      [{ exitCode: 1, service: "app", status: "exited" }],
      {
        desiredStatus: "running",
        selectedConfigurationId: "app",
        lifecycle: {
          phase: "starting",
          status: "pending",
          since: new Date().toISOString(),
        },
      },
    ),
    "error",
  );
});

test("reports an unexpected clean exit from the selected service", () => {
  assert.equal(
    previewRunConfigurationStatus(
      configurations[1],
      [{ exitCode: 0, service: "app", status: "exited" }],
      { desiredStatus: "running", selectedConfigurationId: "app" },
    ),
    "error",
  );
});

test("reports unhealthy target services as errors", () => {
  assert.equal(
    previewRunConfigurationStatus(
      configurations[0],
      [{ health: "unhealthy", service: "marketing", status: "running" }],
      { desiredStatus: "running", selectedConfigurationId: "marketing" },
    ),
    "error",
  );
});

test("includes backend dependencies in a web run configuration", () => {
  const manifest = {
    services: [
      { id: "database", kind: "dependency" },
      { id: "backend", kind: "worker", dependsOn: ["database"] },
      {
        id: "app",
        kind: "preview",
        bindings: [
          {
            exposure: "server",
            source: { endpoint: "http", service: "backend" },
            target: { key: "API_URL", type: "environment" },
          },
        ],
      },
    ],
  } as PreviewManifest;
  assert.deepEqual(
    previewRunConfigurationServiceIds(configurations[1], manifest),
    ["app", "backend", "database"],
  );
});

test("starts browser binding sources for a selected web configuration", () => {
  const manifest = {
    services: [
      { id: "database", kind: "dependency" },
      { id: "backend", kind: "worker", dependsOn: ["database"] },
      {
        id: "app",
        kind: "preview",
        bindings: [
          {
            exposure: "browser",
            source: { endpoint: "http", service: "backend" },
            target: { key: "PUBLIC_API_URL", type: "environment" },
          },
        ],
      },
    ],
  } as PreviewManifest;

  assert.deepEqual(
    selectedPreviewRuntimeServiceIds(
      configurations,
      { desiredStatus: "running", selectedConfigurationId: "app" },
      ["database", "backend", "app"],
      manifest,
    ),
    ["app", "backend", "database"],
  );
});

test("does not start a browser for a manifest without a preview service", () => {
  const manifest = {
    services: [{ id: "worker", kind: "worker" }],
  } as PreviewManifest;
  assert.equal(
    shouldStartBrowserPreview([], { desiredStatus: "running" }, manifest),
    false,
  );
});

test("does not start a browser for selected service or terminal runs", () => {
  for (const category of ["service", "terminal"] as const) {
    const configuration = {
      ...configurations[0],
      category,
      previewService: "web",
      services: ["web"],
    };
    assert.equal(
      shouldStartBrowserPreview(
        [configuration],
        initialPreviewRuntimeSelection([configuration], undefined),
        browserPreviewManifest,
      ),
      false,
    );
  }
});

test("starts a browser for the selected web preview", () => {
  const configuration = {
    ...configurations[0],
    category: "web" as const,
    previewService: "web",
    services: ["web"],
  };
  assert.equal(
    shouldStartBrowserPreview(
      [configuration],
      initialPreviewRuntimeSelection([configuration], configuration.id),
      browserPreviewManifest,
    ),
    true,
  );
});

test("does not start a browser when the agent selected no preview", () => {
  const configuration = {
    ...configurations[0],
    category: "web" as const,
    previewService: "web",
    services: ["web"],
  };
  assert.equal(
    shouldStartBrowserPreview(
      [configuration],
      { desiredStatus: "stopped" },
      browserPreviewManifest,
    ),
    false,
  );
});

test("does not infer a browser launch without a selected configuration", () => {
  assert.equal(
    shouldStartBrowserPreview(
      [],
      { desiredStatus: "running" },
      browserPreviewManifest,
    ),
    false,
  );
});

test("does not infer browser previews without a canonical manifest", () => {
  assert.equal(
    shouldStartBrowserPreview([], { desiredStatus: "running" }, undefined),
    false,
  );
  assert.equal(
    shouldStartBrowserPreview(
      configurations,
      initialPreviewRuntimeSelection(configurations, undefined),
      undefined,
    ),
    false,
  );
  const untrustedPreview = {
    ...configurations[0],
    previewService: "marketing",
  };
  assert.equal(
    shouldStartBrowserPreview(
      [untrustedPreview],
      initialPreviewRuntimeSelection([untrustedPreview], undefined),
      undefined,
    ),
    false,
  );
});

test("returns no compose targets when setup has no runtime services", () => {
  assert.deepEqual(
    selectedPreviewRuntimeServiceIds(
      configurations,
      initialPreviewRuntimeSelection(configurations, undefined),
      [],
    ),
    [],
  );
});

test("does not start unrelated compose services for a host-only desktop configuration", () => {
  const desktopConfiguration = {
    id: "desktop",
    name: "Desktop development",
    command: "pnpm dev",
    cwd: ".",
    default: true,
    category: "desktop" as const,
    services: [],
    scopes: ["desktop", "backend"],
  };
  const state = initialPreviewRuntimeSelection(
    [desktopConfiguration],
    undefined,
  );

  assert.deepEqual(
    selectedPreviewRuntimeServiceIds([desktopConfiguration], state, [
      "vitrine",
      "api",
    ]),
    [],
  );
  assert.equal(
    previewRunConfigurationStatus(desktopConfiguration, [], state),
    "stopped",
  );
});

test("selects only explicitly configured runtime services", () => {
  const state = initialPreviewRuntimeSelection(configurations, "app");
  assert.deepEqual(
    selectedPreviewRuntimeServiceIds(configurations, state, [
      "marketing",
      "app",
    ]),
    ["app"],
  );
  assert.deepEqual(
    selectedPreviewRuntimeServiceIds([], state, ["marketing", "app"]),
    [],
  );
});
