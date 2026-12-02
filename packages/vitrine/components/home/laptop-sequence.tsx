"use client";

import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useEffect, useRef } from "react";
import styles from "./laptop-sequence.module.css";

// The laptop, played by the scroll: shut in the dark, it opens, its screen
// comes on and lights the scene, and Blame works on it: a story's preview
// opens, closes, and the story is merged. 120 frames rendered in three.js
// from a CC BY model, with the real app captured on its screen
// (blame-demo-motion: src/art/LaptopSequence.tsx, scripts/export-laptop.sh).
// The stage sticks while the frames play; frames load as the section comes
// near. With reduced motion, one frame stands alone: the story's preview.

const FRAMES = 120;
const STILL_FRAME = 88;
const SETS = {
  large: { folder: "/art/laptop", width: 2550, height: 1700 },
  small: { folder: "/art/laptop/small", width: 1200, height: 800 },
};

const frameUrl = (folder: string, index: number) => `${folder}/${String(index).padStart(3, "0")}.webp`;

export function LaptopSequence() {
  const sequenceRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const sequence = sequenceRef.current;
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!sequence || !canvas || !context) return;

    const set = window.matchMedia("(min-width: 48rem)").matches ? SETS.large : SETS.small;
    canvas.width = set.width;
    canvas.height = set.height;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const images: (HTMLImageElement | undefined)[] = new Array(FRAMES);
    const state = { frame: still ? STILL_FRAME : 0 };
    let drawn = -1;

    // The frame due, or the nearest one before it that has loaded.
    const draw = () => {
      const due = Math.round(state.frame);
      let index = due;
      while (index > 0 && !images[index]) index--;
      const image = images[index];
      if (!image || index === drawn) return;
      context.drawImage(image, 0, 0, set.width, set.height);
      drawn = index;
    };

    let cancelled = false;
    const load = (index: number) =>
      new Promise<void>((resolve) => {
        const image = new Image();
        image.src = frameUrl(set.folder, index);
        image
          .decode()
          .then(() => {
            if (cancelled) return;
            images[index] = image;
            if (index <= Math.round(state.frame)) {
              drawn = -1;
              draw();
            }
          })
          .catch(() => {})
          .finally(resolve);
      });

    // The first frame first, then the rest in order, a few at a time.
    const loadAll = async () => {
      await load(still ? STILL_FRAME : 0);
      if (still) return;
      let next = 1;
      const worker = async () => {
        while (!cancelled && next < FRAMES) await load(next++);
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
    };

    const near = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        near.disconnect();
        void loadAll();
      },
      { rootMargin: "150% 0px" },
    );
    near.observe(sequence);

    gsap.registerPlugin(ScrollTrigger);
    const tween = still
      ? null
      : gsap.to(state, {
          frame: FRAMES - 1,
          ease: "none",
          onUpdate: draw,
          scrollTrigger: { trigger: sequence, start: "top top", end: "bottom bottom", scrub: 0.4 },
        });

    return () => {
      cancelled = true;
      near.disconnect();
      tween?.scrollTrigger?.kill();
      tween?.kill();
    };
  }, []);

  return (
    <div ref={sequenceRef} className={styles.sequence}>
      <div className={styles.stage}>
        <canvas
          ref={canvasRef}
          className={styles.canvas}
          width={SETS.large.width}
          height={SETS.large.height}
          role="img"
          aria-label="A laptop opens in the dark and its screen lights up on Blame: a story's preview of a photographer's portfolio opens, then the story is approved and merged."
        />
      </div>
    </div>
  );
}
