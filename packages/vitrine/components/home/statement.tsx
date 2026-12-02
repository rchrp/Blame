"use client";

import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useLayoutEffect, useRef, type CSSProperties } from "react";
import home from "./home.module.css";
import { Orb, type OrbLight } from "./orb";
import styles from "./statement.module.css";

// The pain, alone on the screen: a paragraph whose words light up as the
// page scrolls, then it gives way to the line the whole page answers, set
// over an orb (orb.tsx). The orb is dark glass under "A diff doesn't run."
// and comes on with "Your app does.", lit like a story's card in Blame while
// its agent works; once on, its light keeps turning. The screen holds still
// while it plays. With reduced motion everything reads at once, one under
// the other, the orb on.
const paragraph =
  "Your agents write code faster than you can check it. And what you check is a diff. It shows what changed. It can't show you that it works.";
const words = paragraph.split(" ");

export function StatementSection() {
  const stageRef = useRef<HTMLDivElement>(null);
  const lightRef = useRef<OrbLight>({ on: 1 });

  useLayoutEffect(() => {
    const stage = stageRef.current;
    const light = lightRef.current;
    if (!stage) return;
    gsap.registerPlugin(ScrollTrigger);
    const media = gsap.matchMedia();
    media.add("(prefers-reduced-motion: no-preference)", () => {
      stage.dataset.mode = "pinned";
      const select = gsap.utils.selector(stage);
      const lit = select(`.${styles.lit}`)[0];
      const [doesnt, does] = select(`.${styles.punch} > span`);
      const orb = select(`.${styles.orb}`)[0];
      gsap.set([doesnt, does], { autoAlpha: 0, y: 28 });
      gsap.set(orb, { autoAlpha: 0, scale: 0.9 });
      gsap.set(light, { on: 0 });
      gsap
        .timeline({
          defaults: { ease: "none" },
          scrollTrigger: {
            trigger: stage,
            start: "top top",
            end: "+=210%",
            pin: true,
            scrub: 0.5,
          },
        })
        .fromTo(lit, { "--progress": 0 }, { "--progress": 1, duration: 0.5 }, 0)
        .to(lit, { autoAlpha: 0, y: -24, duration: 0.08, ease: "power2.in" }, 0.55)
        .to(orb, { autoAlpha: 1, scale: 1, duration: 0.14, ease: "power2.out" }, 0.6)
        .to(doesnt, { autoAlpha: 1, y: 0, duration: 0.1, ease: "power2.out" }, 0.62)
        .to(does, { autoAlpha: 1, y: 0, duration: 0.1, ease: "power2.out" }, 0.8)
        .to(light, { on: 1, duration: 0.16, ease: "power1.inOut" }, 0.79)
        .to({}, { duration: 0.08 });
      return () => {
        stage.dataset.mode = "static";
        light.on = 1;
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
          <div className={styles.answer}>
            <Orb light={lightRef} className={styles.orb} />
            <h2 id="statement-title" className={styles.punch}>
              <span>A diff doesn&rsquo;t run.</span> <span>Your app does.</span>
            </h2>
          </div>
        </div>
      </div>
    </section>
  );
}
