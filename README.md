<div align="center">

<a href="https://blame.so"><img src="packages/vitrine/public/icons/blame-icon-256.png" width="96" height="96" alt="Blame"></a>

# Blame ADE

### Run coding agents in parallel, each with its own live preview. No conflicts.

Three agents, one `localhost:3000`, one shared database: that is where parallel agents break.<br>
Blame gives each agent its own worktree, ports, services, and running app, so you try every change before it merges.

**Free and open source** · **No account needed** · **Works with your Claude or ChatGPT plan**

[![Latest release](https://img.shields.io/github/v/release/rchrp/Blame?label=release&color=3b5bdb)](https://github.com/rchrp/Blame/releases/latest)
[![CI](https://github.com/rchrp/Blame/actions/workflows/ci.yml/badge.svg)](https://github.com/rchrp/Blame/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-3b5bdb)](LICENSE)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-555)](#install)
[![GitHub stars](https://img.shields.io/github/stars/rchrp/Blame?color=f7cf83)](https://github.com/rchrp/Blame/stargazers)
[![Discord](https://img.shields.io/badge/chat-Discord-5865F2?logo=discord&logoColor=white)](https://discord.gg/AfjG6aUyxe)

**[Install](#install)** · [Website](https://blame.so) · [Docs](https://blame.so/docs) · [Discord](https://discord.gg/AfjG6aUyxe) · [Discussions](https://github.com/rchrp/Blame/discussions) · [Roadmap](https://github.com/users/rchrp/projects/7) · [Contributing](CONTRIBUTING.md) · [Code signing policy](CODE_SIGNING_POLICY.md)

<a href="https://blame-prod-vitrine-media-gra.s3.gra.io.cloud.ovh.net/demo/demo-full-h264.34bb6f16.mp4"><img src="docs/media/demo.gif" width="900" alt="In Blame, a user story is written and sent to an agent, then the story in review shows its thread and its own running preview of the site, followed by the light theme's preview"></a>

<p><a href="https://blame-prod-vitrine-media-gra.s3.gra.io.cloud.ovh.net/demo/demo-full-h264.34bb6f16.mp4"><b>▶ Watch the longer demo</b></a></p>

</div>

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

**Coming soon:** winget on Windows, once its package is merged, and the AUR package (`blame-bin`) on Arch, once AUR account registration reopens. I use Arch, btw: it is coming.

Then open Blame and choose **Continue without an account**. [Quick start](#quick-start) takes you from there to your first merge.

Blame keeps itself up to date. Older versions and betas are on the [releases page](https://github.com/rchrp/Blame/releases) and [blame.so/download](https://blame.so/download); the [Code signing policy](CODE_SIGNING_POLICY.md) explains how releases are built and signed.

<details>
<summary><strong>Platform notes</strong></summary>

**macOS.** The app is signed and notarized. On first launch, Blame sets up a small Linux VM (based on [Lima](https://lima-vm.io)) where agents, worktrees, and previews run.

**Windows.** The installer is not code-signed yet (signing through SignPath Foundation is [planned](CODE_SIGNING_POLICY.md)), so SmartScreen may warn you: choose **More info → Run anyway**. The installer lets you turn off the update check at launch; Settings → Desktop → Privacy has the same switch. Blame runs agents in its own WSL distribution. If WSL is not installed, run `wsl --install` in an administrator terminal and restart first.

**Linux.** Worktrees stay native, and previews and project services run in Docker on your machine.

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
shasum -a 256 -c SHA256SUMS --ignore-missing
```

**Beta channel.** Turn on **Settings → Desktop → Beta channel** to get prereleases as soon as they ship.

</details>

## Why Blame

Git worktrees stop parallel agents from editing the same files. They do not stop them from fighting over everything else: the dev server port, the database, the cache, the `.env`. Run three agents and you get three branches, but only one app you can open.

**Blame isolates the running app, not just the code.** Each story gets:

- its own branch and worktree;
- its own containers for the app and its services (database, cache, workers), on their own ports;
- its own live preview, next to the agent's files, diffs, logs, and terminal.

You try each change in its running app, then request changes, reject it, or approve and merge. Nothing merges until you say so.

- **Epics that run on their own.** Give Blame a goal: its orchestrator breaks it into stories, starts their agents in parallel, picks a model for each, and merges the stories whose checks passed into the epic's branch. Your main branch only moves when you approve the epic.
- **Agents that show their work.** Agents run on Blame's own engine, written in Rust, through the [Light Semantic Harness](#the-light-semantic-harness): every read, edit, and check is recorded, and checks run again before hand-off. In our study of its earlier TypeScript version, it matched Cline's results on six hand-audited tasks with 54% fewer tokens.
- **Your models, your machine.** Sign in with your Claude or ChatGPT plan, or bring a key for Anthropic, OpenAI, Gemini, OpenRouter, or any OpenAI-compatible API, local models included. Agents, worktrees, and previews run on your computer.
- **Free and open source.** The whole app is AGPL-3.0, and works without an account. [Blame Cloud](#free-and-blame-cloud) only adds hosted services, such as Cloud Sandboxes.

## Quick start

1. Open Blame and choose **Continue without an account**, or sign in. Blame remembers the choice.
2. Connect an AI provider: sign in with your Claude or ChatGPT plan, or paste an API key.
3. Open a Git repository, or create a new project from a web stack. Blame prepares how the project runs in a preview.
4. Write two or three user stories in the backlog and start an agent on each. They run at the same time.
5. Open each story's **Preview** tab to try its own running copy of the app. Request changes, reject the work, or approve and merge.

For a quick fix or a question about the code, skip the backlog and use **Quick Chat**.

Everything above stays on your computer. [Sign in](#faq) later to sync across computers or use hosted services: your workspace moves into the account.

## What it can preview

When you open a repository, a setup agent reads it and writes down how the project runs: the app, its services (PostgreSQL, Redis, workers, and so on), and how to start them. Each story then gets its own copy of that setup.

| Project                                | Preview                                                                         |
| -------------------------------------- | ------------------------------------------------------------------------------- |
| Web apps and APIs that run on Linux    | The page in a built-in browser                                                  |
| Linux GUI, Electron, and Tauri apps    | A screen of the running app                                                     |
| Apps that cannot run in a container    | Direct mode: the app runs in your project folder, without isolation             |

**While you review a story**, Blame serves a production build of the app instead of the dev server. In one test with a nine-page Next.js app, the preview went from 547 MiB to 77 MiB at steady state. Settings › Story previews turns it off per project.

**In development:** terminal previews for CLI tools, phone and tablet frames, the iOS Simulator, and the Android emulator.

New projects start from **Next.js, React + Vite, Nuxt, Vue + Vite, or SvelteKit**, with **PostgreSQL, MySQL, SQLite, or MongoDB**.

A stack that does not preview well? [Open an issue](https://github.com/rchrp/Blame/issues) with the project's stack: that list is the one we fix first.

## How it compares

These are good tools, and all of them run agents in parallel git worktrees. The difference is what happens to the running app: who gets which database, which ports, which services.

|                                         | **Blame**                                      | [Emdash](https://github.com/generalaction/emdash) | [Conductor](https://www.conductor.build) | [Claude Squad](https://github.com/smtg-ai/claude-squad) | [Vibe Kanban](https://github.com/BloopAI/vibe-kanban)\* |
| --------------------------------------- | ---------------------------------------------- | ------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------- |
| Open source                             | AGPL-3.0                                       | Apache-2.0                                        | No                                       | AGPL-3.0                                                | Apache-2.0                                              |
| Platforms                               | macOS, Windows, Linux                          | macOS, Windows, Linux                             | macOS                                    | macOS, Linux                                            | macOS, Windows, Linux                                   |
| Interface                               | Desktop app                                    | Desktop app                                       | Desktop app                              | Terminal (tmux)                                         | Web UI                                                  |
| One worktree per agent                  | ✓                                              | ✓                                                 | ✓                                        | ✓                                                       | ✓                                                       |
| Live preview of each task's app         | ✓                                              | ✓                                                 | ✓                                        | —                                                       | ✓                                                       |
| Ports per task                          | Automatic                                      | A range per task                                  | A range per task                         | —                                                       | Set by hand                                             |
| Database and services per task, locally | **Automatic, in containers**                   | Your own Docker Compose setup                     | Shared (docs suggest one run at a time)  | —                                                       | Your own scripts                                        |
| Agents                                  | Its own engine, on your Claude or ChatGPT plan or your own keys | 35 CLI agents                    | Claude Code, Codex, OpenCode, Cursor     | Claude Code, Codex, Gemini, Aider                       | 10+ CLI agents                                          |
| Account required                        | No                                             | No                                                | GitHub login                             | No                                                      | No                                                      |

Checked on November 2, 2026, against each project's own docs. \*Bloop wound down Vibe Kanban in April 2026; it is community-maintained since, without its kanban board. Something wrong or out of date? [Open an issue](https://github.com/rchrp/Blame/issues) and it gets fixed.

## The Light Semantic Harness

Most coding agents grep, rewrite whole files, and tell you it should work now. Blame gives every agent five guarded tools instead:

| Tool          | What the agent does               | What the harness guarantees                                                                                         |
| ------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `search_code` | Finds code by its structure       | Declarations come from the syntax tree and the TypeScript project, not from text matches.                          |
| `read_code`   | Reads before it writes            | Every read is recorded with the file version it saw. Unread code cannot be edited.                                  |
| `edit_code`   | Edits declarations and files      | An edit must match the exact text the agent read. Stale or ambiguous targets are refused, and batches are atomic.   |
| `run_task`    | Runs commands and tests           | Results are bound to the run and the source revision. A failing test stays failed, even behind a script that exits 0. |
| `finish_task` | Hands the work back               | Required checks run again on the final source. Missing or stale checks are reported as unverified, with the reason. |

**Measured in the open.** On fresh cross-module TypeScript tasks audited by hand, the harness matched Cline's **6/6** with **54% fewer tokens** and a 39% lower estimated cost. That is panel F61 of the [harness study](https://blame.so/research/light-semantic-harness-study.pdf) ([LaTeX source](docs/semantic-harness-study.tex)), which details the conditions, the other panels, and the limits of each result. The study measured the harness's earlier TypeScript version; the Rust port in [`crates/blame-harness`](crates/blame-harness), which keeps its compiler tier in a Node side process, has not been measured again yet.

## Features

| Backlog to merge                                                         | Live preview and review                                                     |
| :----------------------------------------------------------------------: | :-------------------------------------------------------------------------: |
| ![Blame backlog](docs/media/desktop-backlog.png)                         | ![Blame live preview](docs/media/desktop-preview.png)                       |
| **Code Practices**                                                       | **Project creation**                                                        |
| ![Blame Code Practices](docs/media/desktop-practices.png)                | ![Blame project creation](docs/media/desktop-new-project.png)               |

- **Backlog-driven development.** Each user story becomes a lane that keeps its brief, context, agent activity, review notes, and final decision through queue, development, review, and merge.
- **Smart worktrees.** Blame analyzes the project and prepares a dedicated branch, worktree, environment, port, and runtime for each story before the agent starts.
- **Live previews.** Run each worktree's app beside its story, with files, diffs, logs, and terminal output. A Cloud Sandbox can also run a story's agent and app in the cloud, so the story keeps going while your computer sleeps.
- **Controlled merge.** Request another pass, reject the work, or approve and merge. The agent moves fast; the decision stays yours.
- **Epics and the orchestrator.** Describe a goal and the orchestrator plans it as stories, with dependencies when one needs another, starts their agents, and wakes when they finish to approve, request changes, or reject each one. It can never approve a story whose checks failed. Verified stories merge into the epic's branch; you approve the epic before it reaches your main branch.
- **Parallel agents, a model per story.** No fixed limit on how many agents run at once. Pick each story's model, or let Blame choose one by intent (cheaper, balanced, or smarter) from the Pareto frontier of estimated cost against intelligence.
- **Code Practices.** Hold every agent to your conventions, or to a stricter engineering standard, project by project.
- **Ultra mode.** Switch it on for a message and the agent can start up to four read-only helper agents, side by side: they read the code, the web, or the current changes, and each hands back a short report with references. Each helper's thread opens from the conversation; the lead agent stays responsible for the work.
- **MCP servers.** Connect your MCP servers to every agent.
- **Project creation.** Start from an empty folder: pick a web stack and Blame generates a project ready for agent work.
- **Optional account sync.** Sign in to have stories, conversations, Code Practices, provider connections, and MCP servers follow you to another computer.

## Free and Blame Cloud

Blame is free and open source. Blame Cloud pays for hosted services that cost money to run.

| Free, no account needed                | Blame Cloud (with an account)                                 |
| -------------------------------------- | ------------------------------------------------------------- |
| Projects, backlog, and conversations   | Cloud voice transcription                                     |
| Local worktrees and local previews     | Cloud Sandboxes                                               |
| Your own AI provider credentials       | New hosted file uploads, including deployment source archives |

A free account adds sync between computers, web research for agents, and deployment to Vercel.

Blame Cloud is **$20/month** or **$200/year**. Your AI provider bills its own usage. Files stay accessible after a subscription ends. See [blame.so/cloud](https://blame.so/cloud).

## Privacy

- **No telemetry.** Blame sends no usage metrics, traces, logs, or crash reports, with or without an account. Agents call only the AI provider you pick.
- **Update check.** At launch, the app asks `download.blame.so` whether a newer version exists. Turn it off in **Settings → Desktop → Privacy**; the Windows installer offers the same switch.
- **Reporting a problem.** When something fails, **Report on GitHub** opens a pre-filled issue in your browser. Nothing is sent unless you submit it.

The [privacy policy](https://blame.so/privacy) lists every connection the app makes, such as runtime downloads and, with an account, sync with `api.blame.so`.

## FAQ

<details>
<summary><strong>Where does my code run?</strong></summary>

On your computer. Local execution uses a Lima VM on macOS, a WSL distribution on Windows, and native worktrees with Docker on Linux. Code is sent to the AI provider you choose when an agent needs it. A Cloud Sandbox, part of Blame Cloud, syncs a workspace snapshot to a sandbox in Blame's cloud, where the story's agent works and its app runs.

</details>

<details>
<summary><strong>Which AI providers can I use?</strong></summary>

Any of the 50 supported providers, with your own API key or subscription, plus any OpenAI-compatible endpoint. You can use a different model for each agent.

</details>

<details>
<summary><strong>Do I need an account?</strong></summary>

No. The first screen offers to sign in or to continue without an account, in the same panel. Without an account, Blame keeps your projects, stories, conversations, Code Practices, and provider connections on your computer, in a local database. Provider keys are encrypted with a key held by your system keychain. Agents, worktrees, previews, review, and merge work without Blame's servers: agents only call your AI provider.

A free account adds what needs a server: sync between computers, web research for agents, deployment to Vercel, and Blame Cloud. When you sign in, your local workspace is copied into the account and stays on your computer too. Signing in again later only adds what is missing.

</details>

<details>
<summary><strong>Can I self-host the backend?</strong></summary>

For one person, it already is: without an account, the desktop app runs the same API on your computer, on SQLite. Hosting it for a team is not turnkey yet. The development setup in [CONTRIBUTING.md](CONTRIBUTING.md) runs the whole stack locally, and the [open-source readiness summary](docs/open-source-readiness.tex) tracks what self-hosting still needs.

</details>

<details>
<summary><strong>Why Electron, and not Tauri or something else?</strong></summary>

Because live previews are the product, and Electron is the only option that makes them work the same on macOS, Windows, and Linux.

- **Agents drive the preview with standard tools.** Each story's preview is a real browser, and the agent inspects it through the Chrome DevTools Protocol (CDP): console, network, DOM, clicks, screenshots. Electron embeds Chromium, so CDP is built in and every agent-side browser tool works unchanged.
- **Tauri uses the system webview, and most of them do not speak CDP.** macOS uses WKWebView and Linux uses WebKitGTK, both WebKit, with a different inspection protocol. Only Windows (WebView2) is Chromium. Since macOS is a main target, Tauri would have meant either a second browser running beside the app, or bundling Chromium anyway (CEF), which removes Tauri's size advantage.
- **The preview must render like your users' browser.** A WebKit preview on macOS, Chromium on Windows, and something else on Linux would show different bugs on each machine. One bundled Chromium means what you review is what you ship.
- **One language for the app.** The desktop app shares TypeScript with the interface and the API. The agent engine is the exception: it is written in Rust and runs as its own process, on your computer or in the Blame Runtime, so the window that shows your previews stays light.

**What about performance?** The interface is not where the time and memory go. The costs are the agents, the language models, the containers, and the Lima VM or WSL distribution that runs your project. Electron adds some memory at idle, which is small next to a Postgres container and a dev server per story, and it does not slow down the agents. Spending that memory buys previews that work the same everywhere and that agents can test.

If your project is itself a Tauri app, Blame can preview it. The choice only concerns what Blame is built with.

</details>

## Build from source

Blame is a TypeScript monorepo (pnpm and Turborepo): an Electron desktop app, a React interface, an AdonisJS API, and the agent runtime.

```bash
git clone https://github.com/rchrp/Blame.git
cd Blame
corepack enable
pnpm install --frozen-lockfile
```

You need Node.js 24, Git, and MySQL 8.4 for the API. [CONTRIBUTING.md](CONTRIBUTING.md) walks through configuring the API, running the desktop app, the checks to run, and how the repository is organized. [RELEASING.md](RELEASING.md) covers packaging and releases.

## Documentation

- [User documentation](https://blame.so/docs): install, guides, concepts, and troubleshooting. Its pages live in [`packages/vitrine/content/docs`](packages/vitrine/content/docs).
- [Architecture](docs/architecture-summary.tex): package boundaries, workspace execution, and the harness architecture.
- [Semantic harness study](https://blame.so/research/light-semantic-harness-study.pdf) ([LaTeX source](docs/semantic-harness-study.tex)): measured results, implementation guarantees, limitations, and research directions. Rebuild the PDF with `pnpm build:study-pdf` after editing the source.
- [Refactoring summary](docs/refactoring-summary.tex): module responsibilities and validation.
- [Open-source readiness](docs/open-source-readiness.tex): licensing, self-hosting, and release preparation.
- [Releasing](RELEASING.md): how the desktop app and its runtimes are built and published.

## Community

- **Chat, help, and show what you built:** [Discord](https://discord.gg/AfjG6aUyxe)
- **Questions and ideas:** [GitHub Discussions](https://github.com/rchrp/Blame/discussions)
- **Bugs and feature requests:** [GitHub Issues](https://github.com/rchrp/Blame/issues)
- **Security reports:** see [SECURITY.md](SECURITY.md). Please do not open a public issue.
- **Roadmap:** what's planned now, next, and later, on the [Blame ADE Roadmap](https://github.com/users/rchrp/projects/7).
- **Contributing:** start with [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md), then pick one of the [good first issues](https://github.com/rchrp/Blame/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22).

If Blame is useful to you, a star helps other developers find it.

## Acknowledgements

Blame's agent engine reaches model providers through [Rig](https://github.com/0xPlaygrounds/rig), and its patch format is [Cline](https://github.com/cline/cline)'s. Its macOS runtime uses [Lima](https://lima-vm.io), and code navigation uses [ast-grep](https://ast-grep.github.io) and [Tree-sitter](https://tree-sitter.github.io).

## License

Blame is licensed under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`).

You may use Blame commercially. If you distribute it, you must provide the corresponding source under the same license. If you modify Blame and let users interact with it over a network, you must offer them the source of your modified version, as section 13 requires. Third-party components keep their own licenses and notices.
