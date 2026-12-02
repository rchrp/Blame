import { ScrollReveal } from "@/components/scroll-reveal";
import { AppShot } from "./app-shot";
import home from "./home.module.css";
import styles from "./setup.module.css";

// The how: Blame reads the project once and writes down how it runs. Text
// on the left, the real Preview Environment page on the right, as Blame
// wrote it down for Halde.

export function SetupSection() {
  return (
    <section id="setup" aria-labelledby="setup-title" className={home.section}>
      <div className={`${home.wide} ${styles.split}`}>
        <ScrollReveal distance={16}>
          <p className={home.eyebrow}>Setup</p>
          <h2 id="setup-title" className={home.headline}>
            It learns your project once.
          </h2>
          <p className={home.lead}>
            No scripts to write. Blame reads your code and writes down how it
            runs: the app, its services, the install, the migrations, the seed.
            You can edit it, and it is checked again on every commit.
          </p>
        </ScrollReveal>
        <ScrollReveal className={`${home.tile} ${styles.tile}`} delay={120} distance={24}>
          <AppShot shot="environment" className={styles.card} sizes="(min-width: 60rem) 45rem, 130vw" />
        </ScrollReveal>
      </div>
    </section>
  );
}
