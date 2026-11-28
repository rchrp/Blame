// The approvals that wait for a person on this Blame server. An agent's
// call that needs Allow or Deny waits in the engine host for as long as the
// server runs, whether an app is attached or not; the inbox lists them for
// an app that attaches later, tells the attached apps, and is where a phone
// notification will come from (`ApprovalNotifier`). It is kept in a file: a
// call still waiting when the server stopped is said to have expired, since
// its turn ended with the server.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { EngineApprovalChange } from "@blame/agent-runtime/engine";

export type ApprovalEntry = {
  session: string;
  call: string;
  tool?: string;
  state: "pending" | "approved" | "denied" | "abandoned" | "expired";
  askedAt: string;
  settledAt?: string;
};

/** Who hears of a call that waits: the attached apps today, a phone later. */
export type ApprovalNotifier = (entry: ApprovalEntry) => void;

/** Settled calls kept for an app that attaches later. */
const keptSettled = 50;

export class ApprovalInbox {
  private readonly file: string;
  private readonly notify: ApprovalNotifier;
  private entries: ApprovalEntry[];

  constructor(file: string, notify: ApprovalNotifier) {
    this.file = file;
    this.notify = notify;
    const now = new Date().toISOString();
    this.entries = readEntries(file).map((entry) =>
      entry.state === "pending"
        ? { ...entry, state: "expired", settledAt: now }
        : entry,
    );
    this.save();
  }

  change(change: EngineApprovalChange) {
    const key = (entry: ApprovalEntry) =>
      entry.session === change.session && entry.call === change.call;
    if (change.state === "pending") {
      const entry: ApprovalEntry = {
        session: change.session,
        call: change.call,
        tool: change.tool,
        state: "pending",
        askedAt: change.at,
      };
      this.entries = [...this.entries.filter((item) => !key(item)), entry];
      this.save();
      this.notify(entry);
      return;
    }
    const found = this.entries.find(key);
    if (!found) return;
    Object.assign(found, { state: change.state, settledAt: change.at });
    this.save();
    this.notify(found);
  }

  /** The calls that wait first, then the latest settled ones. */
  list(): ApprovalEntry[] {
    return [
      ...this.entries.filter((entry) => entry.state === "pending"),
      ...this.entries.filter((entry) => entry.state !== "pending").reverse(),
    ];
  }

  private save() {
    const pending = this.entries.filter((entry) => entry.state === "pending");
    const settled = this.entries
      .filter((entry) => entry.state !== "pending")
      .slice(-keptSettled);
    this.entries = [...settled, ...pending];
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const next = `${this.file}.next`;
    writeFileSync(
      next,
      `${JSON.stringify({ version: 1, entries: this.entries }, null, 2)}\n`,
      {
        mode: 0o600,
      },
    );
    renameSync(next, this.file);
  }
}

function readEntries(file: string): ApprovalEntry[] {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as {
      entries?: ApprovalEntry[];
    };
    return Array.isArray(value.entries) ? value.entries : [];
  } catch {
    return [];
  }
}
