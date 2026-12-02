"use client";

import { useEffect, useRef, useState } from "react";
import home from "./home.module.css";
import { SectionHeader } from "./section";
import styles from "./collision.module.css";

// The catch with parallel agents today: separate worktrees, one shared app.
// One terminal stands for the stack they all share; once it is on screen,
// three agents write to it, one line at a time, and break each other.

type Line = { agent: 1 | 2 | 3; text: string; kind: "command" | "ok" | "error" };

const lines: Line[] = [
  { agent: 1, kind: "command", text: "pnpm dev" },
  { agent: 1, kind: "ok", text: "Ready on localhost:3000" },
  { agent: 2, kind: "command", text: "pnpm dev" },
  { agent: 2, kind: "error", text: "Error: port 3000 is already in use" },
  { agent: 3, kind: "command", text: "pnpm db:migrate" },
  { agent: 3, kind: "error", text: 'error: relation "orders" already exists' },
  { agent: 3, kind: "command", text: "pnpm test:e2e" },
  { agent: 3, kind: "error", text: "Tested agent 1's app, not its own" },
];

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
        const next = () => {
          setShown((count) => {
            if (count + 1 < lines.length) timer = window.setTimeout(next, 420);
            return count + 1;
          });
        };
        timer = window.setTimeout(next, 250);
      },
      { threshold: 0.5 },
    );
    observer.observe(terminal);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, []);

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

      <div ref={terminalRef} className={`${home.frame} ${home.media} ${styles.terminal}`} aria-hidden="true">
        <div className={styles.bar}>
          <span className={styles.dots}>
            <span />
            <span />
            <span />
          </span>
          <span className={styles.title}>localhost:3000 · postgres · docker compose</span>
        </div>
        <div className={styles.log}>
          {lines.map((line, index) => (
            <p key={index} className={styles.line} data-kind={line.kind} data-shown={index < shown || undefined}>
              <span className={styles.agent} data-agent={line.agent}>
                agent {line.agent}
              </span>
              <span className={styles.text}>
                {line.kind === "command" ? <span className={styles.prompt}>$ </span> : null}
                {line.text}
              </span>
            </p>
          ))}
        </div>
      </div>
    </section>
  );
}
