import type { ReactNode, Ref } from "react";
import styles from "./laptop.module.css";

// A laptop drawn in code, its screen showing `children` (sized in container
// units: 100cqw is the screen's width). The light of the screen falls on
// the page around it. The lid, the screen and the light carry class names
// a section can animate (see review.tsx).
export function Laptop({ children, ref }: { children: ReactNode; ref?: Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} className={styles.laptop} aria-hidden="true">
      <div className={styles.light} data-laptop="light" />
      <div className={styles.lid} data-laptop="lid">
        <div className={styles.bezel}>
          <div className={styles.display} data-laptop="display">
            {children}
          </div>
          <span className={styles.notch} />
        </div>
      </div>
      <div className={styles.base}>
        <span className={styles.groove} />
      </div>
      <div className={styles.floor} data-laptop="floor" />
    </div>
  );
}
