import {
  Check,
  ChevronDown,
  ClipboardCheck,
  CloudUpload,
  GitBranch,
  MessageCircle,
  Package,
  ShieldCheck,
  Table2,
  Workflow,
} from "lucide-react";
import { BrowserFrame } from "./browser-frame";
import { KilnApp } from "./kiln";
import styles from "./blame-ui.module.css";

// Pieces of Blame's own interface, redrawn for the story from the real app
// (v1.3.4): a diff, the Preview Environment page, a story in review and the
// backlog. They are decorative; the copy around them says what they show.

type Status = "Running" | "Review" | "Queued" | "Merged" | "Ready";

export function StatusChip({ status }: { status: Status }) {
  return (
    <span className={styles.status} data-status={status}>
      {status}
    </span>
  );
}

type DiffLine = { n: number; kind?: "add" | "remove"; code: string };

const stockDiff: DiffLine[] = [
  { n: 12, code: '<div className="photo">' },
  { n: 13, code: "  <Image src={product.image} alt=\"\" />" },
  { n: 14, kind: "add", code: "  {product.stock > 0 && product.stock <= 3 && (" },
  { n: 15, kind: "add", code: "    <Badge tone=\"amber\">Only {product.stock} left</Badge>" },
  { n: 16, kind: "add", code: "  )}" },
  { n: 17, kind: "add", code: "  {product.stock === 0 && <Badge>Sold out</Badge>}" },
  { n: 18, code: "</div>" },
  { n: 19, kind: "remove", code: "<p className=\"price\">{product.price}</p>" },
  { n: 19, kind: "add", code: "<Price value={product.price} struck={!product.stock} />" },
];

export function DiffPanel({ className }: { className?: string }) {
  return (
    <div className={[styles.diff, className].filter(Boolean).join(" ")} aria-hidden="true">
      <div className={styles.diffHead}>
        <span className={styles.diffFile}>components/product-card.tsx</span>
        <span className={styles.diffCount}>
          <span className={styles.add}>+18</span> <span className={styles.remove}>−4</span>
        </span>
      </div>
      <div className={styles.diffBody}>
        {stockDiff.map((line, index) => (
          <div key={index} className={styles.diffLine} data-kind={line.kind}>
            <span className={styles.diffNumber}>{line.n}</span>
            <span className={styles.diffSign}>{line.kind === "add" ? "+" : line.kind === "remove" ? "−" : " "}</span>
            <code>{line.code}</code>
          </div>
        ))}
      </div>
    </div>
  );
}

const services = [
  { name: "web", detail: "next dev · port 3000" },
  { name: "postgres", detail: "postgres:16 · fresh per task" },
  { name: "redis", detail: "redis:7" },
  { name: "worker", detail: "node worker.js" },
];

const steps = [
  { name: "Install", command: "pnpm install" },
  { name: "Migrate", command: "pnpm db:migrate" },
  { name: "Seed", command: "pnpm db:seed" },
];

export function PreviewEnvironmentCard({ className }: { className?: string }) {
  return (
    <div className={[styles.environment, className].filter(Boolean).join(" ")} aria-hidden="true">
      <div className={styles.environmentHead}>
        <span className={styles.environmentTitle}>
          <Package className={styles.icon} strokeWidth={1.75} />
          Preview Environment
        </span>
        <StatusChip status="Ready" />
      </div>
      <p className={styles.environmentLabel}>Services</p>
      <ul className={styles.environmentList}>
        {services.map((service) => (
          <li key={service.name}>
            <span className={styles.dot} />
            <span className={styles.serviceName}>{service.name}</span>
            <span className={styles.serviceDetail}>{service.detail}</span>
          </li>
        ))}
      </ul>
      <p className={styles.environmentLabel}>Steps</p>
      <ul className={styles.environmentList}>
        {steps.map((step) => (
          <li key={step.name}>
            <span className={styles.stepName}>{step.name}</span>
            <code className={styles.stepCommand}>{step.command}</code>
          </li>
        ))}
      </ul>
      <div className={styles.environmentFoot}>
        <span>
          <Check className={styles.check} strokeWidth={2.25} />
          Validated
        </span>
        <span>
          <Check className={styles.check} strokeWidth={2.25} />
          Checked at <code>a41e9c2</code>
        </span>
        <span className={styles.editButton}>Edit setup</span>
      </div>
    </div>
  );
}

