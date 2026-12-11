import { describeEdit, describeRead, describeSearch } from "./describe-code.ts"
import { describeWebResearch } from "./describe-web-research.ts"
import { describePlan } from "./describe-plan.ts"
import { describeSubAgents } from "../sub-agents/describe-sub-agents.ts"
import { runAgentsTool } from "../sub-agents/sub-agents-view.ts"
import {
  describeBlameConfigure,
  describeBlameInspect,
  describeBlameRepair,
} from "./describe-blame.ts"
import { describePreviewEnvironment } from "./describe-preview-environment.ts"
import {
  describeCommand,
  describeFinish,
  describeGraph,
  describeOther,
  describePreview,
  describeQuestion,
  describeSkill,
} from "./describe-run.ts"
import {
  describeComponentPreview,
  describePreviewDevtools,
  isPreviewDevtoolsTool,
} from "./describe-preview-devtools.ts"
import {
  describeProposal,
  describeStoryRead,
  describeStorySearch,
} from "./describe-story-history.ts"
import {
  cancelledByPerson,
  num,
  record,
  str,
  textOf,
} from "./tool-call-values.ts"
import type { ToolCallSource, ToolCallView } from "./tool-call-view.ts"

export type ToolCallActivity = {
  id?: string
  kind: string
  title: string
  detail: string
  toolName?: string
  status?: string
}

const describers: Record<string, (source: ToolCallSource) => ToolCallView> = {
  read_code: describeRead,
  inspect_code: describeRead,
  outline_code: describeRead,
  search_code: describeSearch,
  get_relation_context: describeSearch,
  edit_code: describeEdit,
  write_file: describeEdit,
  apply_change: describeEdit,
  review_change: describeEdit,
  run_task: describeCommand,
  inspect_run: describeCommand,
  validate_change: describeCommand,
  search_web: describeWebResearch,
  read_web_page: describeWebResearch,
  skills: describeSkill,
  ask_question: describeQuestion,
  ask_followup_question: describeQuestion,
  update_plan: describePlan,
  finish_task: describeFinish,
  submit_and_exit: describeFinish,
  attempt_completion: describeFinish,
  search_user_stories: describeStorySearch,
  read_user_story: describeStoryRead,
  propose_user_stories: describeProposal,
  propose_project_stack: describeProposal,
  [runAgentsTool]: describeSubAgents,
  get_preview_devtools: describePreview,
  open_component_preview: describeComponentPreview,
  get_preview_container_logs: describePreview,
  repair_preview_initialization: describePreview,
  preview_environment: describePreviewEnvironment,
  blame_inspect: describeBlameInspect,
  blame_configure: describeBlameConfigure,
  blame_repair: describeBlameRepair,
  get_code_minimal_context: describeGraph,
  get_code_review_context: describeGraph,
  get_code_impact_radius: describeGraph,
  get_code_architecture_overview: describeGraph,
  get_code_graph_status: describeGraph,
  update_code_graph: describeGraph,
}

// Reads a tool activity as stored in the conversation. The detail is the
// JSON written by the agent flow: { toolName, input, output, update, durationMs }.
export function toolCallSource(
  activity: ToolCallActivity,
  running: boolean
): ToolCallSource {
  const parsed = parseDetail(activity.detail)
  const raw = record(parsed.raw)
  const toolName =
    str(parsed.toolName) ??
    str(raw.toolName) ??
    str(record(raw.toolCall).name) ??
    activity.toolName ??
    toolNameFromTitle(activity.title)
  return {
    toolName,
    input: parsed.input,
    output: parsed.output,
    update: parsed.update,
    running,
    durationMs: num(parsed.durationMs),
    title: activity.title,
    kind: activity.kind,
    detail: activity.detail,
    replyShown: parsed.replyShown === true,
    failed: !running && activity.status === "failed",
  }
}

export function describeToolCall(source: ToolCallSource): ToolCallView {
  // A call waiting for the person's decision reads like the call, so they
  // see exactly what they allow (a command, a URL, a source), plus a chip.
  const waiting =
    source.kind === "approval" && describers[source.toolName ?? ""]
      ? describeToolCall({ ...source, kind: "tool", running: true })
      : undefined
  if (waiting)
    return {
      ...waiting,
      chips: [
        { label: "needs your approval", tone: "warning" },
        ...waiting.chips,
      ],
    }
  if (source.kind !== "tool") {
    const text = textOf(source.detail)
    const isJson = source.detail.trim().startsWith("{")
    return {
      family: "other",
      verb: source.title,
      chips: [],
      bodies:
        text && !isJson && text.text !== source.title
          ? [{ type: "text", text: text.text }]
          : [],
      failed: false,
    }
  }
  const describe =
    describers[source.toolName ?? ""] ??
    (isPreviewDevtoolsTool(source.toolName)
      ? describePreviewDevtools
      : describeOther)
  let view: ToolCallView
  try {
    view = describe(source)
  } catch {
    // A payload this view does not understand should never break the
    // conversation: fall back to the generic presentation.
    view = describeOther(source)
  }
  if (source.failed && cancelledByPerson(source.output))
    return asCancelled(view, source)
  // The helper agents' view says a refusal itself ("Did not start"): an
  // ordinary step, not a failure.
  return source.failed && source.toolName !== runAgentsTool
    ? asFailed(view, source)
    : view
}

// The person stopped the turn: the call is not a failure but cancelled, in
// grey like the stopped turn, without the engine's sentence as an error.
function asCancelled(view: ToolCallView, source: ToolCallSource): ToolCallView {
  const message = String(source.output).trim()
  return {
    ...view,
    failed: false,
    chips: [
      { label: "Cancelled", tone: "neutral" },
      ...view.chips.filter((chip) => chip.tone !== "danger"),
    ],
    bodies: view.bodies.filter(
      (body) =>
        !(body.type === "error" && body.message.trim() === message) &&
        !(body.type === "text" && body.text.trim() === message)
    ),
  }
}

// A call the engine recorded as failed is drawn failed, even when its result
// is plain text the view does not read ("Web search is busy…"): that text
// becomes the error, in place of the same text shown as output. A view that
// already says the failure is left as it is.
function asFailed(view: ToolCallView, source: ToolCallSource): ToolCallView {
  if (view.failed) return view
  const message =
    typeof source.output === "string" ? source.output.trim() : undefined
  if (!message || view.bodies.some((body) => body.type === "error"))
    return { ...view, failed: true }
  return {
    ...view,
    failed: true,
    bodies: [
      { type: "error", message },
      ...view.bodies.filter(
        (body) => body.type !== "text" || body.text.trim() !== message
      ),
    ],
  }
}

function parseDetail(detail: string): Record<string, unknown> {
  try {
    return record(JSON.parse(detail))
  } catch {
    return {}
  }
}

function toolNameFromTitle(title: string) {
  return title.match(
    /(?:Tool (?:finished|started|updated|used): )?([\w-]+)$/u
  )?.[1]
}
