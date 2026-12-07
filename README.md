<div align="center">

<a href="https://blame.so"><img src="packages/vitrine/public/icons/blame-icon-256.png" width="96" height="96" alt="Blame"></a>

# Blame

### Don't just read the diff. See your app run.

Blame is a free, open-source desktop app that runs coding agents in parallel.<br>
Every task you give an agent gets its own running copy of your app: its own containers, ports, and a fresh database if you want one.<br>
You see the change work before you merge it.

_Worktrees isolate code. Blame isolates the whole app._

**No account needed** · **Works with your Claude or ChatGPT plan** · **Runs on your computer**

[![Latest release](https://img.shields.io/github/v/release/rchrp/Blame?label=release&color=3b5bdb)](https://github.com/rchrp/Blame/releases/latest)
[![CI](https://github.com/rchrp/Blame/actions/workflows/ci.yml/badge.svg)](https://github.com/rchrp/Blame/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-3b5bdb)](LICENSE)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-555)](#install)
[![GitHub stars](https://img.shields.io/github/stars/rchrp/Blame?color=f7cf83)](https://github.com/rchrp/Blame/stargazers)
[![Discord](https://img.shields.io/badge/chat-Discord-5865F2?logo=discord&logoColor=white)](https://discord.gg/AfjG6aUyxe)

**[Install](#install)** · [Website](https://blame.so) · [Docs](https://blame.so/docs) · [Discord](https://discord.gg/AfjG6aUyxe) · [Discussions](https://github.com/rchrp/Blame/discussions) · [Roadmap](https://github.com/users/rchrp/projects/7) · [Contributing](CONTRIBUTING.md) · [Code signing policy](CODE_SIGNING_POLICY.md)

<a href="https://blame-prod-vitrine-media-gra.s3.gra.io.cloud.ovh.net/demo/demo-full-h264.34bb6f16.mp4"><img src="docs/media/demo.gif" width="900" alt="In Blame, a task is written and sent to an agent, then the task in review shows the agent's thread next to its own running copy of the site, followed by the light theme's preview"></a>

<p><a href="https://blame-prod-vitrine-media-gra.s3.gra.io.cloud.ovh.net/demo/demo-full-h264.34bb6f16.mp4"><b>▶ Watch the longer demo</b></a></p>

</div>

## The problem

Coding agents can work on several tasks at once, each on its own branch. Your computer still runs one copy of your app: one `localhost:3000`, one database, one `.env`.

To try an agent's change, you stop your server, switch branches, reinstall, and run the migrations again. One task's migration breaks another task's pages, and agents stop each other's dev servers. So you either merge after a quick read of the diff, or go back to one agent at a time.

## What Blame does

Most agent apps give each task a worktree: a separate folder with its own copy of the code. Some open a browser on it. The services and the database are left to you. **Blame gives each task its own running copy of the app:**

- its own branch and worktree;
- its own containers for the app and its services (web server, workers, cache), on their own ports;
- if your app uses a database and you choose **Isolated database**, a fresh one for each task, migrated and seeded by your project's own steps. Nothing is copied from your database, and it is never touched;
- a live preview, next to the agent's diff, files, logs, and terminal.

When something visible changed, the agent's reply can include screenshots of the page or the component it changed. Open the running app when you want to click through it yourself. Then **Approve & Merge** (a local merge, with no push), **Request Changes**, or **Reject**. The arrow next to Approve & Merge also offers **Approve, Merge & Push** and **Open PR**. Nothing a task does in its own worktree reaches your branch until you merge it.

Blame runs the agents for you, on the AI provider you connect: your Claude plan through Claude Code, your ChatGPT plan, an API key, or a local model. [Which providers](#faq). On macOS and Windows, the containers run in Blame's own VM, so you do not need Docker Desktop.

## How it works

**One task. One branch. One running app.**

1. **Blame reads your project once.** A setup agent reads the code and writes a preview manifest in `.blame/initialization/`: the app, its services (PostgreSQL, Redis, workers, and so on), their images, and the install, migrate, and seed steps. A validator checks it with fixed rules before it is used, and you can read and change it on the **Preview Environment** page. Every task reuses it.
2. **Each task gets its own copy.** When an agent starts a task, Blame creates its worktree, then its own containers, ports, and database from that manifest. On macOS and Windows, a plain install that matches another task's is not run again.
3. **Open the app first. Read the diff second.** Press **Start** in the task's **Preview** tab, try the change, then read the diff and decide.

## Install

Download the latest release for your platform:

| Platform                  | Download                                                                                                                                                                                                       | Requirements                          |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| **macOS** (Apple silicon) | [`blame-mac-arm64.dmg`](https://download.blame.so/latest/blame-mac-arm64.dmg)                                                                                                                                  | macOS 13 or later                     |
| **macOS** (Intel)         | [`blame-mac-x64.dmg`](https://download.blame.so/latest/blame-mac-x64.dmg)                                                                                                                                      | macOS 13 or later                     |
| **Windows** (x64)         | [`blame-win-x64.exe`](https://download.blame.so/latest/blame-win-x64.exe)                                                                                                                                      | Windows 10 or 11 with WSL 2           |
| **Linux** (x86_64)        | [`AppImage`](https://download.blame.so/latest/blame-linux-x86_64.AppImage) · [`.deb`](https://download.blame.so/latest/blame-linux-amd64.deb) · [`.rpm`](https://download.blame.so/latest/blame-linux-x86_64.rpm) | Docker Engine with the Compose plugin |

On macOS, you can also install it with [Homebrew](https://brew.sh):

```bash
brew install --cask rchrp/tap/blame
```

**Coming soon:** winget on Windows, once its package is merged, and the AUR package (`blame-bin`) on Arch, once AUR account registration reopens.

Then follow the [Quick start](#quick-start).

Blame checks for updates at launch and offers to install them. [blame.so/download](https://blame.so/download) has the latest release; older versions and betas are on the [releases page](https://github.com/rchrp/Blame/releases). The [Code signing policy](CODE_SIGNING_POLICY.md) explains how releases are built and signed.

<details>
<summary><strong>Platform notes</strong></summary>

**macOS.** The app is signed and notarized. On first launch, Blame downloads its own Linux VM image (based on [Lima](https://lima-vm.io), about 900 MB), where agents, worktrees, and previews run. You do not need Docker Desktop.

**Windows.** The installer is not code-signed yet (signing through SignPath Foundation is [planned](CODE_SIGNING_POLICY.md)), so SmartScreen may warn you: choose **More info → Run anyway**. The installer lets you turn off the update check at launch; Settings → Updates & privacy has the same switch. Blame runs agents in its own WSL distribution. If WSL is not installed, run `wsl --install` in an administrator terminal and restart first.

**Linux.** There is no VM: worktrees and agents' commands run natively as your user, and previews and project services run in Docker on your machine.

```bash
# AppImage
chmod +x blame-linux-x86_64.AppImage && ./blame-linux-x86_64.AppImage

# Debian, Ubuntu
sudo apt install ./blame-linux-amd64.deb

# Fedora, RHEL
sudo dnf install ./blame-linux-x86_64.rpm
```

**Verify a download.** Each release ships a `SHA256SUMS` file:

```bash
# Linux
sha256sum -c SHA256SUMS --ignore-missing

# macOS
shasum -a 256 -c SHA256SUMS --ignore-missing
```

**Beta channel.** Turn on **Settings → Updates & privacy → Beta channel** to get prereleases as soon as they ship.

</details>

## Quick start

1. Open Blame and choose **Continue without an account**, or sign in. Blame remembers the choice.
2. Connect an AI provider: your Claude plan through Claude Code, your ChatGPT plan, an API key, or any OpenAI-compatible endpoint (local models included). The [FAQ](#faq) lists them.
3. Open a Git repository, or create a new project from a web stack. Blame reads how the project runs. If it finds a database, choose **Isolated database (Blame)** to give each task a fresh one.
4. Write two or three tasks in the backlog (Blame calls them user stories) and send each one to an agent. They run at the same time.
5. When a task is in review, open its **Preview** tab and press **Start** to try its own running copy of the app. Then **Approve & Merge**, **Request Changes**, or **Reject**.

For a quick fix or a question about the code, skip the backlog and use **Chat**. Chat works directly in your project folder, on its current branch, without a copy of the app.

Without an account, none of this goes through Blame's servers: agents send code only to the AI provider you connect. [Sign in](#faq) later to sync across computers or use hosted services: your workspace is copied into the account and stays on your computer too.

## What it can preview

| Project                             | Preview                                                             |
| ----------------------------------- | ------------------------------------------------------------------- |
| Web apps and APIs that run on Linux | The page in a built-in browser                                      |
| Linux GUI, Electron, and Tauri apps | A screen of the running app                                         |
| Apps that cannot run in a container | Direct mode: the agent and the app work in your project folder, on its checked-out branch, without a worktree or a copy of the app |

For most web frameworks (React, Vue, Svelte, Angular, Next.js, Nuxt, SvelteKit), agents can also render a single component on its own, with sample data, in several states, light and dark, at desktop and mobile widths.

**In development:** terminal previews for CLI tools, phone and tablet frames, the iOS Simulator, and the Android emulator.

New projects start from **Next.js, React + Vite, Nuxt, Vue + Vite, or SvelteKit**, with **PostgreSQL, MySQL, SQLite, or MongoDB**.

A stack that does not preview well? [Open an issue](https://github.com/rchrp/Blame/issues) with the project's stack: that list is the one we fix first.

## Several tasks at once

There is no fixed limit on how many agents work at once. Each running app costs memory, so Blame works to keep that cost down:

- **Shared installs.** On macOS and Windows, a new task whose plain install matches another task's skips it.
- **Idle previews pause.** A local preview nobody uses for 5 minutes is paused, and after 2 hours it is stopped. In one test with three Next.js dev previews of a nine-page app, a paused preview went from 360–500 MiB to 7–10 MiB and woke in about a second.
- **A production build in review.** On supported stacks (Next.js, Vite, SvelteKit, Astro, React Router, Nuxt), once no agent has worked on a task for 3 minutes, Blame serves a production build of the app instead of the dev server, and goes back to the dev server when an agent works again. In one test with a nine-page Next.js app, the preview went from 547 MiB to 77 MiB of total memory. **Settings → Previews → Review** turns it off per project.

## How it compares

These are good tools, and all of them can run agents in git worktrees. The difference is what happens to the running app: who gets which database, which ports, which services.

|                                         | **Blame**                                                 | [Orca](https://github.com/stablyai/orca) | [Paradev](https://github.com/ParadevAI/Paradev) (formerly Superset) | [Conductor](https://www.conductor.build) | [Emdash](https://github.com/generalaction/emdash) (Classic) | Claude Desktop (Code tab)        | Codex in the ChatGPT app      |
| --------------------------------------- | --------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------- | -------------------------------- | ----------------------------- |
| Open source                             | AGPL-3.0                                                  | MIT                                      | MIT                                                                 | No                                       | Apache-2.0                                        | No                               | No (the Codex CLI is)         |
| Platforms                               | macOS, Windows, Linux                                     | macOS, Windows, Linux                    | macOS (Linux experimental)                                          | macOS                                    | macOS, Windows, Linux                             | macOS, Windows, Linux (beta)     | macOS, Windows, Linux         |
| One worktree per agent                  | ✓                                                         | ✓                                        | ✓                                                                   | ✓                                        | ✓                                                 | Optional                         | Optional                      |
| Live preview of each task's app         | ✓, started by Blame                                       | ✓, a browser per worktree                | ✓, on the ports it detects                                          | ✓, a Preview URL setting                 | ✓, you start the dev server                       | ✓, from `.claude/launch.json`    | ✓, a built-in browser         |
| Ports per task                          | Automatic                                                 | Not assigned                             | Not assigned                                                        | A range of 10                            | A range of 10                                     | Set in `launch.json`, moved on conflict | Not documented          |
| Database and services per task, locally | **Automatic, in containers**                              | Your own recipe (experimental)           | Your own setup script                                               | Shared (docs suggest one run at a time)  | Your own Docker Compose setup                     | Not documented                   | Your own setup scripts        |
| Agents                                  | Its own engine, on your Claude or ChatGPT plan or your own keys | Any CLI agent                            | Any CLI agent                                                       | Claude Code, Codex, Cursor, OpenCode     | 34 CLI agents                                     | Claude                           | Codex                         |
| Account required                        | No                                                        | Not documented for the core app          | Yes                                                                 | GitHub login                             | No                                                | Claude subscription              | ChatGPT account               |

Checked on November 29, 2026, against each project's own docs or code. Something wrong or out of date? [Open an issue](https://github.com/rchrp/Blame/issues) and it gets fixed.

## Under the hood: the Light Semantic Harness

Agents run on Blame's own engine, written in Rust. Instead of free-form edits and a raw shell, they get five tools that check every read, edit, and command:

| Tool          | What the agent does               | What the harness guarantees                                                                                         |
| ------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `search_code` | Finds code by its structure       | Declarations come from the syntax tree and the TypeScript project, not from text matches.                          |
| `read_code`   | Reads before it writes            | Every read is recorded with the file version it saw. Unread code cannot be edited.                                  |
| `edit_code`   | Edits declarations and files      | An edit must match the exact text the agent read. Stale or ambiguous targets are refused, and batches are atomic.   |
| `run_task`    | Runs commands and tests           | Results are bound to the run and the source revision. A failing test stays failed, even behind a script that exits 0. |
| `finish_task` | Hands the work back               | Required checks run again on the final source. Missing or stale checks are reported as unverified, with the reason. |

The [harness study](https://blame.so/research/light-semantic-harness-study.pdf) ([LaTeX source](docs/semantic-harness-study.tex)) measured the harness's earlier TypeScript version, with its conditions and limits. The Rust port in [`crates/blame-harness`](crates/blame-harness) has not been measured again yet.

## Features

| Backlog to merge                                         | Live preview and review                                       |
| :------------------------------------------------------: | :-----------------------------------------------------------: |
| ![Blame backlog](docs/media/desktop-backlog.png)         | ![Blame live preview](docs/media/desktop-preview.png)         |
| **Code Practices**                                       | **Project creation**                                          |
| ![Blame Code Practices](docs/media/desktop-practices.png) | ![Blame project creation](docs/media/desktop-new-project.png) |

- **Backlog.** Each task keeps its brief, context, agent activity, review notes, and final decision from queue to merge.
- **Cloud Sandboxes.** With Blame Cloud, a task's agent and app can also run in the cloud, so the task keeps going while your computer sleeps.
- **Epics.** In **Orchestrator**, describe a goal and the orchestrator plans it as tasks, with dependencies when one needs another, and starts their agents. It merges a finished task into the epic's branch only when the harness verified its checks, and you can make it ask before each launch and merge. You merge the epic into your branch yourself.
- **A model per task.** Pick each task's model, or let smart selection choose one by estimated cost and intelligence.
- **Smart compaction.** A long conversation is summarized once that costs less than rereading its history on every request, worked out from the model's price, instead of at a fixed share of the context. Your own messages are kept word for word.
- **Code Practices.** Hold every agent to your conventions, or to a stricter engineering standard, project by project.
- **Ultra mode.** Switch it on for a message and the agent can run four read-only helpers at a time: they read the code, the web, or the current changes, and each hands back a short report with references. It is not available with Claude Code. The lead agent stays responsible for the work.
- **Your servers.** Run a task on a Linux server of yours, over SSH: its worktree, agent, and app run there, and keep going while your computer sleeps.
- **MCP servers and skills.** Import the ones you set up in Claude Code, Codex, Cursor, and other tools, use Claude Code's skills as they are, or install skills from the catalogue.
- **Project creation.** Start from an empty folder: pick a web stack and Blame generates a project ready for agent work.
- **Optional account sync.** Sign in to have tasks, conversations, and Code Practices follow you to another computer, with the provider connections and MCP servers you choose to save to your account.

## Free and Blame Cloud

Blame is free and open source. Blame Cloud is a subscription for the hosted services that cost money to run.

| Free, no account needed                | Blame Cloud (with an account)                                 |
| -------------------------------------- | ------------------------------------------------------------- |
| Projects, backlog, and conversations   | Cloud voice transcription                                     |
| Local worktrees and local previews     | Cloud Sandboxes                                               |
| Your own AI provider credentials       | New hosted file uploads, including deployment source archives |

A free account adds sync between computers and web research for agents. Deploying to Vercel needs Blame Cloud, because each deployment uploads a source archive.

Blame Cloud is **$20/month** or **$200/year**. Your AI provider bills its own usage. Files stay accessible after a subscription ends. See [blame.so/cloud](https://blame.so/cloud).

## Privacy

- **No telemetry.** Blame sends no usage metrics, traces, logs, or crash reports, with or without an account. Agents' model calls go only to the AI provider you pick; other connections (the MCP servers you add, package installs, web research with an account) are listed in the privacy policy.
- **Update check.** At launch, the app asks `download.blame.so` (GitHub on the beta channel) whether a newer version exists. Turn it off in **Settings → Updates & privacy**; the Windows installer offers the same switch.
- **Reporting a problem.** When something fails, **Report on GitHub** opens a pre-filled issue in your browser. Nothing is sent unless you submit it.

The [privacy policy](https://blame.so/privacy) lists every connection the app makes, such as runtime downloads and, with an account, sync with `api.blame.so`.

## FAQ

<details>
<summary><strong>Why not a script?</strong></summary>

A script can give each branch its own port. A second running copy of your whole app takes more: its services, its own database with your migrations, and its env. In Blame, a setup agent writes that setup once, a validator checks it, and every task reuses it. Idle previews pause, matching installs are shared on macOS and Windows, and the agent, the running app, the diff, and the merge button sit in one window. If your script works for you, keep it.

</details>

<details>
<summary><strong>Does each task copy my data?</strong></summary>

No data is copied. With **Isolated database (Blame)**, each task gets a fresh database, migrated by your project's own setup steps and seeded when your project has a seed. With **Your database: DATABASE_URL from .env**, every preview uses the database your env files name, so that database is shared between tasks, including a hosted one such as Neon or Supabase. You can change the choice later on the Preview Environment page.

</details>

<details>
<summary><strong>Where does my code run?</strong></summary>

On your computer. Local execution uses a Lima VM on macOS, a WSL distribution on Windows, and native worktrees with Docker on Linux. Code is sent to the AI provider you choose when an agent needs it. A Cloud Sandbox, part of Blame Cloud, syncs a workspace snapshot to a sandbox in Blame's cloud, where the task's agent works and its app runs. A task can also run on a Linux server of yours, over SSH: its worktree, its agent, and its app run there, and you review it on your computer.

</details>

<details>
<summary><strong>Is it a security sandbox?</strong></summary>

No. Blame keeps each task's app apart: its ports, services, and database. It is not a security boundary, so do not run code with it that you would not run on your own machine.

</details>

<details>
<summary><strong>Which AI providers can I use?</strong></summary>

Seven: Anthropic, OpenAI, Google Gemini, and OpenRouter with an API key; any OpenAI-compatible endpoint, local models included; a **ChatGPT** sign-in; and **Claude Code**, which runs your installed Claude Code on your computer, signed in with your own Claude account. Blame lists the model servers running on your computer (llama.cpp, Ollama, LM Studio) and reads the context each model is loaded with. Claude Code and the ChatGPT sign-in work for tasks that run on your computer (Local Container and Direct); a task in a Cloud Sandbox or on a server needs an API key. You can connect several and use a different model for each task. Your provider bills its own usage.

</details>

<details>
<summary><strong>Can I keep my MCP servers and skills?</strong></summary>

Yes. **Import from other tools**, in the first-launch setup and in Settings, finds the MCP servers and skills set up in Claude Code, Claude Desktop, Codex, Cursor, VS Code, Zed, Gemini CLI, OpenCode, Cline, Continue, and Goose, and imports what you tick. Claude Code's skills and commands are read where they are, with their arguments, and `/` calls them in the composer. **Settings → Skills** also has a catalogue of skills under open licenses, and installs skills from GitHub or a `.zip`.

</details>

<details>
<summary><strong>Why doesn't Blame use Claude Code or Codex as its agent?</strong></summary>

Because the agent has to work where the task's app runs: in Blame's VM on macOS and Windows, in a Cloud Sandbox, or on your server. The Claude Code or Codex installed on your computer cannot work there, so the app would no longer be isolated. Blame's agents run on its own engine, written in Rust, and keep your setup another way: your MCP servers and skills are imported, and your Claude plan goes through your own Claude Code.

</details>

<details>
<summary><strong>Do agents merge on their own?</strong></summary>

No. You press Approve & Merge, Request Changes, or Reject. In an epic, the orchestrator merges finished, verified tasks into the epic's branch, and you merge the epic. Chat and Direct tasks are the exception to the worktree: they work in your project folder, on its checked-out branch.

</details>

<details>
<summary><strong>Do I need an account?</strong></summary>

No. The first screen offers to sign in or to continue without an account, in the same panel. Without an account, Blame keeps your projects, tasks, conversations, Code Practices, and provider connections on your computer, in a local database. Provider keys are encrypted with a key held by your system keychain. Agents, worktrees, previews, review, and merge work without a Blame account: agents call your AI provider and the MCP servers you connect.

A free account adds what needs a server: sync between computers and web research for agents. Blame Cloud adds Cloud Sandboxes, voice transcription, hosted uploads, and deployment to Vercel. When you sign in, your local workspace is copied into the account and stays on your computer too. Signing in again later only adds what is missing.

</details>

<details>
<summary><strong>Can I self-host the backend?</strong></summary>

For one person, it already is: without an account, the desktop app runs the same API on your computer, on SQLite. Hosting it for a team is not turnkey yet. The development setup in [CONTRIBUTING.md](CONTRIBUTING.md) runs the whole stack locally, and the [open-source readiness summary](docs/open-source-readiness.tex) tracks what self-hosting still needs.

</details>

<details>
<summary><strong>Why Electron, and not Tauri or something else?</strong></summary>

Because live previews are the product, and Electron is the only option that makes them work the same on macOS, Windows, and Linux.

- **Agents drive the preview with standard tools.** Each task's preview is a real browser, and the agent inspects it through the Chrome DevTools Protocol (CDP): console, network, DOM, clicks, screenshots. Electron embeds Chromium, so CDP is built in and every agent-side browser tool works unchanged.
- **Tauri uses the system webview, and most of them do not speak CDP.** macOS uses WKWebView and Linux uses WebKitGTK, both WebKit, with a different inspection protocol. Only Windows (WebView2) is Chromium. Since macOS is a main target, Tauri would have meant either a second browser running beside the app, or bundling Chromium anyway (CEF), which removes Tauri's size advantage.
- **The preview must render the same everywhere.** A WebKit preview on macOS, Chromium on Windows, and something else on Linux would show different bugs on each machine. One bundled Chromium means every reviewer and every agent sees the same rendering, on every platform.
- **One language for the app.** The desktop app shares TypeScript with the interface and the API. The agent engine is the exception: it is written in Rust and runs as its own process, on your computer or in the Blame Runtime, so the window that shows your previews stays light.

**What about performance?** The interface is not where the time and memory go. The costs are the agents, the language models, the containers, and the Lima VM or WSL distribution that runs your project. Electron adds some memory at idle, which is small next to a Postgres container and a dev server per task, and it does not slow down the agents. Spending that memory buys previews that work the same everywhere and that agents can test.

If your project is itself a Tauri app, Blame can preview it. The choice only concerns what Blame is built with.

</details>

## Build from source

Blame is a TypeScript monorepo (pnpm and Turborepo): an Electron desktop app, a React interface, an AdonisJS API, and the agent runtime, with the agent engine and its harness in Rust.

```bash
git clone https://github.com/rchrp/Blame.git
cd Blame
corepack enable
pnpm install --frozen-lockfile
```

You need Node.js 24, Git, and Rust (through rustup, pinned by `rust-toolchain.toml`) for the agent engine. MySQL 8.4 is only needed to work on accounts and hosted services: without an account, the desktop app runs the API on SQLite. [CONTRIBUTING.md](CONTRIBUTING.md) walks through configuring the API, running the desktop app, the checks to run, and how the repository is organized. [RELEASING.md](RELEASING.md) covers packaging and releases.

## Documentation

- [User documentation](https://blame.so/docs): install, guides, concepts, and troubleshooting. Its pages live in [`packages/vitrine/content/docs`](packages/vitrine/content/docs).
- Architecture: [the agent engine](crates/README.md), [the engine in the desktop app](docs/engine-in-the-app.md), and [the semantic harness](crates/blame-harness/README.md).
- [Semantic harness study](https://blame.so/research/light-semantic-harness-study.pdf) ([LaTeX source](docs/semantic-harness-study.tex)): measured results of the earlier TypeScript version, implementation guarantees, limitations, and research directions. Rebuild the PDF with `pnpm build:study-pdf` after editing the source.
- [Open-source readiness](docs/open-source-readiness.tex): licensing, self-hosting, and release preparation.
- [Releasing](RELEASING.md): how the desktop app and its runtimes are built and published.

## Community

- **Chat, help, and show what you built:** [Discord](https://discord.gg/AfjG6aUyxe)
- **Questions and ideas:** [GitHub Discussions](https://github.com/rchrp/Blame/discussions)
- **Bugs and feature requests:** [GitHub Issues](https://github.com/rchrp/Blame/issues)
- **Security reports:** see [SECURITY.md](SECURITY.md). Please do not open a public issue.
- **Roadmap:** what's planned now, next, and later, on the [roadmap](https://github.com/users/rchrp/projects/7).
- **Contributing:** start with [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md), then pick one of the [good first issues](https://github.com/rchrp/Blame/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22).

If Blame is useful to you, a star helps other developers find it.

## Acknowledgements

Blame's agent engine reaches model providers through [Rig](https://github.com/0xPlaygrounds/rig), and its patch format is [Cline](https://github.com/cline/cline)'s. Its macOS runtime uses [Lima](https://lima-vm.io), and code navigation uses [ast-grep](https://ast-grep.github.io) and [Tree-sitter](https://tree-sitter.github.io).

## License

Blame is licensed under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`).

You may use Blame commercially. If you distribute it, you must provide the corresponding source under the same license. If you modify Blame and let users interact with it over a network, you must offer them the source of your modified version, as section 13 requires. Third-party components keep their own licenses and notices.
