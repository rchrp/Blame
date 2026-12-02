import { premiumBenefits, pricingBillingOptions } from "@blame/pricing-card/offer";
import { artifactUrl, type DownloadArtifact } from "@/app/(en)/download/artifacts";
import { pricingFaq, type FaqEntry } from "@/content/faq";
import {
  githubReleasesUrl,
  githubRepositoryUrl,
  harnessSourceUrl,
} from "@/lib/github";
import { isMarkdownPagePath, markdownUrlPath } from "@/lib/markdown-paths";
import { publisher } from "@/lib/publisher";
import { absoluteSiteUrl } from "@/lib/site";

// The product pages as Markdown for AI agents. The text follows the pages
// (the home page's story in components/home/*, the pricing and download
// pages) and the repository README; keep them in step when the copy
// changes. Like the pages, it promises only what the stable release ships.

const { monthly, yearly } = pricingBillingOptions;
const premiumPrice = `$${monthly.price}/month or $${yearly.price}/year`;
const demoVideoUrl = "https://youtu.be/cD6jASpIKQw";
const studyUrl = absoluteSiteUrl("/research/light-semantic-harness-study.pdf");

export const productSummary =
  "Blame is a free, open-source desktop app for macOS, Windows, and Linux that runs coding agents in parallel and gives every task its own running copy of your app: its own branch, containers, ports, and, if your app has a database, a fresh one of its own. You try each change in its app, beside the diff, before you merge it. No account needed: it works with your Claude or ChatGPT plan, an API key, or a local model, and everything runs on your computer.";

const installCommands = [
  "- macOS: `brew install --cask rchrp/tap/blame`",
  `- Windows: the installer from ${absoluteSiteUrl("/download")}. A winget package is coming soon.`,
  "- Linux: the AppImage, `.deb`, or `.rpm` package from the download page. An AUR package is coming soon.",
].join("\n");

const keyLinks = [
  `- Website: ${absoluteSiteUrl("/")}`,
  `- Download: ${absoluteSiteUrl("/download")} (Markdown: ${absoluteSiteUrl("/download.md")})`,
  `- Blame Cloud: ${absoluteSiteUrl("/cloud")} — the app is free and open source; Blame Cloud adds hosted services for ${premiumPrice}`,
  `- Source code: ${githubRepositoryUrl} (AGPL-3.0-only)`,
  `- Releases: ${githubReleasesUrl}`,
  `- Code signing policy: ${absoluteSiteUrl("/code-signing-policy")}`,
  `- Demo video: ${demoVideoUrl}`,
].join("\n");

export function homeMarkdown() {
  return `# Blame — Don't just read the diff. See your app run.

> ${productSummary}

${keyLinks}

Free and open source · No account needed · Works with your Claude or ChatGPT plan

## Install

${installCommands}

Then open Blame and choose Continue without an account. Install guide: ${absoluteSiteUrl("/docs/install")}

## A diff doesn't run. Your app does.

Your agents write code faster than you can check it. And what you check is a diff: it shows what changed, not that it works.

## Three agents. One localhost:3000.

Worktrees split the code. The port, the database, and the Docker stack stay shared, so agents break each other's work: one cannot start its dev server, another's migration fails on a table that already exists, a third tests someone else's app.

## One task. One branch. One running app.

Blame gives every task you hand an agent its own running copy of your app. Worktrees isolate the code. Blame isolates the whole app. Every task gets its own:

- branch, in its own worktree: nothing reaches yours until you merge;
- ports, given out by Blame;
- containers, for the app and its services (workers, cache);
- database, fresh, migrated, and seeded (or the one in your .env, if you prefer);
- environment variables;
- preview, in a real browser beside the diff.

On macOS and Windows the containers run in Blame's own VM, so you do not need Docker Desktop.

## It learns your project once

No scripts to write. A setup agent reads your code once and writes down how it runs: the app, its services, the install, the migrations, and the seed. You can read and change that setup on the Preview Environment page; a validator holds it to fixed rules, and a quick check runs it again on every commit.

## Open the app. Then read the diff.

When an agent finishes, its app is ready to try. The agent has already opened it in a real browser to check its work, and the required checks ran again before it handed the task back. Click through the change like a user would, with the diff beside it, then Approve & Merge, open a PR, or Request Changes with a note. Nothing a task does reaches your branch without you.

## Run as many as you like

Every task has its own app, so none can step on another. Queue the backlog, and each story starts as soon as it can. A preview nobody uses for 5 minutes pauses and uses almost no memory; it wakes in about a second.

## Hand it a whole goal

In Orchestrator, describe an epic. The orchestrator splits it into tasks and runs them. A task joins the epic's branch only when its checks pass, and the last merge, into your branch, is yours.

## There's more to like

- A model for every task, or smart selection by cost and intelligence.
- Component previews: one component on its own, light and dark, desktop and mobile.
- Picture in Picture: every task's status, over any window.
- Code Practices: your conventions, or a stricter standard, for every agent.
- Desktop apps: Electron, Tauri, and Linux GUI apps get a preview too.
- MCP servers: connect them once, and every agent can use them.
- New projects: start from an empty folder with Next.js, React + Vite, Nuxt, Vue + Vite, or SvelteKit.

## Your computer. Your code. Your plan.

Blame is free and open source, for macOS, Windows, and Linux. There is no account to create, and agents send your code only to the AI provider you connect: your Claude plan through Claude Code, your ChatGPT plan, an API key (OpenAI, Anthropic, Gemini, OpenRouter, or any OpenAI-compatible API), or a local model.

Blame Cloud, a paid option, adds previews in the cloud and deploys to Vercel: ${absoluteSiteUrl("/cloud")}.

## Under the hood: the Light Semantic Harness

Agents run on Blame's own engine. They work through five guarded tools: they find code by its structure, read before they edit, edit only what they read, run commands whose results are bound to the source, and hand the work back only after the required checks run again.

- Study of the harness's earlier version (PDF): ${studyUrl}
- Harness source: ${harnessSourceUrl}

## Platforms

- macOS 13 or later, Apple silicon and Intel. Agents, worktrees, and previews run in a small Linux VM (Lima) that Blame sets up on first launch.
- Windows 10 or 11 with WSL 2. Blame runs agents in its own WSL distribution.
- Linux x86_64 (AppImage, Debian, and RPM packages). Worktrees stay native; previews and project services run in Docker (Docker Engine with the Compose plugin).

## Frequently asked questions

${faqMarkdown(pricingFaq)}

### How is Blame built?

Blame is a TypeScript monorepo: an Electron desktop app, a React interface, an AdonisJS API, and an agent engine in Rust. Code navigation uses ast-grep and Tree-sitter.

## License and publisher

Blame is licensed under the GNU Affero General Public License v3.0 (AGPL-3.0-only). It is published by Raphael Charpentier EI, operating under the trade name MK Holding (SIREN ${publisher.siren}, Lyon, France). Contact: support@blame.so.
`;
}

