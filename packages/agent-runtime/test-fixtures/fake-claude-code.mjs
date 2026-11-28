#!/usr/bin/env node
// Imitates `claude --print --input-format stream-json --output-format
// stream-json`: it streams Anthropic events, and when a prompt asks for a
// tool it calls Blame's MCP endpoint and waits for the result.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const mcpUrl = JSON.parse(option("--mcp-config")).mcpServers.blame?.url;
const systemPrompt = readFileSync(option("--system-prompt-file"), "utf8");
const model = option("--model");
const effort = args.includes("--effort") ? option("--effort") : "default";
let messageCount = 0;
// What the scripted conversation's tools answered, in order.
const seen = [];
let mcpReady;
// Called when Blame interrupts a stream this fake left silent on purpose.
let onInterrupt;

const write = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const event = (value) => write({ type: "stream_event", event: value });

write({
  type: "system",
  subtype: "init",
  model,
  mcp_servers: mcpUrl ? [{ name: "blame", status: "connected" }] : [],
});

// Real Claude Code lists the MCP tools as it starts, before any input.
// A list already asked for lands before the model call, as it does in real
// Claude Code, so the answer waits for it; a list not asked for yet does not.
let toolsListed = false;
let toolsListing;
if (mcpUrl) {
  const delay = Number(process.env.FAKE_CLAUDE_MCP_DELAY_MS ?? 0);
  setTimeout(() => {
    mcpReady ??= rpc({ method: "initialize", params: { protocolVersion: "2025-06-18" } });
    void mcpReady.then(() => {
      toolsListing = rpc({ method: "tools/list", params: {} }).then(() => { toolsListed = true; });
    });
  }, delay);
}

// Real Claude Code reads stdin while a turn runs. A user message that
// arrives while a tool call is pending is queued and handed to the model with
// the call's result, as a user message (a `queued_command`); one that arrives
// after the turn is a turn of its own.
const inbox = [];
let wake;
let stdinClosed = false;
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (!line.trim()) return;
  const input = JSON.parse(line);
  if (input.type === "control_request") {
    write({ type: "control_response", response: { subtype: "success", request_id: input.request_id } });
    if (input.request.subtype === "interrupt") onInterrupt?.();
    onInterrupt = undefined;
    return;
  }
  inbox.push(input);
  wake?.();
});
lines.on("close", () => {
  stdinClosed = true;
  wake?.();
});

async function nextInput() {
  while (!inbox.length) {
    if (stdinClosed) return undefined;
    await new Promise((resolve) => (wake = resolve));
    wake = undefined;
  }
  return inbox.shift();
}

/** The user messages queued during the tool call that just returned, as the model reads them. */
function queuedUserText() {
  return inbox
    .splice(0)
    .map((input) =>
      input.message.content
        .map((block) => (block.type === "image" ? `[image ${block.source.media_type}]` : block.text))
        .join(" "),
    )
    .join(" / ");
}

