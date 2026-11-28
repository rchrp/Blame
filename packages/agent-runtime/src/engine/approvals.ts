// The calls that wait for the person's Allow or Deny in the engine host. The
// pending call shows in the conversation, and the person's decision settles
// it. A decision that reaches the host before the engine's request does is
// kept for a minute. `onApproval` hears each wait and how it was settled
// (a Blame server lists them while no app is attached).

import type { HostParamsOf } from "@blame/engine-client";

type Decision = "approved" | "denied";

/** An approval waits for the person, or was settled (its turn may have ended first). */
export type EngineApprovalChange = {
  session: string;
  call: string;
  at: string;
} & (
  | { state: "pending"; tool: string }
  | { state: "approved" | "denied" | "abandoned" }
);

export class ApprovalWaits {
  private readonly waiting = new Map<string, (decision: Decision) => void>();
  private readonly early = new Map<string, Decision>();
  private readonly onApproval?: (change: EngineApprovalChange) => void;

  constructor(onApproval?: (change: EngineApprovalChange) => void) {
    this.onApproval = onApproval;
  }

  /** The person's decision; one that arrives first waits a minute for its call. */
  resolve(session: string, call: string, decision: Decision) {
    const key = approvalKey(session, call);
    const settle = this.waiting.get(key);
    if (settle) {
      settle(decision);
      return;
    }
    // The record reached the window before the engine's request reached us.
    this.early.set(key, decision);
    setTimeout(() => this.early.delete(key), 60_000).unref?.();
  }

  wait(
    params: HostParamsOf<"host/approval">,
    signal: AbortSignal,
  ): Promise<{ decision: Decision }> {
    const key = approvalKey(params.session, params.call);
    const early = this.early.get(key);
    if (early) {
      this.early.delete(key);
      return Promise.resolve({ decision: early });
    }
    const told = { session: params.session, call: params.call };
    const tell = (change: EngineApprovalChange) => {
      try {
        this.onApproval?.(change);
      } catch {}
    };
    const at = () => new Date().toISOString();
    tell({ ...told, at: at(), state: "pending", tool: params.tool.name });
    return new Promise((resolve) => {
      this.waiting.set(key, (decision) => {
        this.waiting.delete(key);
        tell({ ...told, at: at(), state: decision });
        resolve({ decision });
      });
      signal.addEventListener(
        "abort",
        () => {
          if (!this.waiting.delete(key)) return;
          tell({ ...told, at: at(), state: "abandoned" });
        },
        { once: true },
      );
    });
  }

  /** The host stops: every call still waiting is denied. */
  denyAll() {
    for (const settle of [...this.waiting.values()]) settle("denied");
    this.waiting.clear();
  }
}

function approvalKey(session: string, call: string) {
  return `${session}\u0000${call}`;
}
