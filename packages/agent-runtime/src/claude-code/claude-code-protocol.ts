import { createHash } from "node:crypto";
import { statedReset } from "@blame/engine-client/usage-reset";

/**
 * The subset of the Anthropic Messages API that the engine's Anthropic provider
 * sends. The bridge reads it and answers in the same wire format.
 */
export type AnthropicBlock = {
  type: string;
  [key: string]: unknown;
};

export type AnthropicMessage = {
  role: "user" | "assistant";
  content: string | AnthropicBlock[];
};

export type AnthropicTool = {
  name: string;
  description?: string;
  input_schema: Record<string, unknown>;
};

export type MessagesRequest = {
  model: string;
  messages: AnthropicMessage[];
  system?: string | AnthropicBlock[];
  tools?: AnthropicTool[];
  stream?: boolean;
  thinking?: { type?: string; budget_tokens?: number };
  output_config?: { effort?: string };
  /** The effort picked in Blame, carried by the bridge URL. */
  effort?: ClaudeCodeEffort;
};

export type McpContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export type McpToolResult = { content: McpContent[]; isError?: boolean };

export type ClaudeCodeEffort = "low" | "medium" | "high" | "xhigh" | "max";

/** Claude Code prefixes the tools of an MCP server with `mcp__<server>__`. */
export const bridgeMcpServerName = "blame";
export const bridgeToolPrefix = `mcp__${bridgeMcpServerName}__`;

