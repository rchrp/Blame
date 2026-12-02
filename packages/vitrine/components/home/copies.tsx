"use client";

import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { BrowserFrame } from "./browser-frame";
import home from "./home.module.css";
import { HaldeSite, type HaldeVariant } from "./halde";
import { SectionHeader } from "./section";
import styles from "./copies.module.css";

// The idea, the story's signature: your app, in one window, splits into
// three running copies, one per task, each showing its own change, branch,
// containers and database. On wide screens the section holds still while
// the scroll plays it; on phones, and with reduced motion, it shows the
// three copies as they end up.

type Copy = {
  slot: "left" | "middle" | "right";
  variant: HaldeVariant;
  title: string;
  branch: string;
  port: string;
};

const copies: Copy[] = [
  {
    slot: "left",
    variant: "winter",
    title: "Winter Light series in the hero",
    branch: "story/us-12-winter-light",
    port: "46021",
  },
  {
    slot: "middle",
    variant: "dark",
    title: "Dark theme for the site",
    branch: "story/us-13-dark-theme",
    port: "46023",
  },
  {
    slot: "right",
    variant: "editions",
    title: "Show what's left of each edition",
    branch: "story/us-14-editions",
    port: "46025",
  },
];

const captions: ReactNode[] = [
  <>
    <strong>Your app,</strong> as it runs on your computer today.
  </>,
  <>
    <strong>Three tasks.</strong> Three copies of your app, each on its own branch.
  </>,
  <>
    <strong>Nothing shared.</strong> Each copy has its own ports, containers and database.
  </>,
];

export function CopiesSection() {
  const stageRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    gsap.registerPlugin(ScrollTrigger);
    const media = gsap.matchMedia();
    media.add("(min-width: 48rem) and (prefers-reduced-motion: no-preference)", () => {
      stage.dataset.mode = "pinned";
      playCopies(stage);
      return () => {
        stage.dataset.mode = "static";
      };
    });
    return () => media.revert();
  }, []);

  return (
    <section id="idea" aria-labelledby="idea-title" className={home.section}>
      <div className={home.inner}>
        <SectionHeader
          eyebrow="The idea"
          id="idea-title"
          title={
            <>
              One task. One branch. <br className={styles.titleBreak} />
              One running app.
            </>
          }
          lead="Blame gives every task you hand an agent its own running copy of your app."
        />
      </div>

      {/* The pinned stage gets a wrapper of its own: pinning moves it into a
          spacer, and React must only ever see the wrapper. */}
      <div>
        <div ref={stageRef} className={styles.stage} data-mode="static">
          <div className={styles.copies}>
            {copies.map((copy) => (
              <figure key={copy.slot} className={styles.copy} data-slot={copy.slot}>
                <BrowserFrame
                  address={
                    <>
                      <span className={styles.addressBase}>localhost:3000</span>
                      <span className={styles.addressOwn}>localhost:{copy.port}</span>
                    </>
                  }
                >
                  <HaldeSite variant={copy.variant} />
                  <div className={styles.baseLayer}>
                    <HaldeSite variant="base" />
                  </div>
                </BrowserFrame>
                <figcaption className={styles.chips}>
                  <span className={styles.task}>{copy.title}</span>
                  <span className={styles.branch}>{copy.branch}</span>
                </figcaption>
              </figure>
            ))}
          </div>
          <div className={styles.captions} aria-hidden="true">
            {captions.map((caption, index) => (
              <p key={index} className={styles.caption} data-caption={index}>
                {caption}
              </p>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

// Plays the split on the scroll, held in place for a little over two
// screens. The media query's revert undoes every style it sets.
function playCopies(stage: HTMLElement) {
  const select = gsap.utils.selector(stage);
  const container = select(`.${styles.copies}`)[0] as HTMLElement;
  const [left, middle, right] = (["left", "middle", "right"] as const).map(
    (slot) => select(`[data-slot="${slot}"]`)[0] as HTMLElement,
  );
  const captionLines = select(`.${styles.caption}`);

  // Side by side, the three copies fill the row with a small gap.
  const gap = () => container.offsetWidth * 0.025;
  const finalScale = () => (container.offsetWidth - 2 * gap()) / (3 * middle.offsetWidth);
  const offset = () => finalScale() * middle.offsetWidth + gap();

  gsap.set([left, middle, right], { xPercent: -50, yPercent: -50 });
  gsap.set([left, right], { autoAlpha: 0, scale: 0.8 });
  gsap.set(select(`.${styles.chips}`), { autoAlpha: 0, y: 16 });
  gsap.set(select(`.${styles.addressOwn}`), { autoAlpha: 0, yPercent: 100 });
  gsap.set(captionLines.slice(1), { autoAlpha: 0, y: 12 });

  const timeline = gsap.timeline({
    defaults: { ease: "power2.inOut" },
    scrollTrigger: {
      trigger: stage,
      start: "top top",
      end: "+=220%",
      pin: true,
      scrub: 0.6,
      invalidateOnRefresh: true,
    },
  });

  timeline
    .to(middle, { scale: finalScale, duration: 0.34 }, 0.14)
    .to(left, { autoAlpha: 1, scale: finalScale, x: () => -offset(), duration: 0.34 }, 0.16)
    .to(right, { autoAlpha: 1, scale: finalScale, x: offset, duration: 0.34 }, 0.16)
    .to(captionLines[0], { autoAlpha: 0, y: -12, duration: 0.08 }, 0.16)
    .to(captionLines[1], { autoAlpha: 1, y: 0, duration: 0.08 }, 0.26)
    // Each address rolls over to the copy's own, like a counter: the two
    // never sit on top of each other.
    .to(select(`.${styles.addressBase}`), { autoAlpha: 0, yPercent: -100, duration: 0.06 }, 0.5)
    .to(select(`.${styles.addressOwn}`), { autoAlpha: 1, yPercent: 0, duration: 0.06 }, 0.5)
    .to(select(`.${styles.baseLayer}`), { autoAlpha: 0, duration: 0.12, stagger: 0.04 }, 0.5)
    .to(captionLines[1], { autoAlpha: 0, y: -12, duration: 0.08 }, 0.64)
    .to(captionLines[2], { autoAlpha: 1, y: 0, duration: 0.08 }, 0.7)
    .to(select(`.${styles.chips}`), { autoAlpha: 1, y: 0, duration: 0.14, stagger: 0.04 }, 0.7)
    .to({}, { duration: 0.1 });
}
