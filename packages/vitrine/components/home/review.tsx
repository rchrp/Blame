"use client";

import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { Check, ChevronDown, GitPullRequest, MousePointer2, Upload, X } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { ScrollReveal } from "@/components/scroll-reveal";
import { BrowserFrame } from "./browser-frame";
import home from "./home.module.css";
import { HaldeSite } from "./halde";
import { SectionHeader, Strong } from "./section";
import styles from "./review.module.css";

// The check: the task's app beside its diff, on a laptop rendered in
// three.js from a CC BY model (blame-demo-motion, src/art/
// laptop-model-scene.ts, credited under it) that comes forward and lights
// up as it scrolls in, then how the agent checks its work and how you
// decide.

export function ReviewSection() {
  const laptopRef = useRef<HTMLPictureElement>(null);

  useLayoutEffect(() => {
    const laptop = laptopRef.current;
    if (!laptop) return;
    gsap.registerPlugin(ScrollTrigger);
    const media = gsap.matchMedia();
    media.add("(prefers-reduced-motion: no-preference)", () => {
      gsap.fromTo(
        laptop,
        { scale: 0.86, y: 60, filter: "brightness(0.35)" },
        {
          scale: 1,
          y: 0,
          filter: "brightness(1)",
          ease: "none",
          scrollTrigger: { trigger: laptop, start: "top 100%", end: "top 25%", scrub: 0.5 },
        },
      );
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
        <picture ref={laptopRef} className={styles.laptop}>
          <source media="(min-width: 48rem)" srcSet="/art/laptop-review.webp" />
          <img
            src="/art/laptop-review-small.webp"
            alt="A laptop showing Blame's review screen: the task's running app, a photographer's portfolio, beside its diff, with Approve & Merge."
            width={2000}
            height={1286}
            decoding="async"
            loading="lazy"
          />
        </picture>
        <p className={styles.credit}>
          Laptop model:{" "}
          <a href="https://sketchfab.com/3d-models/macbook-pro-m3-16-inch-2024-8e34fc2b303144f78490007d91ff57c4">
            &ldquo;macbook pro M3 16 inch 2024&rdquo;
          </a>{" "}
          by jackbaeten,{" "}
          <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>
        </p>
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
