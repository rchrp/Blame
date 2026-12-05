type QuitInput = {
  cleanup(): Promise<void>;
  onError(error: unknown): void;
  quit(): void;
};

// Stopping previews, terminals and the engine takes a few seconds. The
// windows go first, so a close reads as done, and the app ends even when a
// step of that cleanup fails: nothing else could end it afterwards.
export async function quitAfterCleanup(
  input: QuitInput & {
    platform: NodeJS.Platform;
    windows: { hide(): void; isFullScreen(): boolean }[];
  },
) {
  for (const window of input.windows) {
    // Hiding a full-screen macOS window leaves its space black.
    if (input.platform === "darwin" && window.isFullScreen()) continue;
    window.hide();
  }
  await cleanupThenQuit(input);
}

export async function cleanupThenQuit(input: QuitInput) {
  try {
    await input.cleanup();
  } catch (error) {
    input.onError(error);
  } finally {
    input.quit();
  }
}