// A story in review, as the laptop shows it: Blame's sidebar, the story's
// drawer with its preview and, beside it, the diff and the decision.
export function ReviewScreen() {
  return (
    <div className={styles.screen} aria-hidden="true">
      <aside className={styles.sidebar}>
        <span className={styles.project}>
          <span className={styles.projectMark}>K</span>
          kiln-shop
        </span>
        <span className={styles.navItem}>
          <Workflow className={styles.navIcon} strokeWidth={1.75} />
          Orchestrator
        </span>
        <span className={styles.navItem} data-active>
          <Table2 className={styles.navIcon} strokeWidth={1.75} />
          Backlog
        </span>
        <span className={styles.navStory}>
          Show what&rsquo;s left… <em>Review</em>
        </span>
        <span className={styles.navStory}>
          Dark theme for t… <em>Progress</em>
        </span>
        <span className={styles.navStory}>
          Winter collectio… <em>Progress</em>
        </span>
        <span className={styles.navItem}>
          <MessageCircle className={styles.navIcon} strokeWidth={1.75} />
          Chat
        </span>
        <span className={styles.navItem}>
          <GitBranch className={styles.navIcon} strokeWidth={1.75} />
          Git
        </span>
        <span className={styles.navLabel}>Project</span>
        <span className={styles.navItem}>
          <Package className={styles.navIcon} strokeWidth={1.75} />
          Preview Environment
        </span>
        <span className={styles.navItem}>
          <ClipboardCheck className={styles.navIcon} strokeWidth={1.75} />
          Code Practices
        </span>
        <span className={styles.navItem}>
          <ShieldCheck className={styles.navIcon} strokeWidth={1.75} />
          Security Audit
        </span>
        <span className={styles.navItem}>
          <CloudUpload className={styles.navIcon} strokeWidth={1.75} />
          Deploy
        </span>
      </aside>

      <div className={styles.drawer}>
        <div className={styles.drawerHead}>
          <span className={styles.drawerTitle}>Show what&rsquo;s left in stock</span>
          <span className={styles.drawerMeta}>
            <StatusChip status="Review" />
            US-14 · story/us-14-stock
          </span>
        </div>
        <div className={styles.tabs}>
          <span>User Story</span>
          <span data-active>Preview</span>
          <span>Code</span>
        </div>
        <div className={styles.drawerBody}>
          <BrowserFrame className={styles.preview} address="localhost:46025">
            <KilnApp variant="stock" />
          </BrowserFrame>
          <div className={styles.side}>
            <p className={styles.sideHead}>
              Changes <span className={styles.add}>+18</span> <span className={styles.remove}>−4</span>
            </p>
            <DiffPanel className={styles.sideDiff} />
            <p className={styles.sideNote}>
              <Check className={styles.check} strokeWidth={2.25} /> 24 tests passed
            </p>
            <div className={styles.decision}>
              <span className={styles.secondaryButton}>Request Changes</span>
              <span className={styles.approveButton}>
                <Check className={styles.buttonIcon} strokeWidth={2.25} />
                Approve &amp; Merge
                <ChevronDown className={styles.buttonIcon} strokeWidth={2} />
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

type BoardCard = {
  id: string;
  title: string;
  status: Status;
  diff?: string;
};

const board: { title: string; hint: string; cards: BoardCard[] }[] = [
  {
    title: "Agent Queue",
    hint: "Ready for agents",
    cards: [
      { id: "US-19", title: "Gift cards at checkout", status: "Queued" },
      { id: "US-20", title: "Order history page", status: "Queued" },
    ],
  },
  {
    title: "In Progress",
    hint: "Active worktrees",
    cards: [
      { id: "US-12", title: "Winter collection in the hero", status: "Running", diff: "+64 −12" },
      { id: "US-13", title: "Dark theme for the shop", status: "Running", diff: "+146 −39" },
      { id: "US-16", title: "Faster product search", status: "Running", diff: "+31 −8" },
      { id: "US-17", title: "Email receipts", status: "Running", diff: "+52 −3" },
    ],
  },
  {
    title: "In Review",
    hint: "Waiting for validation",
    cards: [
      { id: "US-14", title: "Show what's left in stock", status: "Review", diff: "+18 −4" },
      { id: "US-15", title: "Free shipping banner", status: "Review", diff: "+22 −6" },
    ],
  },
  {
    title: "Done",
    hint: "Merged user stories",
    cards: [
      { id: "US-09", title: "Product reviews", status: "Merged" },
      { id: "US-10", title: "Wishlist", status: "Merged" },
      { id: "US-11", title: "Fix the mobile menu", status: "Merged" },
    ],
  },
];

export function BacklogBoard() {
  return (
    <div className={styles.board} aria-hidden="true">
      <div className={styles.boardHead}>
        <span className={styles.boardTitle}>Backlog</span>
        <span className={styles.boardHint}>11 user stories across the delivery pipeline</span>
        <span className={styles.newStory}>+ New User Story</span>
      </div>
      <div className={styles.columns}>
        {board.map((column) => (
          <div key={column.title} className={styles.column}>
            <p className={styles.columnHead}>
              <span>{column.title}</span>
              <span className={styles.columnCount}>{column.cards.length}</span>
            </p>
            <p className={styles.columnHint}>{column.hint}</p>
            {column.cards.map((card) => (
              <div key={card.id} className={styles.storyCard} data-status={card.status}>
                <p className={styles.storyTop}>
                  <span>{card.id}</span>
                  <StatusChip status={card.status} />
                </p>
                <p className={styles.storyTitle}>{card.title}</p>
                {card.diff ? (
                  <p className={styles.storyFoot}>
                    <span className={styles.storyDiff}>
                      Diff <span>{card.diff}</span>
                    </span>
                    <span className={styles.storyPreview}>Open Preview</span>
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
