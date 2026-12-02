/* eslint-disable @next/next/no-img-element -- exported screens of a drawn
   website, with their own sizes; next/image would add nothing here. */
import styles from "./halde.module.css";

// Halde, the sample app the story's visuals show as "your app": a landscape
// photographer's portfolio that sells prints in small editions, so orders
// and a database of its own make sense. It is a real page, built and
// exported as images in blame-demo-motion (halde/, scripts/export-halde.mjs;
// see DESIGN.md). Each task's copy shows that task's change:
// - winter: US-12, the Winter Light series in the hero;
// - dark: US-13, the whole site in a dark theme;
// - editions: US-14, what's left of each edition on the prints;
// - exhibition and aurora: other tasks' changes, seen in the wall of copies.
// It is decorative: the copy around it says what it shows.

export type HaldeVariant = "base" | "dark" | "editions" | "winter" | "exhibition" | "aurora";

export function HaldeSite({
  className,
  sizes = "(min-width: 48rem) 40vw, 90vw",
  variant = "base",
}: {
  className?: string;
  // How wide the screen shows, for the browser to pick a file.
  sizes?: string;
  variant?: HaldeVariant;
}) {
  return (
    <img
      className={[styles.shot, className].filter(Boolean).join(" ")}
      src={`/art/halde/${variant}.webp`}
      srcSet={`/art/halde/${variant}-small.webp 800w, /art/halde/${variant}.webp 1600w`}
      sizes={sizes}
      width={1600}
      height={1000}
      alt=""
      aria-hidden="true"
      decoding="async"
      loading="lazy"
    />
  );
}