export function pricingMarkdown() {
  return `# Blame Cloud

> Free to build. Cloud when you need it. Run AI coding agents with your own providers, preview locally, and review your changes for free. Add Blame Cloud for services hosted by Blame.

Page: ${absoluteSiteUrl("/cloud")}

## Free, without a subscription

The whole app is free and open source (AGPL-3.0).

- Projects, backlog, and conversations
- Local worktrees and local previews
- Your own AI provider credentials (API key or subscription)

## Blame Cloud

${monthly.label}: $${monthly.price} (${monthly.suffix}). ${yearly.label}: $${yearly.price} (${yearly.suffix}).

${premiumBenefits.map((benefit) => `- ${benefit}`).join("\n")}

Your AI provider bills its own usage. Files stay accessible after a subscription ends.

## Frequently asked questions

${faqMarkdown(pricingFaq)}

## Policies

- Terms of Service: ${absoluteSiteUrl("/terms-of-service.md")}
- Privacy Policy: ${absoluteSiteUrl("/privacy.md")}
- Code signing policy: ${absoluteSiteUrl("/code-signing-policy.md")}
- Refund Policy: ${absoluteSiteUrl("/refund-policy.md")}
- Withdrawal (14-day consumer right): ${absoluteSiteUrl("/withdraw")}
`;
}

export function downloadMarkdown(release: {
  tag: string | null;
  artifacts: readonly DownloadArtifact[];
}) {
  const rows = release.artifacts.map(
    (artifact) =>
      `| ${artifact.platform} | ${artifact.architecture} | [${artifact.fileName}](${artifactUrl(artifact.fileName)}) | ${artifact.size}B | ${artifact.updatedAt} |`,
  );
  return `# Download Blame

> Free and open source, for macOS, Windows, and Linux. No account needed: open the app, choose Continue without an account, and your agents, worktrees, and previews run on your machine.

Page: ${absoluteSiteUrl("/download")}

## Install from the command line

${installCommands}

Install guide: ${absoluteSiteUrl("/docs/install")}

## Latest release${release.tag ? `: ${release.tag}` : ""}

| Platform | Architecture | File | Size | Updated |
| --- | --- | --- | --- | --- |
${rows.join("\n")}

Linux packages: [Debian (.deb)](${artifactUrl("blame-linux-amd64.deb")}) · [RPM (.rpm)](${artifactUrl("blame-linux-x86_64.rpm")}). Checksums (\`SHA256SUMS\`), betas, and every past version are on the releases page: ${githubReleasesUrl}. Blame keeps itself up to date from those releases.

## Requirements

- macOS 13 or later (Apple silicon or Intel). The app is signed and notarized. On first launch, Blame sets up a small Linux VM (Lima) where agents, worktrees, and previews run.
- Windows 10 or 11 with WSL 2. The installer is not code-signed yet (signing through SignPath Foundation is planned: ${absoluteSiteUrl("/code-signing-policy")}), so SmartScreen may warn: choose More info, then Run anyway. If WSL is missing, run \`wsl --install\` in an administrator terminal and restart.
- Linux x86_64 with Docker Engine and the Compose plugin. Worktrees stay native; previews and project services run in Docker.

## Install on Linux

\`\`\`bash
# AppImage
chmod +x blame-linux-x86_64.AppImage && ./blame-linux-x86_64.AppImage

# Debian, Ubuntu
sudo apt install ./blame-linux-amd64.deb

# Fedora, RHEL
sudo dnf install ./blame-linux-x86_64.rpm
\`\`\`

## Verify a download

\`\`\`bash
shasum -a 256 -c SHA256SUMS --ignore-missing
\`\`\`

Blame is open source under the AGPL-3.0; the source code is on GitHub: ${githubRepositoryUrl}. How releases are signed: [Code signing policy](${absoluteSiteUrl("/code-signing-policy")}).
`;
}

// The questions as Markdown, each linking to the Markdown version of the
// page it points to when there is one.
function faqMarkdown(entries: readonly FaqEntry[]) {
  return entries
    .map((entry) => {
      const link = entry.link
        ? ` ${entry.link.label}: ${absoluteSiteUrl(
            isMarkdownPagePath(entry.link.path)
              ? markdownUrlPath(entry.link.path)
              : entry.link.path,
          )}`
        : "";
      return `### ${entry.question}\n\n${entry.answer}${link}`;
    })
    .join("\n\n");
}
