"use client";

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { DemoVideo } from "@/lib/demo-media";
import styles from "./demo-video.module.css";

// The home page's demo videos (configured in lib/demo-media.ts): the hero's
// loop here, the full demo in the highlights' film dialog
// (components/home/highlights.tsx). A video that is off, or whose files fail
// to load, gives way to its fallback, so the page never shows a broken
// player.

const reducedMotionQuery = "(prefers-reduced-motion: reduce)";

// The hero's muted loop, in the mockup's place. With reduced motion it
// shows its poster instead. The server renders the poster too, and the
// browser swaps in the video once it knows motion is welcome: the first
// frame and the poster match, so the swap doesn't show.
export function HeroLoop({
  fallback,
  playing,
  video,
}: {
  fallback: ReactNode;
  // False once the hero has faded out, so a hidden loop doesn't keep playing.
  playing: boolean;
  video: DemoVideo;
}) {
  const [failed, setFailed] = useState(false);
  const stillOnly = useStillPreferred();
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const node = videoRef.current;
    if (!node) return;
    if (playing) node.play().catch(() => undefined);
    else node.pause();
  }, [playing, stillOnly]);

  if (!video.enabled || failed) return fallback;

  const fail = () => setFailed(true);
  return (
    <div className={styles.frame} style={frameShape(video)}>
      {stillOnly ? (
        // A plain image: the poster is already sized for the frame. One that
        // failed before the page hydrated has missed onError: its ref sees it.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          ref={(image) => {
            if (image?.complete && !image.naturalWidth) fail();
          }}
          src={video.poster}
          alt={video.label}
          className={styles.media}
          fetchPriority="high"
          onError={fail}
        />
      ) : (
        <video
          ref={videoRef}
          className={styles.media}
          aria-label={video.label}
          autoPlay
          muted
          loop
          playsInline
          preload="auto"
          poster={video.poster}
        >
          <VideoSources video={video} onFail={fail} />
        </video>
      )}
    </div>
  );
}

// The video's shape, which its frame and the full demo's slot take.
function frameShape(video: DemoVideo) {
  return { "--video-ratio": video.width / video.height } as CSSProperties;
}

// The browser plays the first source it supports. Once the last one has
// failed too, there is nothing left to play.
export function VideoSources({
  onFail,
  video,
}: {
  onFail: () => void;
  video: DemoVideo;
}) {
  const last = video.sources.length - 1;
  return video.sources.map((source, index) => (
    <source
      key={source.src}
      src={source.src}
      type={source.type}
      onError={index === last ? onFail : undefined}
    />
  ));
}

// True with reduced motion, and on the server, which can't know.
function useStillPreferred() {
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
