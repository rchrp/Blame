"use client";

import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { Check, ChevronDown, GitPullRequest, MousePointer2, Upload, X } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { ScrollReveal } from "@/components/scroll-reveal";
import { ReviewScreen } from "./blame-ui";
import { BrowserFrame } from "./browser-frame";
import home from "./home.module.css";
import { HaldeSite } from "./halde";
import { Laptop } from "./laptop";
import { SectionHeader, Strong } from "./section";
import styles from "./review.module.css";

// The check: the task's app beside its diff, on a laptop whose lid opens as
// it scrolls in, then how the agent checks its work and how you decide.

export function ReviewSection() {
  const laptopRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const laptop = laptopRef.current;
    if (!laptop) return;
    gsap.registerPlugin(ScrollTrigger);
    const media = gsap.matchMedia();
    media.add("(prefers-reduced-motion: no-preference)", () => {
      const part = (name: string) => laptop.querySelector(`[data-laptop="${name}"]`);
      gsap
        .timeline({
          defaults: { ease: "none" },
          scrollTrigger: {
            trigger: laptop,
            start: "top 95%",
            end: "top 30%",
            scrub: 0.5,
          },
        })
        .fromTo(part("lid"), { rotateX: -78 }, { rotateX: 0, ease: "power2.out" }, 0)
        .fromTo(part("display"), { filter: "brightness(0.15)" }, { filter: "brightness(1)" }, 0.25)
        .fromTo([part("light"), part("floor")], { opacity: 0 }, { opacity: 1 }, 0.3)
        .fromTo(laptop, { scale: 0.92, y: 40 }, { scale: 1, y: 0 }, 0);
    });
    return () => media.revert();
  }, []);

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

      <div className={styles.laptopStage}>
        <Laptop ref={laptopRef}>
          <ReviewScreen />
        </Laptop>
      </div>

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

function AgentCheck() {
  return (
    <div className={styles.check}>
      <BrowserFrame className={styles.checkBrowser} address="localhost:46025">
        <HaldeSite variant="editions" />
        <MousePointer2 className={styles.cursor} strokeWidth={1.5} />
      </BrowserFrame>
      <div className={styles.checkList}>
        <p>
          <Check strokeWidth={2.25} /> Opened <code>localhost:46025</code>
        </p>
        <p>
          <Check strokeWidth={2.25} /> Saw &ldquo;3 of 25 left&rdquo; on Dune
        </p>
        <p>
          <Check strokeWidth={2.25} /> 24 tests passed on the final code
        </p>
      </div>
    </div>
  );
}

function Decision() {
  return (
    <div className={styles.decision}>
      <div className={styles.note}>
        On phones the badge wraps onto two lines. Keep it on one.
      </div>
      <div className={styles.buttons}>
        <span className={styles.reject}>
          <X strokeWidth={2} /> Reject
        </span>
        <span className={styles.request}>Request Changes</span>
      </div>
      <div className={styles.menu}>
        <span className={styles.approve}>
          <Check strokeWidth={2.25} /> Approve &amp; Merge
          <ChevronDown strokeWidth={2} />
        </span>
        <span className={styles.menuItem}>
          <Upload strokeWidth={1.75} /> Approve, Merge &amp; Push
        </span>
        <span className={styles.menuItem}>
          <GitPullRequest strokeWidth={1.75} /> Open PR
        </span>
      </div>
    </div>
  );
}
