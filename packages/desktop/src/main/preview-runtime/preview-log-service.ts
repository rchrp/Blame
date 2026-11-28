import { callWorkspace } from "../workspace-client.ts";
import { PreviewLogService } from "./preview-log-reader.ts";

export { PreviewLogService } from "./preview-log-reader.ts";

export const previewLogService = new PreviewLogService((input) =>
  callWorkspace("workspace.readProjectServiceLogs", input),
);
