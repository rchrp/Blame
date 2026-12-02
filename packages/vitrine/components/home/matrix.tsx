"use client";

import { useEffect, useRef } from "react";
import { ScrollReveal } from "@/components/scroll-reveal";
import home from "./home.module.css";
import styles from "./matrix.module.css";

// The category line and what a task gets, on the page's one patterned
// background: a field of tiny lights. Small blocks of them switch on as the section scrolls
// through, like services starting, one task after another. Without script
// the field stays dark; with reduced motion every block is lit at once.

const items = [
  { big: "Branch", caption: "Nothing reaches yours until you merge" },
  { big: "Ports", caption: "Given out by Blame, never shared" },
  { big: "Containers", caption: "For the app, its workers and its cache" },
  { big: "Database", caption: "Fresh, migrated and seeded" },
  { big: "Variables", caption: "Its own environment, nothing leaks" },
  { big: "Preview", caption: "A real browser, beside the diff" },
];

export function MatrixSection() {
  const sectionRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const section = sectionRef.current;
    const canvas = canvasRef.current;
    if (!section || !canvas) return;
    return drawMatrix(section, canvas);
  }, []);

  return (
    <section ref={sectionRef} aria-labelledby="matrix-title" className={styles.section}>
      <canvas ref={canvasRef} className={styles.canvas} aria-hidden="true" />
      <div className={`${home.wide} ${styles.content}`}>
        <ScrollReveal className={home.center} distance={16}>
          <h2 id="matrix-title" className={`${home.headline} ${styles.title}`}>
            <span>Worktrees isolate the code.</span> <br className={styles.break} />
            Blame isolates the whole app.
          </h2>
          <p className={styles.intro}>Every task gets its own</p>
        </ScrollReveal>
        <div className={styles.grid}>
          {items.map((item, index) => (
            <ScrollReveal key={item.big} className={styles.item} delay={(index % 3) * 90} distance={16}>
              <p className={styles.big}>{item.big}</p>
              <p className={styles.caption}>{item.caption}</p>
            </ScrollReveal>
          ))}
        </div>
      </div>
    </section>
  );
}

// The field: a grid of dim squares, and blocks of lit ones that each switch
// on at their own point of the section's scroll.
const pitch = 11;
const size = 2;
const colours = ["#3d7bff", "#3d7bff", "#5b8cff", "#2fd27a", "#ff9f4a", "#a98bff", "#ff6b8b"];

type Block = { x: number; y: number; w: number; h: number; colour: string; at: number; weight: number };

function drawMatrix(section: HTMLElement, canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let columns = 0;
  let rows = 0;
  let blocks: Block[] = [];
  let base: HTMLCanvasElement | null = null;
  let progress = reduced ? 1 : 0;
  let drawn = -1;
  let frame = 0;

  const layout = () => {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = section.offsetWidth;
    const height = section.offsetHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    columns = Math.ceil(width / pitch);
    rows = Math.ceil(height / pitch);

    base = document.createElement("canvas");
    base.width = canvas.width;
    base.height = canvas.height;
    const baseContext = base.getContext("2d");
    if (baseContext) {
      baseContext.setTransform(ratio, 0, 0, ratio, 0, 0);
      baseContext.fillStyle = "rgb(255 255 255 / 7%)";
      for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
          baseContext.fillRect(column * pitch, row * pitch, size, size);
        }
      }
    }

    // The same blocks on every visit: a seeded random walk over the grid.
    const random = seeded(7);
    const count = Math.round((columns * rows) / 170);
    blocks = Array.from({ length: count }, () => {
      const w = 3 + Math.floor(random() * 8);
      const h = 2 + Math.floor(random() * 4);
      const x = Math.floor(random() * Math.max(1, columns - w));
      const y = Math.floor(random() * Math.max(1, rows - h));
      // Blocks behind the middle column, where the text sits, stay dimmer.
      const fromMiddle = Math.abs((x + w / 2) / columns - 0.5) * 2;
      return {
        x,
        y,
        w,
        h,
        colour: colours[Math.floor(random() * colours.length)],
        at: 0.08 + random() * 0.6,
        weight: 0.22 + 0.78 * Math.min(1, fromMiddle * 1.35) ** 2,
      };
    });
    drawn = -1;
    draw();
  };

  const draw = () => {
    frame = 0;
    if (progress === drawn || !base) return;
    drawn = progress;
    const width = canvas.width;
    const height = canvas.height;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    context.drawImage(base, 0, 0);
    context.restore();
    for (const block of blocks) {
      const on = Math.min(1, Math.max(0, (progress - block.at) / 0.06));
      if (!on) continue;
      context.globalAlpha = on * block.weight;
      context.fillStyle = block.colour;
      for (let row = 0; row < block.h; row++) {
        for (let column = 0; column < block.w; column++) {
          context.fillRect((block.x + column) * pitch - 0.5, (block.y + row) * pitch - 0.5, size + 1, size + 1);
        }
      }
    }
    context.globalAlpha = 1;
  };

  const onScroll = () => {
    if (reduced) return;
    const box = section.getBoundingClientRect();
    const screen = window.innerHeight;
    progress = Math.round(Math.min(1, Math.max(0, (screen - box.top) / (box.height + screen * 0.2))) * 200) / 200;
    if (!frame) frame = requestAnimationFrame(draw);
  };

  const resize = new ResizeObserver(() => layout());
  resize.observe(section);
  onScroll();
  window.addEventListener("scroll", onScroll, { passive: true });
  return () => {
    resize.disconnect();
    window.removeEventListener("scroll", onScroll);
    if (frame) cancelAnimationFrame(frame);
  };
}

function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}
