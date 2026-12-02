import { Check, Plug } from "lucide-react";
import type { ReactNode } from "react";
import { ScrollReveal } from "@/components/scroll-reveal";
import { StatusChip } from "./blame-ui";
import home from "./home.module.css";
import { SectionHeader, Strong } from "./section";
import styles from "./extras.module.css";

// The little things: tiles of different sizes, each one feature with one
// short line and its own small picture.

export function ExtrasSection() {
  return (
    <section id="more" aria-labelledby="more-title" className={home.section}>
      <div className={home.inner}>
        <SectionHeader id="more-title" title="There's more to like." />
      </div>

      <div className={`${home.wide} ${home.media} ${styles.grid}`}>
        <Tile className={styles.wideTile} lead="A model for every task." rest="Or let Blame pick by cost and intelligence.">
          <ModelPicker />
        </Tile>
        <Tile lead="Component previews." rest="One component, light and dark, desktop and mobile.">
          <ComponentStates />
        </Tile>
        <Tile lead="Picture in Picture." rest="Every task's status, over any window.">
          <PictureInPicture />
        </Tile>
        <Tile lead="Code Practices." rest="Your conventions, for every agent.">
          <Practices />
        </Tile>
        <Tile lead="Desktop apps too." rest="Electron, Tauri and Linux apps get a preview.">
          <DesktopApp />
        </Tile>
        <Tile className={styles.halfTile} lead="Your MCP servers." rest="Connect them once, and every agent can use them.">
          <McpServers />
        </Tile>
        <Tile className={styles.halfTile} lead="Start from an empty folder." rest="Pick a web stack. Blame sets up the rest.">
          <Stacks />
        </Tile>
      </div>
    </section>
  );
}

function Tile({
  children,
  className,
  lead,
  rest,
}: {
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
      <div className={styles.picture} aria-hidden="true">
        {children}
      </div>
    </ScrollReveal>
  );
}

function ModelPicker() {
  const models = [
    { name: "Claude Opus 5.5", maker: "Anthropic", tier: "Smarter" },
    { name: "Claude Sonnet 5.5", maker: "Anthropic", tier: "Balanced", picked: true },
    { name: "GPT-6.2", maker: "OpenAI", tier: "Balanced" },
    { name: "Claude Haiku 5.5", maker: "Anthropic", tier: "Cheaper" },
  ];
  return (
    <div className={styles.models}>
      {models.map((model) => (
        <div key={model.name} className={styles.model} data-picked={model.picked || undefined}>
          <span className={styles.modelName}>{model.name}</span>
          <span className={styles.modelMaker}>{model.maker}</span>
          <span className={styles.modelTier}>{model.tier}</span>
          {model.picked ? <Check className={styles.modelCheck} strokeWidth={2.25} /> : null}
        </div>
      ))}
    </div>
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

function PictureInPicture() {
  return (
    <div className={styles.pip}>
      <p className={styles.pipTitle}>halde-site</p>
      <p className={styles.pipRow}>
        <span>Winter Light series</span>
        <StatusChip status="Running" />
      </p>
      <p className={styles.pipRow}>
        <span>Dark theme</span>
        <StatusChip status="Running" />
      </p>
      <p className={styles.pipRow}>
        <span>Edition badges</span>
        <StatusChip status="Review" />
      </p>
    </div>
  );
}

function Practices() {
  return (
    <div className={styles.practices}>
      <p className={styles.segmented}>
        <span data-active>Match codebase</span>
        <span>Pro standard</span>
      </p>
      {["Coding style", "Unit tests", "Commits"].map((practice) => (
        <p key={practice} className={styles.practice}>
          <Check strokeWidth={2.25} /> {practice}
        </p>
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

function Stacks() {
  return (
    <div className={styles.stacks}>
      {["Next.js", "React + Vite", "Nuxt", "Vue + Vite", "SvelteKit"].map((stack) => (
        <span key={stack} data-stack={stack}>
          {stack}
        </span>
      ))}
      {["PostgreSQL", "MySQL", "SQLite", "MongoDB"].map((database) => (
        <span key={database} data-database>
          {database}
        </span>
      ))}
    </div>
  );
}
