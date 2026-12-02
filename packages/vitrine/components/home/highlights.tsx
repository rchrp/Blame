"use client";

import { Pause, Play, PlayCircle, RotateCcw, X } from "lucide-react";
import Image from "next/image";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { VideoSources } from "@/components/demo-video";
import { fullDemoVideo } from "@/lib/demo-media";
import { BacklogBoard, DiffPanel, PreviewEnvironmentCard } from "./blame-ui";
import { BrowserFrame } from "./browser-frame";
import home from "./home.module.css";
import { HaldeSite, type HaldeVariant } from "./halde";
import { Strong } from "./section";
import styles from "./highlights.module.css";

// The highlights, as on Apple's product pages: five tiles in a row that
// advance by themselves while the row is on screen, with a progress pill
// and a pause button. Swiping or picking a dot moves along too. With
// reduced motion nothing advances until the visitor presses play. The
// "Watch the film" link opens the full demo.

// Each tile stands on the hero's ground under its own sky, rendered in
// three.js (blame-demo-motion, src/art): wide on desktops, tall on phones.
type Slide = { id: string; ground: string; lead: string; rest: string; visual: ReactNode };

const slides: Slide[] = [
  {
    id: "copies",
    ground: "blueHour",
    lead: "Its own running app.",
    rest: "Every task gets a branch, containers, ports and, if your app has one, a database of its own.",
    visual: <CopiesVisual />,
  },
  {
    id: "review",
    ground: "aurora",
    lead: "See it before you merge.",
    rest: "Open the task's app beside its diff, and try the change like a user would.",
    visual: <ReviewVisual />,
  },
  {
    id: "setup",
    ground: "violet",
    lead: "Set up once.",
    rest: "Blame learns how your project runs. There's no script to write.",
    visual: <PreviewEnvironmentCard className={styles.environment} />,
  },
  {
    id: "parallel",
    ground: "ember",
    lead: "As many as you like.",
    rest: "Every task has its own app, so none steps on another.",
    visual: <BacklogVisual />,
  },
  {
    id: "yours",
    ground: "electric",
    lead: "Yours.",
    rest: "Free, open source and on your computer. No account needed.",
    visual: <YoursVisual />,
  },
];