export const claudeCodeEfforts: readonly ClaudeCodeEffort[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export class BridgeRequestError extends Error {
  readonly status: number;
  readonly type: string;

  constructor(message: string, status = 400, type = "invalid_request_error") {
    super(message);
    this.status = status;
    this.type = type;
  }
}

export function parseMessagesRequest(body: unknown): MessagesRequest {
  if (!isRecord(body)) throw new BridgeRequestError("Body must be an object.");
  if (typeof body.model !== "string" || !body.model.trim())
    throw new BridgeRequestError("model is required.");
  if (!Array.isArray(body.messages) || body.messages.length === 0)
    throw new BridgeRequestError("messages must be a non-empty array.");
  const messages = body.messages.map(parseMessage);
  if (messages.at(-1)?.role !== "user")
    throw new BridgeRequestError("The last message must come from the user.");
  return {
    model: body.model.trim(),
    messages,
    system: parseSystem(body.system),
    tools: parseTools(body.tools),
    stream: body.stream === true,
    thinking: isRecord(body.thinking)
      ? (body.thinking as MessagesRequest["thinking"])
      : undefined,
    output_config: isRecord(body.output_config)
      ? (body.output_config as MessagesRequest["output_config"])
      : undefined,
  };
}

export function systemText(request: MessagesRequest) {
  if (!request.system) return "";
  if (typeof request.system === "string") return request.system;
  return request.system
    .flatMap((block) =>
      block.type === "text" && typeof block.text === "string"
        ? [block.text]
        : [],
    )
    .join("\n\n");
}

/** The effort for Claude Code's `--effort`: Blame's pick, else what the client sent. */
export function requestEffort(
  request: MessagesRequest,
): ClaudeCodeEffort | undefined {
  if (request.effort) return request.effort;
  const effort = request.output_config?.effort;
  if (claudeCodeEfforts.includes(effort as ClaudeCodeEffort))
    return effort as ClaudeCodeEffort;
  const thinking = request.thinking;
  if (!thinking || thinking.type === "disabled") return undefined;
  const budget = thinking.budget_tokens ?? 0;
  if (budget >= 32_000) return "xhigh";
  if (budget >= 16_000) return "high";
  if (budget > 0) return "medium";
  return undefined;
}

/** Everything that fixes a Claude Code process: changing any of it needs a new one. */
export function laneSignature(request: MessagesRequest) {
  return sha256(
    JSON.stringify({
      model: request.model,
      effort: requestEffort(request) ?? null,
      system: systemText(request),
      tools: toolSignature(request),
    }),
  );
}

/** The parts of {@link laneSignature}, hashed: which one changed tells why a conversation needed a new process. */
export function laneSignatureParts(request: MessagesRequest) {
  return {
    model: request.model,
    effort: requestEffort(request) ?? null,
    system: sha256(systemText(request)),
    tools: sha256(JSON.stringify(toolSignature(request))),
  };
}

export type LaneSignatureParts = ReturnType<typeof laneSignatureParts>;

/** The parts that differ between two signatures, by name. */
export function changedSignatureParts(before: LaneSignatureParts, after: LaneSignatureParts) {
  return (Object.keys(after) as Array<keyof LaneSignatureParts>).filter((part) => before[part] !== after[part]);
}

function toolSignature(request: MessagesRequest) {
  return (request.tools ?? []).map((tool) => [tool.name, tool.description ?? "", tool.input_schema]);
}

/**
 * The conversation's first message, which a continuation must share. Cache
 * markers are left out: a client moves them from request to request (the
 * engine marks the last two requests' ends, so the first message loses its
 * marker from the third request on) without changing the conversation.
 */
export function conversationRoot(request: MessagesRequest) {
  const first = request.messages[0];
  const blocks = first
    ? messageBlocks(first).map(({ cache_control: _marker, ...block }) => block)
    : [];
  return sha256(JSON.stringify({ role: first?.role, blocks }));
}

export function messageBlocks(message: AnthropicMessage): AnthropicBlock[] {
  return typeof message.content === "string"
    ? [{ type: "text", text: message.content }]
    : message.content;
}

export function toolUseIds(message: AnthropicMessage | undefined) {
  if (!message) return [];
  return messageBlocks(message).flatMap((block) =>
    block.type === "tool_use" && typeof block.id === "string" ? [block.id] : [],
  );
}

export function toolResults(message: AnthropicMessage) {
  return messageBlocks(message).filter(
    (block) =>
      block.type === "tool_result" && typeof block.tool_use_id === "string",
  );
}

/**
 * Builds the first user turn of a new Claude Code process. A fresh
 * conversation is sent as is; a longer history (after a restart, a compaction
 * or a model change) is replayed as a transcript, since Claude Code cannot be
 * seeded with earlier assistant turns.
 */
export function initialUserContent(messages: AnthropicMessage[]) {
  if (messages.length === 1) return userContent(messages[0]);
  const last = messages.at(-1)!;
  const results = toolResults(last);
  const replayLast = results.length > 0;
  const transcript = (history: AnthropicMessage[]) =>
    [
      "<blame_conversation_history>",
      "The conversation so far, replayed because the model session was restarted.",
      "Earlier tool calls already ran; their results are shown below. Do not repeat them unless needed.",
      "",
      ...history.map(transcriptEntry),
      "</blame_conversation_history>",
    ].join("\n");
  if (!replayLast)
    return [
      { type: "text", text: transcript(messages.slice(0, -1)) },
      ...userContent(last),
    ];
  // The last results end the transcript. What is written beside them (a
  // steer, or the client's own instruction, such as a request to summarise
  // the conversation) is the message the model answers, so it follows the
  // transcript as itself. Inside it, behind a closing "continue the task",
  // the model went on working instead of summarising: 29 compactions kept a
  // line of work as the summary (December 2026).
  const beside = userBlocks(last);
  const history = [...messages.slice(0, -1), { ...last, content: results }];
  // The transcript shows images as `[image]`: the last results are the ones
  // the model answers, so their images follow the transcript as real images.
  const images = turnImages({ ...last, content: results });
  const note = images.length ? " The images of the last results follow." : "";
  const close = beside.length
    ? note.trim()
    : `Continue the task from the last tool results.${note}`;
  return [
    {
      type: "text",
      text: close ? `${transcript(history)}\n\n${close}` : transcript(history),
    },
    ...images,
    ...beside,
  ];
}

/** User content Claude Code accepts on stdin: text and images only. */
export function userContent(message: AnthropicMessage): AnthropicBlock[] {
  const blocks = userBlocks(message);
  return blocks.length ? blocks : [{ type: "text", text: "Continue." }];
}

/**
 * What sits next to tool results in a user turn, in the format Claude Code
 * accepts on stdin: user content (a steer, a correction, or the next turn's
 * message after a turn that ended on a tool call), never tool output.
 */
export function userContentBesideToolResults(message: AnthropicMessage): AnthropicBlock[] {
  return userBlocks(message);
}

function userBlocks(message: AnthropicMessage): AnthropicBlock[] {
  return messageBlocks(message).flatMap((block): AnthropicBlock[] => {
    if (block.type === "text" && typeof block.text === "string")
      return block.text ? [{ type: "text", text: block.text }] : [];
    if (block.type === "image" && isRecord(block.source))
      return [{ type: "image", source: block.source }];
    if (block.type === "document" || block.type === "file")
      return [{ type: "text", text: "[Attached file omitted]" }];
    return [];
  });
}

export function mcpToolResult(block: AnthropicBlock): McpToolResult {
  const content: McpContent[] = [];
  const raw = block.content;
  if (typeof raw === "string") content.push({ type: "text", text: raw });
  else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!isRecord(item)) continue;
      if (item.type === "text" && typeof item.text === "string") {
        // A harness result's metadata line and fenced sections read as one
        // text, separated as paragraphs.
        const previous = content.at(-1);
        if (previous?.type === "text") previous.text += `\n\n${item.text}`;
        else content.push({ type: "text", text: item.text });
      } else {
        const image = mcpImage(item);
        if (image) content.push(image);
      }
    }
  }
  if (!content.length) content.push({ type: "text", text: "(no output)" });
  return { content, ...(block.is_error === true ? { isError: true } : {}) };
}

