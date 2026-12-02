"use client";

import { useRef } from "react";
import { ScrollReveal } from "@/components/scroll-reveal";
import { BrowserFrame } from "./browser-frame";
import home from "./home.module.css";
import { HaldeSite, type HaldeVariant } from "./halde";
import { SectionHeader } from "./section";
import { useScrollProgress } from "./use-scroll-progress";
import styles from "./parallel.module.css";

// The scale: a wall of running copies of the same app, one per task, each
// with its own change, drifting sideways as the page scrolls. Then a card
// that holds only two numbers about what an idle copy costs (measured in
// the README).

const rows: HaldeVariant[][] = [
  ["winter", "base", "dark", "exhibition", "editions", "aurora", "winter"],
  ["aurora", "editions", "winter", "dark", "base", "exhibition", "dark"],
  ["dark", "exhibition", "base", "winter", "aurora", "editions", "base"],
];

export function ParallelSection() {
  const wallRef = useRef<HTMLDivElement>(null);
  useScrollProgress(
    wallRef,
    (progress) => wallRef.current?.style.setProperty("--drift", String(progress - 0.5)),
    { start: 1, end: 0 },
  );

  return (
    <section id="parallel" aria-labelledby="parallel-title" className={home.section}>
      <div className={home.inner}>
        <SectionHeader
          eyebrow="Parallel"
          id="parallel-title"
          title="Run as many as you like."
          lead="Every task has its own app, so none can step on another. Queue the backlog, and each story starts as soon as it can."
        />
      </div>

      <div ref={wallRef} className={`${home.media} ${styles.wall}`} aria-hidden="true">
        {rows.map((row, rowIndex) => (
          <div key={rowIndex} className={styles.row} data-row={rowIndex}>
            {row.map((variant, index) => (
              <BrowserFrame
                key={index}
                className={styles.copy}
                address={`localhost:${46021 + (rowIndex * row.length + index) * 2}`}
              >
                <HaldeSite variant={variant} sizes="22rem" />
              </BrowserFrame>
            ))}
          </div>
        ))}
      </div>

      <ScrollReveal className={`${home.card} ${styles.numbers}`} distance={16}>
        <div>
          <p className={styles.small}>After</p>
          <p className={styles.big}>5 minutes</p>
          <p className={styles.caption}>without use, a preview pauses and uses almost no memory</p>
        </div>
        <div>
          <p className={styles.small}>About</p>
          <p className={styles.big}>1 second</p>
          <p className={styles.caption}>to wake it when you come back</p>
        </div>
      </ScrollReveal>
    </section>
  );
}
