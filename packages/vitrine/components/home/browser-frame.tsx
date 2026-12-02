import { ChevronLeft, ChevronRight, Plus, RotateCw, Share } from "lucide-react";
import type { ReactNode } from "react";
import styles from "./browser-frame.module.css";

// A browser window, drawn after Safari's dark toolbar, around a running copy
// of the sample app: the window's buttons, back and forward, and the address
// the copy is served on. Everything is sized in container units, so a small
// window is the same window, scaled.
export function BrowserFrame({
  address,
  children,
  className,
}: {
  address: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={[styles.frame, className].filter(Boolean).join(" ")}>
      <div className={styles.bar}>
        <span className={styles.lights}>
          <span />
          <span />
          <span />
        </span>
        <span className={styles.history}>
          <ChevronLeft strokeWidth={2} />
          <ChevronRight strokeWidth={2} />
        </span>
        <span className={styles.field}>
          <span className={styles.address}>{address}</span>
          <RotateCw className={styles.reload} strokeWidth={2.25} />
        </span>
        <span className={styles.actions}>
          <Share strokeWidth={1.75} />
          <Plus strokeWidth={1.75} />
        </span>
      </div>
      <div className={styles.page}>{children}</div>
    </div>
  );
}