/** An Anthropic base64 image block as MCP image content. */
function mcpImage(block: Record<string, unknown>): McpContent | undefined {
  const source = block.source;
  if (
    block.type !== "image" ||
    !isRecord(source) ||
    source.type !== "base64" ||
    typeof source.data !== "string" ||
    typeof source.media_type !== "string"
  )
    return undefined;
  return { type: "image", data: source.data, mimeType: source.media_type };
}

/**
 * The images of a user turn, attached to it or returned inside its tool
 * results, in the format Claude Code accepts on stdin.
 */
function turnImages(message: AnthropicMessage): AnthropicBlock[] {
  const stdinImage = (block: unknown): AnthropicBlock[] =>
    isRecord(block) && block.type === "image" && isRecord(block.source)
      ? [{ type: "image", source: block.source }]
      : [];
  return messageBlocks(message).flatMap((block) =>
    block.type === "tool_result" && Array.isArray(block.content)
      ? block.content.flatMap(stdinImage)
      : stdinImage(block),
  );
}

/**
 * A request without tools (a title, a commit message) gets no tool notes:
 * naming tools it cannot call makes the model write tool-call markup as text.
 */
export function systemPromptForClaudeCode(request: MessagesRequest) {
  const notes = request.tools?.length
    ? [
        `- Your tools are served under the \`${bridgeToolPrefix}\` prefix: always call them by that full name, such as \`${claudeCodeToolName(request.tools[0]!.name)}\`. A bare name such as \`${bridgeToolName(request.tools[0]!.name)}\` does not exist and the call fails. These instructions name the tools without the prefix.`,
        "- Any working directory, scratchpad or environment section added outside these instructions belongs to the process that relays your requests, not to the user's project. Work only on the workspace described above, through your tools.",
        "- There is no Bash, Grep, Glob or Read tool. `search_code` is the grep (ripgrep: text terms, regex, file lists, counts, context lines, pages) and `read_code` reads files, symbols and line ranges. Use them rather than grep, rg, cat or sed through `run_task`.",
        "- Call independent tools in parallel: put several tool calls in one response instead of one per turn.",
      ]
    : [
        "- You have no tools here. Answer with text only, in the format these instructions ask for. Never write a tool call or function-call markup, even when the request mentions files or commands.",
        "- Any working directory, scratchpad or environment section added outside these instructions belongs to the process that relays your requests, not to the user's project. Ignore it.",
      ];
  return [systemText(request), "", "# Tool and environment notes", ...notes].join("\n");
}

/** The name Claude Code knows a Blame tool by. */
export function claudeCodeToolName(name: string) {
  return `${bridgeToolPrefix}${bridgeToolName(name)}`;
}

export function bridgeToolName(name: string) {
  return name.startsWith(bridgeToolPrefix)
    ? name.slice(bridgeToolPrefix.length)
    : name;
}

/** Rewrites one raw stream event from Claude Code into what the client expects. */
export function clientStreamEvent(event: AnthropicBlock): AnthropicBlock {
  if (
    event.type === "content_block_start" &&
    isRecord(event.content_block) &&
    event.content_block.type === "tool_use" &&
    typeof event.content_block.name === "string"
  ) {
    const block = { ...event.content_block };
    delete block.caller;
    return {
      ...event,
      content_block: { ...block, name: bridgeToolName(block.name as string) },
    };
  }
  return event;
}

