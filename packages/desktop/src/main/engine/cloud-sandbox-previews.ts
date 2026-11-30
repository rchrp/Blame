// The preview sessions of Cloud Sandbox stories, as the app wakes their
// sandboxes (cloud-story-sandbox.ts): found, created from the account's
// preview setup and the project's preview variables (its files are not
// sent: the sandbox gets the project's Git bundle instead), resumed, read.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { hostGitCommand } from "../host-git.ts";
import { agentGithubAccessLevel } from "../ipc/agent-github-access-ipc.ts";
import type { PreviewService } from "../preview-runtime/preview-service.ts";
import type { CloudSandboxDeps } from "./cloud-story-sandbox.ts";

const execFileAsync = promisify(execFile);

export function cloudSandboxes(
  previews: PreviewService,
): Pick<CloudSandboxDeps, "previews" | "git" | "githubAccess"> {
  return {
    githubAccess: agentGithubAccessLevel,
    previews: {
      find: async (storyId) =>
        (await previews.findForUserStory(storyId, "vercel-compose")).session ??
        null,
      create: async (story, projectPath, setup) => {
        if (!story.consentAt)
          throw new Error(
            "Agree to send this project to Blame's cloud first: start a Cloud Sandbox preview once.",
          );
        return previews.create({
          userStoryId: story.storyId,
          profile: "vercel-compose",
          previewManifest: setup.previewManifest as never,
          accountSetup: { databaseMode: setup.databaseMode },
          agentServer: true,
          cloudUploadConsentAt: story.consentAt,
          operationId: randomUUID(),
          localPath: projectPath,
        });
      },
      command: (sessionId, command) =>
        previews.command(sessionId, command as never, randomUUID()),
      get: (sessionId) => previews.get(sessionId),
    },
    git: async (cwd, args) =>
      (
        await execFileAsync(hostGitCommand(), args, {
          cwd,
          maxBuffer: 16 * 1024 * 1024,
        })
      ).stdout,
  };
}
