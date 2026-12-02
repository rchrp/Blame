import styles from "./app-shot.module.css";

// Blame itself, as it really looks: screens of the real app working on
// Halde, the story's sample app, captured from blame-demo-motion's demo
// mode (scripts/capture-halde.mjs, cropped by scripts/export-app-shots.sh).
// Each shot is served at 2x with a 1x copy for small screens.

// Each shot's size in CSS pixels of the app's 1680 × 1050 window.
const shots = {
  preview: [1680, 1050],
  backlog: [1680, 1050],
  diff: [1095, 535],
  environment: [1060, 730],
  check: [880, 390],
  note: [900, 155],
  actions: [422, 182],
  epic: [1245, 695],
  practices: [780, 750],
  stacks: [776, 526],
  models: [358, 270],
  mcp: [784, 596],
  pip: [400, 520],
} as const;

export type AppShotName = keyof typeof shots;

export function AppShot({
  shot,
  className,
  sizes = "(min-width: 48rem) 50vw, 90vw",
  window,
  bare,
}: {
  shot: AppShotName;
  className?: string;
  sizes?: string;
  // A whole window, with its rounder corners; otherwise a part of one.
  window?: boolean;
  // Laid straight on the page, without a frame: the shot has no background
  // of its own (export-app-shots.sh keys it out).
  bare?: boolean;
}) {
  const [width, height] = shots[shot];
  return (
    // eslint-disable-next-line @next/next/no-img-element -- pre-sized captures, served as they are
    <img
      className={[styles.shot, className].filter(Boolean).join(" ")}
      data-window={window || undefined}
      data-bare={bare || undefined}
      src={`/art/app/${shot}.webp`}
      srcSet={`/art/app/${shot}-small.webp ${Math.min(width, 1200)}w, /art/app/${shot}.webp ${Math.min(width * 2, 2400)}w`}
      sizes={sizes}
      width={width}
      height={height}
      alt=""
      aria-hidden="true"
      decoding="async"
      loading="lazy"
    />
  );
}
