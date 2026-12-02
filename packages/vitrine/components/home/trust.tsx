import { ScrollReveal } from "@/components/scroll-reveal";
import { parallelAgentProviders, ProviderLogo } from "@/components/provider-logos";
import home from "./home.module.css";
import styles from "./trust.module.css";

// The trust: one centred card, as Apple frames privacy, under a closed glass
// bud (rendered in three.js, blame-demo-motion src/art): yours, kept whole.
// Free, open source, no account, on your computer, with the AI you already
// pay for. Blame Cloud gets one quiet line under it.

export function TrustSection() {
  return (
    <section id="trust" aria-labelledby="trust-title" className={home.section}>
      <ScrollReveal className={`${home.frame} ${styles.card}`} distance={24}>
        {/* eslint-disable-next-line @next/next/no-img-element -- decorative render */}
        <img className={styles.bud} src="/art/flower-bud.webp" alt="" decoding="async" loading="lazy" />
        <h2 id="trust-title" className={styles.title}>
          Your computer. Your code. <br className={styles.break} />
          Your plan.
        </h2>
        <p className={styles.body}>
          Blame is free and open source, for macOS, Windows and Linux. There&rsquo;s no
          account to create, and agents send your code only to the AI provider
          you connect.
        </p>
        <div className={styles.providers}>
          <p className={styles.providersLabel}>
            Your Claude or ChatGPT plan, an API key, or a local model
          </p>
          <div className={styles.logos}>
            {parallelAgentProviders.map((provider) => (
              <ProviderLogo key={provider.name} provider={provider} className={styles.logo} />
            ))}
          </div>
        </div>
      </ScrollReveal>
      <p className={`${home.footnote} ${styles.cloud}`}>
        Want previews in the cloud, or deploys to Vercel? Blame Cloud is a paid option.{" "}
        <a href="/cloud" className={home.link}>
          Learn more ›
        </a>
      </p>
    </section>
  );
}
