"use client";

import { useEffect, useRef, useState } from "react";
import home from "./home.module.css";
import { SectionHeader } from "./section";
import styles from "./collision.module.css";

// The catch with parallel agents today: separate worktrees, one shared app.
// One terminal window, split in three panes, one per agent and worktree.
// Once it is on screen their commands run in turn, and each one runs into
// what the others started: the port, the database, the server.

type Pane = { agent: number; folder: string; branch: string };

const panes: Pane[] = [
  { agent: 1, folder: "halde-us-12", branch: "story/us-12-winter-light" },
  { agent: 2, folder: "halde-us-13", branch: "story/us-13-dark-theme" },
  { agent: 3, folder: "halde-us-14", branch: "story/us-14-editions" },
];

type Line = { pane: 0 | 1 | 2; kind: "command" | "out" | "ok" | "error" | "prompt"; text: string };

// In the order they run.
const lines: Line[] = [
  { pane: 0, kind: "command", text: "pnpm dev" },
  { pane: 0, kind: "out", text: "▲ Next.js 16.4.3" },
  { pane: 0, kind: "out", text: "- Local: http://localhost:3000" },
  { pane: 0, kind: "ok", text: "✓ Ready in 1.2s" },
  { pane: 1, kind: "command", text: "pnpm dev" },
  { pane: 1, kind: "error", text: "Error: listen EADDRINUSE: address already in use :::3000" },
  { pane: 1, kind: "prompt", text: "" },
  { pane: 2, kind: "command", text: "pnpm db:migrate" },
  { pane: 2, kind: "error", text: 'error: relation "editions" already exists' },
  { pane: 2, kind: "command", text: "pnpm test:e2e" },
  { pane: 2, kind: "out", text: "Running 4 tests on http://localhost:3000" },
  { pane: 2, kind: "error", text: "✘ editions.spec.ts › shows what's left" },
  { pane: 2, kind: "out", text: "3 failed, 1 passed (6.1s)" },
  { pane: 2, kind: "prompt", text: "" },
];

// Between two lines, in milliseconds: a command takes a moment to answer.
const pause = (line: Line | undefined) => (line?.kind === "command" ? 650 : 260);

export function CollisionSection() {
  const terminalRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(0);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal || typeof IntersectionObserver === "undefined") {
      setShown(lines.length);
      return;
    }
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let timer = 0;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        if (reduced) {
          setShown(lines.length);
          return;
        }
        let count = 0;
        const next = () => {
          count += 1;
          setShown(count);
          if (count < lines.length) timer = window.setTimeout(next, pause(lines[count - 1]));
        };
        timer = window.setTimeout(next, 300);
      },
      { threshold: 0.5 },
    );
    observer.observe(terminal);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, []);

  const last = lines.length - 1;

  return (
    <section aria-labelledby="collision-title" className={home.section}>
      <div className={home.inner}>
        <SectionHeader
          eyebrow="The catch"
          id="collision-title"
          title={
            <>
              Three agents. <br />
              One localhost:3000.
            </>
          }
          lead="Worktrees split the code. The port, the database and the Docker stack stay shared, so agents break each other's work."
        />
      </div>

      <div ref={terminalRef} className={`${home.wide} ${home.media} ${styles.window}`} aria-hidden="true">
        <div className={styles.bar}>
          <span className={styles.lights}>
            <span />
            <span />
            <span />
          </span>
          <span className={styles.title}>halde — zsh</span>
        </div>
        <div className={styles.panes}>
          {panes.map((pane, paneIndex) => (
            <div key={pane.agent} className={styles.pane}>
              <p className={styles.paneHead}>
                <span>Agent {pane.agent}</span>
                <code>{pane.branch}</code>
              </p>
              <div className={styles.log}>
                {lines.map((line, index) =>
                  line.pane === paneIndex ? (
                    <p key={index} className={styles.line} data-kind={line.kind} data-shown={index < shown || undefined}>
                      {line.kind === "command" || line.kind === "prompt" ? (
                        <>
                          <span className={styles.prompt}>{pane.folder} %</span> {line.text}
                          {index === last ? <span className={styles.cursor} /> : null}
                        </>
                      ) : (
                        line.text
                      )}
                    </p>
                  ) : null,
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
