import { Plug } from "lucide-react";
import type { ReactNode } from "react";
import { ScrollReveal } from "@/components/scroll-reveal";
import { AppShot } from "./app-shot";
import home from "./home.module.css";
import { SectionHeader, Strong } from "./section";
import styles from "./extras.module.css";

// The little things: tiles of different sizes, each one feature with one
// short line and its own small picture, Blame's own screens where it has
// one (app-shot.tsx).

export function ExtrasSection() {
  return (
    <section id="more" aria-labelledby="more-title" className={home.section}>
      <div className={home.inner}>
        <SectionHeader id="more-title" title="There's more to like." />
      </div>

      <div className={`${home.wide} ${home.media} ${styles.grid}`}>
        <Tile className={styles.wideTile} lead="A model for every task." rest="Or let Blame pick by cost and intelligence.">
          <AppShot shot="models" className={styles.models} sizes="(min-width: 48rem) 24rem, 80vw" />
        </Tile>
        <Tile lead="Component previews." rest="One component, light and dark, desktop and mobile.">
          <ComponentStates />
        </Tile>
        <Tile bleed lead="Picture in Picture." rest="Every task's status, over any window.">
          <AppShot shot="pip" window className={styles.pip} sizes="(min-width: 48rem) 18rem, 70vw" />
        </Tile>
        <Tile bleed lead="Code Practices." rest="Your conventions, for every agent.">
          <AppShot shot="practices" className={styles.practices} sizes="(min-width: 48rem) 22rem, 85vw" />
        </Tile>
        <Tile lead="Desktop apps too." rest="Electron, Tauri and Linux apps get a preview.">
          <DesktopApp />
        </Tile>
        <Tile className={styles.halfTile} lead="Your MCP servers." rest="Connect them once, and every agent can use them.">
          <McpServers />
        </Tile>
        <Tile className={styles.halfTile} lead="Start from an empty folder." rest="Pick a web stack. Blame sets up the rest.">
          <AppShot shot="stacks" className={styles.stacks} sizes="(min-width: 48rem) 32rem, 85vw" />
        </Tile>
      </div>
    </section>
  );
}

// bleed: the picture runs off the tile's bottom edge.
function Tile({
  bleed,
  children,
  className,
  lead,
  rest,
}: {
  bleed?: boolean;
  children: ReactNode;
  className?: string;
  lead: string;
  rest: string;
}) {
  return (
    <ScrollReveal as="article" className={[home.tile, styles.tile, className].filter(Boolean).join(" ")} distance={16}>
      <p className={styles.caption}>
        <Strong>{lead}</Strong> {rest}
      </p>
      <div className={styles.picture} data-bleed={bleed || undefined} aria-hidden="true">
        {children}
      </div>
    </ScrollReveal>
  );
}

function ComponentStates() {
  return (
    <div className={styles.states}>
      {(["light", "dark"] as const).map((theme) => (
        <div key={theme} className={styles.state} data-theme={theme}>
          <span className={styles.stateButton}>Buy print</span>
          <span className={styles.stateButton} data-hover>
            Buy print
          </span>
        </div>
      ))}
    </div>
  );
}

function DesktopApp() {
  return (
    <div className={styles.desktop}>
      <div className={styles.desktopBar}>
        <span />
        <span />
        <span />
      </div>
      <div className={styles.desktopBody}>
        <span className={styles.desktopSide} />
        <span className={styles.desktopMain}>
          <span />
          <span />
          <span />
        </span>
      </div>
    </div>
  );
}

function McpServers() {
  return (
    <div className={styles.mcp}>
      {["github", "linear", "figma", "sentry"].map((server) => (
        <p key={server} className={styles.mcpRow}>
          <Plug strokeWidth={1.75} />
          <span>{server}</span>
          <span className={styles.toggle} />
        </p>
      ))}
    </div>
  );
}
