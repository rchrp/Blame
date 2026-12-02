import { MousePointer2 } from "lucide-react";
import { ScrollReveal } from "@/components/scroll-reveal";
import { AppShot } from "./app-shot";
import { BrowserFrame } from "./browser-frame";
import home from "./home.module.css";
import { HaldeSite } from "./halde";
import { LaptopSequence } from "./laptop-sequence";
import { SectionHeader, Strong } from "./section";
import styles from "./review.module.css";

// The check: a laptop that opens in the dark as the page scrolls, Blame on
// its screen (laptop-sequence.tsx; the model is CC BY, credited under it),
// then how the agent checks its work and how you decide.

export function ReviewSection() {
  return (
    <section id="review" aria-labelledby="review-title" className={home.section}>
      <div className={home.inner}>
        <SectionHeader
          eyebrow="Review"
          id="review-title"
          title="Open the app. Then read the diff."
          lead="When an agent finishes, its app is ready to try. Click through the change like a user would, with the diff beside it."
        />
      </div>

      <LaptopSequence />
      <p className={styles.credit}>
        Laptop model:{" "}
        <a href="https://sketchfab.com/3d-models/macbook-pro-m3-16-inch-2024-8e34fc2b303144f78490007d91ff57c4">
          &ldquo;macbook pro M3 16 inch 2024&rdquo;
        </a>{" "}
        by jackbaeten,{" "}
        <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>
      </p>

      <div className={`${home.wide} ${styles.tiles}`}>
        <ScrollReveal as="article" distance={16}>
          <div className={`${home.tile} ${styles.tile}`} aria-hidden="true">
            <AgentCheck />
          </div>
          <p className={`${home.caption} ${styles.caption}`}>
            <Strong>It checks its own work.</Strong> The agent tries its app in a real
            browser, and the required checks run again before it hands back.
          </p>
        </ScrollReveal>
        <ScrollReveal as="article" delay={120} distance={16}>
          <div className={`${home.tile} ${styles.tile}`} aria-hidden="true">
            <Decision />
          </div>
          <p className={`${home.caption} ${styles.caption}`}>
            <Strong>You decide.</Strong> Merge, open a PR, or send it back with a
            note. Nothing reaches your branch without you.
          </p>
        </ScrollReveal>
      </div>
    </section>
  );
}

// The agent in the task's app, and what it reported in Blame.
function AgentCheck() {
  return (
    <div className={styles.check}>
      <BrowserFrame className={styles.checkBrowser} address="localhost:46025">
        <HaldeSite variant="editions" />
        <MousePointer2 className={styles.cursor} strokeWidth={1.5} />
      </BrowserFrame>
      <AppShot shot="check" className={styles.checkReport} sizes="(min-width: 48rem) 36vw, 80vw" />
    </div>
  );
}

// A note to send back, and the merge, as Blame shows them: the buttons sit
// on the tile itself, as they sit on the app's window.
function Decision() {
  return (
    <div className={styles.decision}>
      <AppShot shot="note" sizes="(min-width: 48rem) 36vw, 80vw" />
      <AppShot shot="actions" bare className={styles.actions} sizes="(min-width: 48rem) 20vw, 45vw" />
    </div>
  );
}
