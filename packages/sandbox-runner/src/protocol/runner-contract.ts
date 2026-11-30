import type {
  AgentProjectSandboxSource,
  ComponentPreviewSandboxCursor,
  PreviewEnvironmentSecrets,
  PreviewExecutionPlan,
  RuntimeObservation,
  RuntimeProtocolHandshake,
  RuntimeSelection,
  SourceArtifact,
} from "@blame/preview-runtime";

export const runnerProtocolVersion = 3;

export type RunnerUploadTarget = {
  expiresAt: string;
  headers: Record<string, string>;
  url: string;
};

export type RunnerEndpointMap = {
  revision: number;
  primaryRouteId: string;
  routes: Array<{
    routeId: string;
    serviceId: string;
    endpointId: string;
    protocol: "http" | "https" | "ws" | "wss";
    logicalPort: number;
    targetHost: string;
    targetPort: number;
    sandboxPort: number;
    basePathMode: "root" | "explicit-prefix";
    externallyCompatible: boolean;
  }>;
  supportsWebSocket: boolean;
  integratedPreviewRequired: boolean;
  incompatibilityReasons: string[];
};

export type RunnerPreviewStartResult = {
  observation: RuntimeObservation;
  endpoints: RunnerEndpointMap;
};

export type RunnerRequest = (
  | { operation: "handshake" }
  | {
      operation: "surface-action";
      serviceId: string;
      arguments: Record<string, unknown>;
    }
  | { operation: "resume-host"; sessionId: string; generation: number }
  | {
      operation: "prepare-engine";
      plan: PreviewExecutionPlan;
      environment?: PreviewEnvironmentSecrets;
      browserBindingUrls?: Record<string, string>;
      routeIds?: Record<string, string>;
      capabilityPublicKey?: string;
      sessionId?: string;
      generation?: number;
    }
  | {
      operation: "start-preview";
      plan: PreviewExecutionPlan;
      environment?: PreviewEnvironmentSecrets;
      selection: RuntimeSelection;
      browserBindingUrls?: Record<string, string>;
      routeIds?: Record<string, string>;
      capabilityPublicKey?: string;
      sessionId: string;
      generation: number;
    }
  | {
      operation: "warm-baseline";
      plan: PreviewExecutionPlan;
      source: SourceArtifact;
      sessionId: string;
      generation: number;
    }
  | { operation: "sanitize-snapshot" }
  | { operation: "start-services"; selection: RuntimeSelection }
  | { operation: "stop-services" }
  | { operation: "inspect"; probeServices?: boolean }
  | { operation: "endpoints" }
  | { operation: "logs"; cursor?: string; serviceId?: string }
  | {
      operation: "source-import";
      source: SourceArtifact;
      preserveWarmCaches?: boolean;
    }
  | {
      operation: "source-export-prepare";
      revision: string;
      artifactId: string;
    }
  | {
      operation: "source-export-upload";
      artifactId: string;
      upload: RunnerUploadTarget;
    }
  | { operation: "source-export-ack"; revision: string }
  | {
      operation: "exec";
      command: string;
      args: string[];
      cwd: string;
      environment?: Record<string, string>;
      timeoutMs?: number;
    }
  | {
      operation: "component-preview-start";
      nodeArguments: string[];
      port: number;
      routeId: string;
    }
  | {
      operation: "component-preview-output";
      cursor?: ComponentPreviewSandboxCursor;
    }
  | { operation: "component-preview-stop" }
  | {
      operation: "agent-server-start";
      // Given when no server runs yet: a running one keeps its own.
      api?: { url: string; token: string };
      storyId: string;
      routeId: string;
      // A story's agent starts before any preview: the sandbox's session
      // and its gateway's key come with it.
      sessionId: string;
      generation: number;
      capabilityPublicKey: string;
    }
  | {
      // `agent-project-import`, when the workspace has no project yet, then
      // `agent-server-start`.
      operation: "agent-launch";
      project?: AgentProjectSandboxSource;
      api: { url: string; token: string };
      storyId: string;
      routeId: string;
      sessionId: string;
      generation: number;
      capabilityPublicKey: string;
    }
  | { operation: "agent-server-status" }
  | { operation: "agent-server-stop" }
  | {
      operation: "agent-project-import";
      gitName?: string;
      gitEmail?: string;
      downloadUrl?: string;
      sha256?: string;
      size?: number;
      github?: { repository: string; token: string };
      storyId: string;
      targetBranch?: string;
      branch: string;
    }
  | { operation: "agent-project-status" }
  | { operation: "agent-project-export"; branch: string }
  | {
      operation: "agent-project-export-upload";
      upload: {
        url: string;
        headers: Record<string, string>;
        expiresAt: string;
      };
    }
) & { fencingToken: number };

export type RunnerSuccess<T = unknown> = { ok: true; result: T };
export type RunnerFailure = {
  ok: false;
  error: { code: string; message: string };
};
export type RunnerResponse<T = unknown> = RunnerSuccess<T> | RunnerFailure;

export function runnerHandshake(input: {
  runnerVersion: string;
  imageDigest: string;
  capabilities: RuntimeProtocolHandshake["capabilities"];
}): RuntimeProtocolHandshake {
  return {
    protocolVersion: runnerProtocolVersion,
    runnerVersion: input.runnerVersion,
    imageDigest: input.imageDigest,
    capabilities: input.capabilities,
  };
}
