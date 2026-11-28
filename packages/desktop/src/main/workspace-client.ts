// How the main process reaches the workspace server: in this process, as
// the app has always run it, or on the Blame server the app is connected
// to, where the worktrees and previews then live. Nothing in the main
// process calls the workspace server's functions without going through
// here (or workspace-ipc.ts, which calls this).

import {
  callWorkspaceMethod,
  type WorkspaceInput,
  type WorkspaceMethod,
  type WorkspaceResult,
} from "./workspace-methods.ts";

/** A Blame server the app is connected to (`server-connection.ts`). */
export type WorkspaceServerConnection = {
  request<Result>(
    method: string,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<Result>;
};

let server: WorkspaceServerConnection | undefined;

/** From now on the workspace methods run on this server, not here. */
export function useWorkspaceServer(connection: WorkspaceServerConnection) {
  server = connection;
}

/** Whether a Blame server runs the workspace, rather than this process. */
export function workspaceOnServer() {
  return server !== undefined;
}

export function callWorkspace<M extends WorkspaceMethod>(
  method: M,
  input: WorkspaceInput<M>,
  signal?: AbortSignal,
): Promise<WorkspaceResult<M>> {
  return server
    ? server.request<WorkspaceResult<M>>(method, input, signal)
    : callWorkspaceMethod(method, input);
}