for (let input = await nextInput(); input; input = await nextInput()) {
  const content = input.message.content;
  const text = content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n");
  if (text.includes("check the pages")) {
    // The conversation `fixtures/engine-requests.json` records, as the
    // engine's mock model played it: two calls at once, one more, an answer.
    const result = (called) => called.content.map((item) => item.text).join(" ");
    streamMessage(
      [
        { type: "tool_use", id: "toolu_01A0", name: "mcp__blame__preview", input: {} },
        { type: "tool_use", id: "toolu_01A1", name: "mcp__blame__preview", input: {} },
      ],
      [],
      "tool_use",
    );
    const queued = () => {
      const said = queuedUserText();
      return said ? [`user said: ${said}`] : [];
    };
    const first = await Promise.all([
      callNamed("preview", "toolu_01A0", { path: "/" }),
      callNamed("preview", "toolu_01A1", { path: "/about" }),
    ]);
    seen.push(...first.map(result), ...queued());
    streamMessage([{ type: "tool_use", id: "toolu_01B0", name: "mcp__blame__preview", input: {} }], [], "tool_use");
    seen.push(result(await callNamed("preview", "toolu_01B0", { path: "/contact" })), ...queued());
    streamText(`All three pages render. seen: ${seen.join(" / ")}`);
  } else if (text.includes("use tool")) {
    const id = `toolu_${++messageCount}`;
    // "late": message_stop comes in its own write after the terminal
    // message_delta, as real Claude Code's can.
    await streamMessage([
      { type: "tool_use", id, name: "mcp__blame__echo", input: {} },
    ], [{ type: "input_json_delta", partial_json: '{"value":"ping"}' }], "tool_use", text.includes("late") ? 300 : 0);
    const result = await callTool(id, { value: "ping" });
    const said = queuedUserText();
    streamText(
      `tool said: ${result.content.map((item) => (item.type === "image" ? `[image ${item.mimeType}]` : item.text)).join(" ")}${said ? ` | user said: ${said}` : ""}`,
    );
  } else if (text.includes("please cut")) {
    // A dropped connection: Claude Code closes the partial answer, then
    // retries the same request on its own.
    streamPartial("partial");
    write({ type: "system", subtype: "api_retry", attempt: 1, retry_delay_ms: 10, error: "unknown" });
    if (text.includes("later")) await new Promise((resolve) => setTimeout(resolve, 300));
    streamText("retried answer");
  } else if (text.includes("please drop")) {
    streamPartial("partial");
    // "later": the client asks again before Claude Code reports that it gave up.
    if (text.includes("later")) await new Promise((resolve) => setTimeout(resolve, 300));
    write({ type: "result", subtype: "success", is_error: true, result: "API Error: Connection error." });
    continue;
  } else if (text.includes("please refuse")) {
    // Claude Code answers its own tool call (a timeout), then goes on alone.
    const id = `toolu_${++messageCount}`;
    streamMessage([{ type: "tool_use", id, name: "mcp__blame__echo", input: {} }], [], "tool_use");
    write({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: true, content: "sent no response for 300s" }] } });
    streamText("went on alone");
  } else if (text.includes("please stall")) {
    streamPartial("partial", false);
    onInterrupt = () => {
      event({ type: "content_block_stop", index: 0 });
      event({ type: "message_delta", delta: { stop_reason: null }, usage: { output_tokens: 2 } });
      event({ type: "message_stop" });
      write({ type: "result", subtype: "error_during_execution", is_error: true, result: "undefined" });
    };
    continue;
  } else if (text.includes("please hang")) {
    onInterrupt = () =>
      write({ type: "result", subtype: "error_during_execution", is_error: true, result: "undefined" });
    continue;
  } else if (text.includes("fail")) {
    write({ type: "result", subtype: "success", is_error: true, result: "Claude AI usage limit reached" });
    continue;
  } else {
    await toolsListing;
    const images = content.filter((block) => block.type === "image").length;
    streamText(
      `echo(${model}): ${text} | effort: ${effort} | system: ${systemPrompt.split("\n")[0]} | mcp: ${mcpUrl ? "blame" : "none"}${mcpUrl ? ` | tools: ${toolsListed ? "listed" : "missing"}` : ""}${images ? ` | images: ${images}` : ""}`,
    );
  }
  write({ type: "result", subtype: "success", is_error: false, result: "" });
}

function streamPartial(text, closed = true) {
  event({
    type: "message_start",
    message: { id: `msg_${++messageCount}`, type: "message", role: "assistant", model, content: [], usage: { input_tokens: 3, output_tokens: 1 } },
  });
  event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
  if (!closed) return;
  event({ type: "content_block_stop", index: 0 });
  event({ type: "message_stop" });
}

function streamText(text) {
  streamMessage([{ type: "text", text: "" }], [{ type: "text_delta", text }], "end_turn");
}

function streamMessage(blocks, deltas, stopReason, stopDelayMs = 0) {
  event({
    type: "message_start",
    message: { id: `msg_${++messageCount}`, type: "message", role: "assistant", model, content: [], usage: { input_tokens: 3, output_tokens: 1 } },
  });
  blocks.forEach((block, index) => {
    event({ type: "content_block_start", index, content_block: { ...block, caller: { type: "direct" } } });
    for (const delta of deltas) event({ type: "content_block_delta", index, delta });
    event({ type: "content_block_stop", index });
  });
  event({ type: "message_delta", delta: { stop_reason: stopReason }, usage: { output_tokens: 5 } });
  if (!stopDelayMs) return event({ type: "message_stop" });
  return new Promise((resolve) =>
    setTimeout(() => resolve(event({ type: "message_stop" })), stopDelayMs),
  );
}

async function callTool(toolUseId, input) {
  mcpReady ??= rpc({ method: "initialize", params: { protocolVersion: "2025-06-18" } });
  await mcpReady;
  const listed = await rpc({ method: "tools/list", params: {} });
  if (!listed.result.tools.some((tool) => tool.name === "echo"))
    throw new Error("echo tool is missing");
  const called = await rpc({
    method: "tools/call",
    params: { name: "echo", arguments: input, _meta: { "claudecode/toolUseId": toolUseId } },
  });
  return called.result;
}

async function callNamed(name, toolUseId, input) {
  mcpReady ??= rpc({ method: "initialize", params: { protocolVersion: "2025-06-18" } });
  await mcpReady;
  const called = await rpc({
    method: "tools/call",
    params: { name, arguments: input, _meta: { "claudecode/toolUseId": toolUseId } },
  });
  return called.result;
}

async function rpc(body) {
  const response = await fetch(mcpUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: Math.random(), ...body }),
  });
  const text = await response.text();
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    const data = text.split("\n").find((line) => line.startsWith("data: "));
    return JSON.parse(data.slice(6));
  }
  return JSON.parse(text);
}