export function HighlightsSection() {
  const railRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [index, setIndex] = useState(0);
  const [cycle, setCycle] = useState(0);
  // Until the visitor chooses, the row plays by itself, except with
  // reduced motion.
  const reducedMotion = useReducedMotion();
  const [choice, setChoice] = useState<boolean | null>(null);
  const playing = choice ?? !reducedMotion;
  const [ended, setEnded] = useState(false);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const rail = railRef.current;
    if (!rail || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setInView(Boolean(entry?.isIntersecting)), {
      threshold: 0.6,
    });
    observer.observe(rail);
    return () => observer.disconnect();
  }, []);

  const scrollToSlide = useCallback((next: number) => {
    const rail = railRef.current;
    const slide = rail?.children[next] as HTMLElement | undefined;
    if (!rail || !slide) return;
    const padding = parseFloat(getComputedStyle(rail).paddingLeft) || 0;
    rail.scrollTo({ left: slide.offsetLeft - padding, behavior: "smooth" });
  }, []);

  const goTo = (next: number) => {
    setIndex(next);
    setCycle((value) => value + 1);
    setEnded(false);
    scrollToSlide(next);
  };

  // A swipe or a scroll of the row picks the slide it rests on.
  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    let timer = 0;
    const settle = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const padding = parseFloat(getComputedStyle(rail).paddingLeft) || 0;
        const positions = Array.from(rail.children, (child) => (child as HTMLElement).offsetLeft - padding);
        const nearest = positions.reduce(
          (best, left, slide) => (Math.abs(left - rail.scrollLeft) < Math.abs(positions[best] - rail.scrollLeft) ? slide : best),
          0,
        );
        setIndex((current) => {
          if (current === nearest) return current;
          setCycle((value) => value + 1);
          return nearest;
        });
      }, 140);
    };
    rail.addEventListener("scroll", settle, { passive: true });
    return () => {
      rail.removeEventListener("scroll", settle);
      window.clearTimeout(timer);
    };
  }, []);

  const advance = () => {
    if (index < slides.length - 1) goTo(index + 1);
    else {
      setChoice(false);
      setEnded(true);
    }
  };

  const toggle = () => {
    if (ended) {
      setChoice(true);
      goTo(0);
      return;
    }
    setChoice(!playing);
  };

  const openFilm = () => {
    dialogRef.current?.showModal();
    videoRef.current?.play().catch(() => undefined);
  };

  const running = playing && inView;

  return (
    <section aria-labelledby="highlights-title" className={home.section}>
      <div className={`${home.wide} ${styles.head}`}>
        <h2 id="highlights-title" className={styles.title}>
          Get the highlights.
        </h2>
        {fullDemoVideo.enabled ? (
          <button type="button" className={styles.film} onClick={openFilm}>
            Watch the film
            <PlayCircle aria-hidden="true" strokeWidth={1.75} />
          </button>
        ) : null}
      </div>

      <div ref={railRef} className={styles.rail} aria-roledescription="carousel" aria-label="Highlights">
        {slides.map((slide, slideIndex) => (
          <article
            key={slide.id}
            className={styles.slide}
            data-slide={slide.id}
            aria-roledescription="slide"
            aria-label={`${slideIndex + 1} of ${slides.length}`}
          >
            <picture className={styles.ground}>
              <source media="(min-width: 48rem)" srcSet={`/art/ground-${slide.ground}-wide.webp`} />
              {/* eslint-disable-next-line @next/next/no-img-element -- art-directed backdrop */}
              <img src={`/art/ground-${slide.ground}-tall.webp`} alt="" decoding="async" loading="lazy" />
            </picture>
            <p className={styles.caption}>
              <Strong>{slide.lead}</Strong> {slide.rest}
            </p>
            <div className={styles.visual} aria-hidden="true">
              {slide.visual}
            </div>
          </article>
        ))}
      </div>

      <div className={styles.controls}>
        <div className={styles.dots}>
          {slides.map((slide, slideIndex) => (
            <button
              key={slide.id}
              type="button"
              className={styles.dot}
              data-active={slideIndex === index || undefined}
              aria-label={`Show highlight ${slideIndex + 1}: ${slide.lead}`}
              aria-current={slideIndex === index || undefined}
              onClick={() => goTo(slideIndex)}
            >
              {slideIndex === index ? (
                <span
                  key={cycle}
                  className={styles.fill}
                  data-ended={ended || undefined}
                  style={{ animationPlayState: running ? "running" : "paused" }}
                  onAnimationEnd={advance}
                />
              ) : null}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={styles.play}
          aria-label={ended ? "Replay the highlights" : playing ? "Pause the highlights" : "Play the highlights"}
          onClick={toggle}
        >
          {ended ? (
            <RotateCcw aria-hidden="true" strokeWidth={2} />
          ) : playing ? (
            <Pause aria-hidden="true" strokeWidth={2} />
          ) : (
            <Play aria-hidden="true" strokeWidth={2} />
          )}
        </button>
      </div>

      {fullDemoVideo.enabled ? (
        <dialog
          ref={dialogRef}
          className={styles.dialog}
          aria-label="The Blame film"
          onClose={() => videoRef.current?.pause()}
          onClick={(event) => {
            if (event.target === event.currentTarget) dialogRef.current?.close();
          }}
        >
          <button type="button" className={styles.close} aria-label="Close the film" onClick={() => dialogRef.current?.close()}>
            <X aria-hidden="true" strokeWidth={2} />
          </button>
          <video
            ref={videoRef}
            className={styles.video}
            aria-label={fullDemoVideo.label}
            controls
            playsInline
            preload="none"
            poster={fullDemoVideo.poster}
          >
            <VideoSources video={fullDemoVideo} onFail={() => undefined} />
          </video>
        </dialog>
      ) : null}
    </section>
  );
}

const reducedMotionQuery = "(prefers-reduced-motion: reduce)";

// True with reduced motion, and on the server, which can't know: the row
// never starts playing before the browser has said it may.
function useReducedMotion() {
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(reducedMotionQuery);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => window.matchMedia(reducedMotionQuery).matches,
    () => true,
  );
}

function CopiesVisual() {
  const copies: { variant: HaldeVariant; port: string }[] = [
    { variant: "winter", port: "46021" },
    { variant: "dark", port: "46023" },
    { variant: "editions", port: "46025" },
  ];
  return (
    <div className={styles.copies}>
      {copies.map((copy) => (
        <BrowserFrame key={copy.port} className={styles.copy} address={`localhost:${copy.port}`}>
          <HaldeSite variant={copy.variant} />
        </BrowserFrame>
      ))}
    </div>
  );
}

function ReviewVisual() {
  return (
    <div className={styles.review}>
      <BrowserFrame className={styles.reviewApp} address="localhost:46025">
        <HaldeSite variant="editions" />
      </BrowserFrame>
      <DiffPanel className={styles.reviewDiff} />
    </div>
  );
}

function BacklogVisual() {
  return (
    <div className={styles.backlog}>
      <BacklogBoard />
    </div>
  );
}

function YoursVisual() {
  return (
    <div className={styles.yours}>
      <Image src="/icons/blame-icon-512.png" alt="" width={512} height={512} className={styles.icon} />
      <p className={styles.platforms}>
        <span>macOS</span>
        <span>Windows</span>
        <span>Linux</span>
      </p>
    </div>
  );
}
