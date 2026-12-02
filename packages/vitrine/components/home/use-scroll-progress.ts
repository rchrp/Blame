"use client";

import { useEffect, type RefObject } from "react";

// Follows how far an element has travelled through the screen, from 0 when
// its top reaches `start` (a fraction of the screen's height from the top)
// to 1 when its bottom reaches `end`. Calls back once per frame, only when
// the value changes. With reduced motion it reports 1 once and stops.
export function useScrollProgress(
  ref: RefObject<HTMLElement | null>,
  onProgress: (progress: number) => void,
  { start = 0.85, end = 0.45 }: { start?: number; end?: number } = {},
) {
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      onProgress(1);
      return;
    }

    let frame = 0;
    let last = -1;
    const update = () => {
      frame = 0;
      const box = element.getBoundingClientRect();
      const screen = window.innerHeight;
      const travel = box.height + screen * (start - end);
      const progress = Math.min(1, Math.max(0, (screen * start - box.top) / travel));
      const rounded = Math.round(progress * 1000) / 1000;
      if (rounded === last) return;
      last = rounded;
      onProgress(rounded);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };

    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
    // The callback writes to the DOM only; it may change identity freely.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, start, end]);
}
