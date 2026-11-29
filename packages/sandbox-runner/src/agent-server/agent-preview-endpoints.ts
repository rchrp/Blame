import { chmod, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agentServerSandbox } from "@blame/preview-runtime";

// A Cloud Sandbox story's agent drives its preview from inside the sandbox:
// its headless Chrome reaches the services where the runner's gateway does,
// with no capability (they are on the same machine). Each time the runner
// works out the preview's endpoints, it tells the agent where they are, in
// a file of the agent's home only it and the runner read.

export const agentEndpointsFile = join(
  agentServerSandbox.home,
  "preview-endpoints.json",
);

type Endpoints = {
  revision: number;
  primaryRouteId: string;
  routes: Array<{
    routeId: string;
    serviceId: string;
    endpointId: string;
    logicalPort: number;
    targetHost: string;
    targetPort: number;
  }>;
};

/** Never fails the preview: an agent without the file finds no page. */
export async function shareEndpointsWithAgent(
  endpoints: Endpoints,
  file = agentEndpointsFile,
) {
  try {
    // Only once the agent's home exists (a sandbox that runs its agent).
    if (!(await stat(join(file, "..")).catch(() => undefined))) return;
    const next = `${file}.next`;
    await writeFile(
      next,
      `${JSON.stringify({
        revision: endpoints.revision,
        primaryRouteId: endpoints.primaryRouteId,
        routes: endpoints.routes.map(
          ({
            routeId,
            serviceId,
            endpointId,
            logicalPort,
            targetHost,
            targetPort,
          }) => ({
            routeId,
            serviceId,
            endpointId,
            logicalPort,
            targetHost,
            targetPort,
          }),
        ),
      })}\n`,
      { mode: 0o644 },
    );
    await chmod(next, 0o644);
    await rename(next, file);
  } catch {
    // The preview's own work goes on.
  }
}