export function sseFrame(event: AnthropicBlock) {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/** Folds stream events into one Messages API response for non-streaming calls. */
export function collectMessage(events: AnthropicBlock[]) {
  let message: Record<string, unknown> = {};
  const content: Record<string, unknown>[] = [];
  const partialJson = new Map<number, string>();
  for (const event of events) {
    if (event.type === "message_start" && isRecord(event.message))
      message = { ...event.message };
    else if (event.type === "content_block_start" && isRecord(event.content_block))
      content[Number(event.index)] = { ...event.content_block };
    else if (event.type === "content_block_delta" && isRecord(event.delta)) {
      const index = Number(event.index);
      const block = content[index];
      const delta = event.delta;
      if (!block) continue;
      if (delta.type === "text_delta")
        block.text = `${block.text ?? ""}${String(delta.text ?? "")}`;
      else if (delta.type === "thinking_delta")
        block.thinking = `${block.thinking ?? ""}${String(delta.thinking ?? "")}`;
      else if (delta.type === "signature_delta")
        block.signature = String(delta.signature ?? "");
      else if (delta.type === "input_json_delta")
        partialJson.set(
          index,
          `${partialJson.get(index) ?? ""}${String(delta.partial_json ?? "")}`,
        );
    } else if (event.type === "message_delta") {
      if (isRecord(event.delta)) message = { ...message, ...event.delta };
      if (isRecord(event.usage))
        message.usage = {
          ...(isRecord(message.usage) ? message.usage : {}),
          ...event.usage,
        };
    }
  }
  for (const [index, json] of partialJson) {
    const block = content[index];
    if (block) block.input = json ? JSON.parse(json) : {};
  }
  return { ...message, content: content.filter(Boolean) };
}

export function anthropicError(type: string, message: string) {
  // A used-up plan says when it resets in words ("resets 6:20pm (Europe/
  // Paris)"); the engine reads the instant as `resets_at` (seconds), so the
  // turn fails at once instead of retrying a limit hours away.
  const reset = type === "rate_limit_error" ? statedReset(message) : undefined;
  return {
    type: "error",
    error: {
      type,
      message,
      ...(reset ? { resets_at: Math.ceil(reset.getTime() / 1_000) } : {}),
    },
  };
}

/** Classifies a Claude Code failure into an Anthropic error status and type. */
export function classifyClaudeCodeError(message: string) {
  const text = message.toLowerCase();
  if (
    text.includes("not logged in") ||
    text.includes("/login") ||
    text.includes("authenticat") ||
    text.includes("oauth")
  )
    return { status: 401, type: "authentication_error" };
  if (text.includes("limit") || text.includes("rate"))
    return { status: 429, type: "rate_limit_error" };
  if (text.includes("overloaded")) return { status: 529, type: "overloaded_error" };
  if (text.includes("prompt is too long") || text.includes("context"))
    return { status: 400, type: "invalid_request_error" };
  return { status: 500, type: "api_error" };
}

function transcriptEntry(message: AnthropicMessage) {
  const lines = [`[${message.role}]`];
  for (const block of messageBlocks(message)) {
    if (block.type === "text" && typeof block.text === "string")
      lines.push(block.text);
    // The full name: a long history of bare names led the model to call
    // tools Claude Code does not have, which loses the lane.
    else if (block.type === "tool_use")
      lines.push(
        `[tool call ${String(block.id)}: ${claudeCodeToolName(String(block.name))}] ${JSON.stringify(block.input ?? {})}`,
      );
    else if (block.type === "tool_result")
      lines.push(
        `[tool result ${String(block.tool_use_id)}${block.is_error === true ? " (error)" : ""}]`,
        ...mcpToolResult(block).content.map((item) =>
          item.type === "text" ? item.text : "[image]",
        ),
      );
    else if (block.type === "image") lines.push("[image]");
  }
  return `${lines.join("\n")}\n`;
}

function parseMessage(value: unknown): AnthropicMessage {
  if (
    !isRecord(value) ||
    (value.role !== "user" && value.role !== "assistant") ||
    (typeof value.content !== "string" && !Array.isArray(value.content))
  )
    throw new BridgeRequestError("Each message needs a role and content.");
  return {
    role: value.role,
    content:
      typeof value.content === "string"
        ? value.content
        : value.content.filter(isRecord).map((block) => block as AnthropicBlock),
  };
}

function parseSystem(value: unknown): MessagesRequest["system"] {
  if (typeof value === "string") return value;
  if (Array.isArray(value))
    return value.filter(isRecord).map((block) => block as AnthropicBlock);
  return undefined;
}

function parseTools(value: unknown): AnthropicTool[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((tool) =>
    isRecord(tool) &&
    typeof tool.name === "string" &&
    isRecord(tool.input_schema) &&
    (tool.type === undefined || tool.type === "custom")
      ? [
          {
            name: tool.name,
            description:
              typeof tool.description === "string" ? tool.description : undefined,
            input_schema: tool.input_schema,
          },
        ]
      : [],
  );
}

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
