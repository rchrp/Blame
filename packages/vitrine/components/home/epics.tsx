import { ScrollReveal } from "@/components/scroll-reveal";
import { AppShot } from "./app-shot";
import home from "./home.module.css";
import { Orb, type OrbPaletteName } from "./orb";
import { SectionHeader } from "./section";
import styles from "./epics.module.css";

// Epics: the real orchestrator at work on Halde's goal, laid on the page
// itself: the goal, the stories it created, the ones still running, and a
// message on its way in the composer. Behind it, three orbs lit like
// working stories (orb.tsx), each in a colour of its own, its glass and
// glow showing, dimmed and blurred, through the app's window.

const orbs: { palette: OrbPaletteName; turn: number; start: number; slot: string }[] = [
  { palette: "violet", turn: 7, start: 0.1, slot: styles.violet },
  { palette: "amber", turn: 9, start: 0.55, slot: styles.amber },
  { palette: "emerald", turn: 8, start: 0.85, slot: styles.emerald },
];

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

      <div className={`${home.wide} ${home.media} ${styles.stage}`}>
        {orbs.map((orb) => (
          <Orb
            key={orb.slot}
            palette={orb.palette}
            turn={orb.turn}
            start={orb.start}
            maxRatio={1.5}
            className={`${styles.orb} ${orb.slot}`}
          />
        ))}
        {/* The window's glass stays out of the reveal: a fading parent
            would switch its blur off until the fade ends. */}
        <div className={styles.window}>
          <ScrollReveal distance={16}>
            <AppShot shot="epic" bare className={styles.shot} sizes="(min-width: 75rem) 70rem, 96vw" />
          </ScrollReveal>
        </div>
      </div>
    </section>
  );
}
