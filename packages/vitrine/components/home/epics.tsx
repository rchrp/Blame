"use client";

import { Check, GitBranch, GitMerge, LoaderCircle } from "lucide-react";
import { useRef, useState } from "react";
import { ScrollReveal } from "@/components/scroll-reveal";
import home from "./home.module.css";
import { SectionHeader } from "./section";
import { useScrollProgress } from "./use-scroll-progress";
import styles from "./epics.module.css";

// Epics: a goal becomes tasks, as orbs of light, each in its own sphere
// (rendered in three.js, blame-demo-motion src/art); as the section scrolls, each task's
// checks pass and it is merged into the epic's branch, one after the other.
// The last merge, into main, waits for you.

const tasks = [
  { title: "Winter Light series in the hero", model: "Claude Sonnet 5.5", tier: "Balanced" },
  { title: "Show what's left of each edition", model: "Claude Haiku 5.5", tier: "Cheaper" },
  { title: "Gift cards at checkout", model: "Claude Opus 5.5", tier: "Smarter" },
  { title: "A faster checkout", model: "GPT-6.2", tier: "Balanced" },
];

type TaskState = "running" | "passed" | "merged";

const stateLabels: Record<TaskState, string> = {
  running: "Working",
  passed: "Checks passed",
  merged: "In the epic branch",
};

export function EpicsSection() {
  const flowRef = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(0);

  // Eight steps: each task passes its checks, then is merged.
  useScrollProgress(flowRef, (progress) => setStep(Math.min(8, Math.floor(progress * 9.5))), {
    start: 0.75,
    end: 0.55,
  });

  const stateOf = (index: number): TaskState =>
    step >= index * 2 + 2 ? "merged" : step >= index * 2 + 1 ? "passed" : "running";
  const merged = tasks.filter((_, index) => stateOf(index) === "merged").length;

  return (
    <section id="epics" aria-labelledby="epics-title" className={home.section}>
      <div className={home.inner}>
        <SectionHeader
          eyebrow="Orchestrator"
          id="epics-title"
          title="Hand it a whole goal."
          lead="The orchestrator splits an epic into tasks and runs them. A task joins the epic's branch only when its checks pass. The last merge is yours."
        />
      </div>

      <ScrollReveal className={`${home.wide} ${home.tile} ${home.media} ${styles.tile}`} distance={24}>
        <div ref={flowRef} className={styles.flow} aria-hidden="true">
          <div className={styles.goal}>
            {/* eslint-disable-next-line @next/next/no-img-element -- decorative render */}
            <img className={styles.orbs} src="/art/orb-split.webp" alt="" decoding="async" loading="lazy" />
            <span className={styles.goalLabel}>Your goal</span>
            <p className={styles.goalText}>
              Get the site ready for the Oslo exhibition: the new series in
              the hero, edition badges, gift cards and a faster checkout.
            </p>
          </div>

          <div className={styles.epic}>
            <p className={styles.epicHead}>
              <GitBranch strokeWidth={1.75} />
              <code>epic/oslo-exhibition</code>
              <span className={styles.epicCount}>
                {merged} of {tasks.length} merged
              </span>
            </p>
            <ul className={styles.tasks}>
              {tasks.map((task, index) => {
                const state = stateOf(index);
                return (
                  <li key={task.title} className={styles.task} data-state={state}>
                    <span className={styles.taskIcon}>
                      {state === "running" ? (
                        <LoaderCircle strokeWidth={2} />
                      ) : state === "passed" ? (
                        <Check strokeWidth={2.25} />
                      ) : (
                        <GitMerge strokeWidth={2} />
                      )}
                    </span>
                    <span className={styles.taskText}>
                      <span className={styles.taskTitle}>{task.title}</span>
                      <span className={styles.taskModel}>
                        {task.model} · {task.tier}
                      </span>
                    </span>
                    <span className={styles.taskState}>{stateLabels[state]}</span>
                  </li>
                );
              })}
            </ul>
            <div className={styles.final} data-ready={merged === tasks.length || undefined}>
              <span>
                <code>epic/oslo-exhibition</code> → <code>main</code>
              </span>
              <span className={styles.finalButton}>
                {merged === tasks.length ? "Ready for your merge" : "Waiting for the tasks"}
              </span>
            </div>
          </div>
        </div>
      </ScrollReveal>
    </section>
  );
}
