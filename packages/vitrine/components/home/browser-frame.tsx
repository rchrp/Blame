import type { ReactNode } from "react";
import styles from "./browser-frame.module.css";

// A plain browser window around a running copy of the sample app: three
// dots and the address it is served on.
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
        <span className={styles.dots}>
          <span />
          <span />
          <span />
        </span>
        <span className={styles.address}>{address}</span>
      </div>
      <div className={styles.page}>{children}</div>
    </div>
  );
}
