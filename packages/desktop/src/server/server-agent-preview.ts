// The agent's preview tools on a Blame server, for a story's local preview:
// its readiness, its container logs, and DevTools on a headless Chrome of
// the server's (headless-preview-browser.ts) instead of the app's hidden
// window. They work with no app attached. A Direct story's own app and a
// cloud preview stay the app's to show.

import { join } from "node:path";
import type { PreviewDevtoolsTarget } from "../main/preview-browser/preview-browser-manager.ts";
import { redactForWorktree } from "../main/preview-environment/secret-redaction.ts";
import { configureAgentBrowserHome } from "../main/preview-runtime/agent-browser-cli.ts";
import { localPreviewCurrentUrl } from "../main/preview-runtime/local/local-preview-state.ts";
import { previewDevtoolsService } from "../main/preview-runtime/preview-devtools-service.ts";
import {
  PreviewHarnessService,
  workspaceHarnessDependencies,
  type PreviewHarnessInput,
} from "../main/preview-runtime/preview-harness-service.ts";
import { previewLogService } from "../main/preview-runtime/preview-log-service.ts";
import type { PreviewService } from "../main/preview-runtime/preview-service.ts";
import { resolveWorkspacePath } from "../main/workspace-runtime.ts";
import { HeadlessPreviewBrowser } from "./headless-preview-browser.ts";

type Request = PreviewHarnessInput & {
  arguments?: Record<string, unknown>;
  sessionId?: string;
  toolName?: string;
};

export type ServerAgentPreview = ReturnType<typeof serverAgentPreview>;

/**
 * A Cloud Sandbox's own preview, which the runner runs next to the agent:
 * where its services are (the runner says), and its state and logs (the
 * API says, for this server's story only).
 */
export type CloudAgentPreview = {
  url(): Promise<string | undefined>;
  findForUserStory(storyId: string): Promise<{ session?: unknown }>;
  logs(storyId: string): Promise<unknown>;
};

export function serverAgentPreview(
  dataDirectory: string,
  cloud?: CloudAgentPreview,
) {
  configureAgentBrowserHome(join(dataDirectory, "agent-browser"));
  const browser = new HeadlessPreviewBrowser({
    profile: join(dataDirectory, "agent-browser-profile"),
  });
  // Cloud previews are the app's, but a Cloud Sandbox's own.
  const previews = {
    findForUserStory: async (storyId: string) =>
      cloud ? cloud.findForUserStory(storyId) : {},
  } as unknown as PreviewService;
  const harness = (request: Request) =>
    new PreviewHarnessService(previews, {
      ...workspaceHarnessDependencies,
      browserTarget: ({ scope }) => target(scope ?? request.scope, request),
    });

  // The scope's page is the preview's own URL, served on this computer.
  async function target(
    scope: string | undefined,
    request: Request,
  ): Promise<PreviewDevtoolsTarget> {
    const availability = browser.availability();
    if (!availability.available)
      return { available: false, error: availability.message, loading: false };
    if (!request.worktree || !scope)
      return { available: false, loading: false };
    const url = cloud
      ? await cloud.url()
      : await localPreviewCurrentUrl(
          resolveWorkspacePath(request.worktree),
        ).catch(() => undefined);
    if (!url) return { available: false, loading: false, scope };
    return {
      available: true,
      currentUrl: url,
      id: scope,
      loading: false,
      previewOrigin: new URL(url).origin,
      scope,
    };
  }

  return {
    previewDevtools: async (request: Request, signal?: AbortSignal) => {
      const state = await harness(request).target({ ...request, signal });
      if (!state.available)
        previewDevtoolsService.disposeScope(request.scope ?? "");
      return state;
    },
    previewDevtoolsCall: async (request: Request, signal?: AbortSignal) => {
      const scope = request.scope ?? "";
      const preview = await harness(request).inspect({ ...request, signal });
      if (!preview.available || !preview.currentUrl) {
        previewDevtoolsService.disposeScope(scope);
        return {
          content: [
            { type: "text", text: `${preview.message} (${preview.reason})` },
          ],
          isError: true,
          structuredContent: { preview },
        };
      }
      const currentUrl = preview.currentUrl;
      return previewDevtoolsService.call({
        arguments: request.arguments ?? {},
        currentUrl,
        openEndpoint: () =>
          browser.openEndpoint(scope, currentUrl, preview.previewOrigin),
        pageIdentity: preview.id,
        previewOrigin: preview.previewOrigin,
        scope,
        signal,
        toolName: String(request.toolName ?? ""),
        worktree: String(request.worktree ?? ""),
      });
    },
    // The agent reads the logs: the preview's secret values stay out.
    previewContainerLogs: async (request: Request, signal?: AbortSignal) => {
      const preview = await harness(request).inspect({ ...request, signal });
      const storyId = (request as { storyId?: string }).storyId;
      const logs =
        cloud && storyId
          ? { ...((await cloud.logs(storyId)) as object), preview }
          : await previewLogService.read(
              { ...request, signal } as never,
              preview,
            );
      return request.worktree
        ? redactForWorktree(request.worktree, logs)
        : logs;
    },
    close: () => browser.close(),
  };
}
