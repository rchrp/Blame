// What a Blame server says of its machine (`server.status`), so an epic's
// orchestrator on the person's computer knows what a story placed there
// gets: its system, processor, memory and NVIDIA GPUs. Read once, when the
// server starts; a GPU without its driver, or no `nvidia-smi`, is none.

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { arch, cpus, platform, totalmem } from "node:os";
import { promisify } from "node:util";
import type { StoryServerMachine } from "@blame/agent-runtime/engine-protocol";

const execFileAsync = promisify(execFile);

export async function readServerMachine(): Promise<StoryServerMachine> {
  // Linux on ARM names no model: Node says "unknown", which tells nothing.
  const cpu = cpus()[0]
    ?.model.trim()
    .replace(/^unknown$/iu, "");
  return {
    os: await systemName(),
    arch: arch(),
    ...(cpu ? { cpu } : {}),
    memoryGb: Math.round(totalmem() / 2 ** 30),
    gpus: await nvidiaGpus(),
  };
}

async function systemName() {
  if (platform() !== "linux")
    return (
      { darwin: "macOS", win32: "Windows" }[platform() as string] ?? platform()
    );
  try {
    const release = await readFile("/etc/os-release", "utf8");
    const pretty = /^PRETTY_NAME="?([^"\n]+)"?$/mu.exec(release)?.[1];
    return pretty?.trim() || "Linux";
  } catch {
    return "Linux";
  }
}

/** `name, memory (MiB)` per line, as `nvidia-smi` prints them. */
export function parseNvidiaGpus(text: string) {
  return text
    .split("\n")
    .map((line) => line.split(",").map((part) => part.trim()))
    .filter(([name]) => name)
    .map(([name, memory]) => {
      const memoryMb = Number(memory);
      return {
        name: name!,
        ...(Number.isFinite(memoryMb) && memoryMb > 0 ? { memoryMb } : {}),
      };
    });
}

async function nvidiaGpus() {
  try {
    const { stdout } = await execFileAsync(
      "nvidia-smi",
      ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
      { timeout: 5_000 },
    );
    return parseNvidiaGpus(stdout);
  } catch {
    return [];
  }
}
