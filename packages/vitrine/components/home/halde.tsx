/* eslint-disable @next/next/no-img-element -- decorative photos inside a
   drawn website, sized by their frame; next/image would add nothing here. */
import styles from "./halde.module.css";

// Halde, the sample app the story's visuals show as "your app": a landscape
// photographer's portfolio that sells prints in small editions, so orders
// and a database of its own make sense. Each task's copy shows that task's
// change (see DESIGN.md):
// - winter: US-12, the Winter Light series in the hero;
// - dark: US-13, the whole site in a dark theme;
// - editions: US-14, what's left of each edition on the prints;
// - exhibition and aurora: other tasks' changes, seen in the wall of copies.
// Photos are free Unsplash photos (sources in DESIGN.md). Everything is sized
// in container units, so a copy reads the same at any width. It is
// decorative: the copy around it says what it shows.

export type HaldeVariant = "base" | "dark" | "editions" | "winter" | "exhibition" | "aurora";

type Hero = { photo: string; kicker: string; title: string; meta: string };

const heroes: Record<HaldeVariant, Hero> = {
  base: { photo: "lofoten", kicker: "New series", title: "Northern Lines", meta: "Lofoten, 2026 · 24 photographs" },
  dark: { photo: "lofoten", kicker: "New series", title: "Northern Lines", meta: "Lofoten, 2026 · 24 photographs" },
  editions: { photo: "lofoten", kicker: "New series", title: "Northern Lines", meta: "Lofoten, 2026 · 24 photographs" },
  winter: { photo: "bluehour", kicker: "New series", title: "Winter Light", meta: "Senja, 2026 · 18 photographs" },
  exhibition: { photo: "dune-hero", kicker: "Exhibition · Oslo, March", title: "Sand & Silence", meta: "Namib, 2025 · 30 prints" },
  aurora: { photo: "aurora-violet", kicker: "New series", title: "Night Bloom", meta: "Tromsø, 2026 · 12 photographs" },
};

type Print = { photo: string; title: string; place: string; price: string; left?: "few" | "none" };

const prints: Print[] = [
  { photo: "dune", title: "Dune", place: "Namib", price: "$180", left: "few" },
  { photo: "aurora", title: "Aurora", place: "Senja", price: "$220" },
  { photo: "wave", title: "Tide", place: "Iceland", price: "$160", left: "none" },
  { photo: "roses", title: "Roses", place: "Studio", price: "$140" },
];

export function HaldeSite({ className, variant = "base" }: { className?: string; variant?: HaldeVariant }) {
  const hero = heroes[variant];
  const editions = variant === "editions";
  return (
    <div className={[styles.container, className].filter(Boolean).join(" ")} aria-hidden="true">
      <div className={styles.app} data-variant={variant}>
        <header className={styles.nav}>
          <span className={styles.logo}>Halde</span>
          <span className={styles.links}>
            <span data-active>Work</span>
            <span>Editions</span>
            <span>Journal</span>
            <span>About</span>
          </span>
          <span className={styles.bag}>Bag · 2</span>
        </header>

        <section className={styles.hero}>
          <img className={styles.heroPhoto} src={`/art/photos/${hero.photo}.webp`} alt="" decoding="async" loading="lazy" />
          <div className={styles.heroCopy}>
            <p className={styles.kicker}>{hero.kicker}</p>
            <p className={styles.title}>{hero.title}</p>
            <p className={styles.meta}>{hero.meta}</p>
          </div>
        </section>

        <section className={styles.prints}>
          {prints.map((print) => (
            <figure key={print.title} className={styles.print} data-left={editions ? print.left : undefined}>
              <span className={styles.frame}>
                <img src={`/art/photos/${print.photo}.webp`} alt="" decoding="async" loading="lazy" />
                {editions && print.left ? (
                  <span className={styles.badge} data-left={print.left}>
                    {print.left === "few" ? "3 of 25 left" : "Sold out"}
                  </span>
                ) : null}
              </span>
              <figcaption>
                <span className={styles.printTitle}>
                  {print.title}, <em>{print.place}</em>
                </span>
                <span className={styles.price}>{print.price}</span>
              </figcaption>
            </figure>
          ))}
        </section>
      </div>
    </div>
  );
}
