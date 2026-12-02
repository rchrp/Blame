import Image from "next/image";
import { GitHubMark } from "@/components/github-stars";
import { githubRepositoryUrl } from "@/lib/github";
import styles from "./finale.module.css";

// The page closes where it opened: the black gives way to the hero's
// landscape, now at night (components/story/story-stage.tsx watches this
// section through data-story-section), with the slogan and the download.

export function Finale() {
  return (
    <section id="get-blame" aria-labelledby="finale-title" className={styles.finale} data-story-section data-fade="none">
      <div className={styles.content}>
        <Image src="/icons/blame-icon-512.png" alt="" width={512} height={512} className={styles.icon} />
        <h2 id="finale-title" className={styles.title}>
          Don&rsquo;t just read the diff. <br className={styles.break} />
          See your app run.
        </h2>
        <div className={styles.actions}>
          <a href="/download" className={styles.primary}>
            Download Blame
          </a>
          <a href={githubRepositoryUrl} className={styles.secondary}>
            <GitHubMark className={styles.mark} />
            Star on GitHub
          </a>
        </div>
        <p className={styles.meta}>Free and open source · macOS, Windows and Linux · No account needed</p>
      </div>
    </section>
  );
}
