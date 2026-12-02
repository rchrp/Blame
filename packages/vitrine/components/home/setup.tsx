import { FileSearch, GitCommitHorizontal, PencilLine, type LucideIcon } from "lucide-react";
import { ScrollReveal } from "@/components/scroll-reveal";
import { PreviewEnvironmentCard } from "./blame-ui";
import home from "./home.module.css";
import { Strong } from "./section";
import styles from "./setup.module.css";

// The how: Blame reads the project once and writes down how it runs. Text
// on the left, the Preview Environment page on the right, then three short
// facts about that setup.

const facts: { icon: LucideIcon; lead: string; rest: string }[] = [
  { icon: FileSearch, lead: "Read once.", rest: "A setup agent learns how your project runs." },
  { icon: PencilLine, lead: "Yours to edit.", rest: "It all sits on the Preview Environment page." },
  { icon: GitCommitHorizontal, lead: "Checked on every commit.", rest: "A validator holds it to fixed rules." },
];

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
          </p>
        </ScrollReveal>
        <ScrollReveal className={`${home.tile} ${styles.tile}`} delay={120} distance={24}>
          <PreviewEnvironmentCard className={styles.card} />
        </ScrollReveal>
      </div>

      <div className={`${home.wide} ${styles.facts}`}>
        {facts.map(({ icon: Icon, lead, rest }, index) => (
          <ScrollReveal key={lead} delay={index * 90} distance={16}>
            <Icon aria-hidden="true" className={styles.factIcon} strokeWidth={1.5} />
            <p className={home.caption}>
              <Strong>{lead}</Strong> {rest}
            </p>
          </ScrollReveal>
        ))}
      </div>
    </section>
  );
}
