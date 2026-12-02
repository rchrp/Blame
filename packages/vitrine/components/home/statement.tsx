"use client";

import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useLayoutEffect, useRef, type CSSProperties } from "react";
import home from "./home.module.css";
import styles from "./statement.module.css";

// The pain, alone on the screen: a paragraph whose words light up as the
// page scrolls, then it gives way to the line the whole page answers, over
// a glowing orb (rendered in three.js, blame-demo-motion src/art): the app,
// alive in its own sphere. The screen holds still while it plays. With
// reduced motion everything reads at once, one under the other.
const paragraph =
  "Your agents write code faster than you can check it. And what you check is a diff. It shows what changed. It can't show you that it works.";
const words = paragraph.split(" ");

export function StatementSection() {
  const stageRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    gsap.registerPlugin(ScrollTrigger);
    const media = gsap.matchMedia();
    media.add("(prefers-reduced-motion: no-preference)", () => {
      stage.dataset.mode = "pinned";
      const select = gsap.utils.selector(stage);
      const lit = select(`.${styles.lit}`)[0];
      const lines = select(`.${styles.punch} > span`);
      const orb = select(`.${styles.orb}`)[0];
      gsap.set(lines, { autoAlpha: 0, y: 28 });
      gsap.set(orb, { autoAlpha: 0, scale: 0.82, y: 60 });
      gsap
        .timeline({
          defaults: { ease: "none" },
          scrollTrigger: {
            trigger: stage,
            start: "top top",
            end: "+=170%",
            pin: true,
            scrub: 0.5,
          },
        })
        .fromTo(lit, { "--progress": 0 }, { "--progress": 1, duration: 0.55 }, 0)
        .to(lit, { autoAlpha: 0, y: -24, duration: 0.1, ease: "power2.in" }, 0.62)
        .to(lines, { autoAlpha: 1, y: 0, duration: 0.12, stagger: 0.08, ease: "power2.out" }, 0.7)
        .to(orb, { autoAlpha: 1, scale: 1, y: 0, duration: 0.3, ease: "power2.out" }, 0.66)
        .to({}, { duration: 0.1 });
      return () => {
        stage.dataset.mode = "static";
      };
    });
    return () => media.revert();
  }, []);

  return (
    <section aria-labelledby="statement-title" className={home.section}>
      {/* Pinning moves the stage into a spacer: React only sees this wrapper. */}
      <div>
        <div ref={stageRef} className={styles.stage} data-mode="static">
          <p className={styles.lit} style={{ "--words": words.length } as CSSProperties}>
            {words.map((word, index) => (
              <span key={index} style={{ "--word": index } as CSSProperties}>
                {word}{" "}
              </span>
            ))}
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element -- decorative render */}
          <img className={styles.orb} src="/art/orb-single.webp" alt="" decoding="async" loading="lazy" />
          <h2 id="statement-title" className={styles.punch}>
            <span>A diff doesn&rsquo;t run.</span> <span>Your app does.</span>
          </h2>
        </div>
      </div>
    </section>
  );
}
