import { ScrollReveal } from "@/components/scroll-reveal";
import { AppShot } from "./app-shot";
import home from "./home.module.css";
import { SectionHeader } from "./section";
import styles from "./epics.module.css";

// Epics: a goal becomes tasks, as orbs of light, each in its own sphere
// (rendered in three.js, blame-demo-motion src/art), over the real
// orchestrator at work on Halde's goal: the tasks it created, the one in
// the epic's branch, the ones still running.

export function EpicsSection() {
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
        {/* eslint-disable-next-line @next/next/no-img-element -- decorative render */}
        <img className={styles.orbs} src="/art/orb-split.webp" alt="" decoding="async" loading="lazy" />
        <AppShot shot="epic" className={styles.shot} sizes="(min-width: 75rem) 70rem, 92vw" />
      </ScrollReveal>
    </section>
  );
}
