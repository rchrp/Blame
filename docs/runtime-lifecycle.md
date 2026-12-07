# Blame Runtime life cycle

The Blame Runtime is what gives each story its own running copy of the app: a Lima VM on macOS, a WSL 2 distribution on Windows, the computer's own Docker on Linux. This page is the contract for how the app checks, installs, starts, updates and repairs it. The code that follows it:

- `packages/app/src/lib/runtime-lifecycle.ts`: the state machine (`reduceRuntimeLifecycle`) and the only decision to act without a click (`automaticRuntimeOperation`). Unit tests next to it.
- `packages/app/src/context/blame-runtime.tsx`: runs the machine in each window.
- `packages/desktop/src/main/runtime-operations.ts`: one operation at a time for the whole computer, its journal, cancel.
- `packages/desktop/src/main/runtime-power.ts`: starts the VM when something needs it, stops it when unused.

## One source of truth

The desktop main process owns the runtime. It runs at most one operation (install, start, update, repair, reset) at a time: a second request, from any window, joins the running one instead of starting another. Every window hears each operation (`workspace:runtime-operation`) and each start or stop (`workspace:runtime-power`), so all windows show the same thing.

Each window keeps a `RuntimeLifecycle`: its phase, the status report, the operation under way, the last failure, and an interrupted operation to resume. Only events change it:

| Event | From |
| --- | --- |
| `checked` | the status check, with what the desktop runs now and how its last operation ended |
| `check-failed` | a status check that threw |
| `operation` | `running` (with progress), `succeeded`, `failed`, `cancelled` |
| `power` | `starting`, `running`, `stopping`, `stopped` (with an error when a start failed) |

## Phases

```
                 one check at start-up
                          |
      +-------------------+--------------------+-----------------+
      v                   v                    v                 v
   missing            stopped / ready     update-pending    needs-repair / unsupported
      |                   |                    |                 |
 install (default     start (a local       update (once no    repair (only when the
 on first run, or     story needs it)      local story runs)  person asks, or a story
 the person asks)         |                    |              needs it and they agree)
      v                   v                    v                 v
  installing           starting             updating          repairing
      |                   |                    |                 |
      +--------+----------+--------------------+-----------------+
               |                         |
           succeeded                   failed
               v                         v
             ready              phase from a new check, plus the failure:
                                said, with Try again; never retried on its own
```

`checking` only exists before the first check answers and between the end of an operation and its follow-up check. `unavailable` is a window that has no runtime to drive (web build, secondary window).

## Rules

1. **One check at start-up.** No check on every render or on window focus. Afterwards, the desktop's events move the state; a check runs again only after an operation ends, after the desktop started the runtime or failed to, or when the person asks ("Check again").
2. **No race.** The main process joins concurrent requests. A check read half way through an operation never changes its phase; only the operation's own end does. A start requested while an install or repair runs waits for it instead of booting a runtime that is being changed.
3. **What runs on its own** (`automaticRuntimeOperation`), at most once per window for each kind:
   - the first-run install: the runtime is `missing` and the install choice is `auto`;
   - an update: `update-pending` and no local story running;
   - resuming an operation the app quit under (see below).
   Nothing else. A repair is never automatic.
4. **No loop on a failure.** A failed operation is recorded (in the window and in the journal), shown with what went wrong, and retried only by the person: the Runtime step, the runtime dialog and Settings offer Try again. Other windows and the next launch see the failure too, so none retries it.
5. **A working runtime is never reinstalled.** `ready`, `stopped`, `starting` and an update in waiting are installed: no install runs. Installing an already ready runtime is a no-op in the scripts (`ensure` checks first).
6. **A repair is the person's call:** from the Runtime step, Settings, or the dialog a story opens when it needs the runtime.
7. **Never switch modes silently.** When a Local Container story starts and the runtime is not ready, the story waits and the dialog asks: install (a few minutes, in the background) or run this story Direct. "Run this story Direct" changes that story only.

## The install choice

Kept per computer (`blame.runtime-install.v1`):

| Value | Meaning |
| --- | --- |
| (none) | an existing install from before this behaviour, or a computer that never ran onboarding |
| `auto` | first run: install in the background, from the first onboarding screen on |
| `declined` | the person clicked "Don't install": no install on its own, ever; stories ask |
| `done` | it worked once: if it is uninstalled later, it is not reinstalled on its own |

First run means the runtime offer of the onboarding was never finished on this computer. The first screen (sign-in) sets `auto` and the install starts at once, while the person signs in, connects a model and imports their tools. A note at the foot of those screens says Blame is downloading its runtime and its size, read from the release's manifest (`downloadBytes`, never guessed: without it the size is left out), with a "Don't install" link.

The Runtime step, last of the onboarding, shows the install's progress. The person can continue at once (it finishes in the background), click "Don't install", retry a failure, or repair a broken runtime. It closes itself once the runtime works, or when the choice is `declined`.

## Don't install

"Don't install" saves `declined` and cancels a first install under way: the main process stops the runtime command and its whole process group (Lima's download runs in the background of the script). Only an install can be cancelled; stopping a repair or reset half way would break a runtime that holds the person's work. A cancelled install leaves what it had done (an instance with no disk, or a VM not provisioned yet); a later install continues from there.

## Quitting during an operation

While an install, update, repair or reset runs, the main process keeps a journal (`<userData>/runtime-operation.json`) saying so. When the app quits, it stops the command (the journal stays). On the next launch the journal reads as `interrupted`; the window resumes it once:

| Interrupted | Phase found | Resumed as |
| --- | --- | --- |
| any | `missing` | install, unless the choice is `declined` |
| install | other | install (`ensure`: boots and provisions what is missing) |
| update | other | update |
| repair, reset | other | repair |
| any | `ready` | nothing: the journal is cleared |

A start is not journaled: there is nothing to resume.

On macOS, a `limactl create` cut off during its download leaves an instance with no disk. The script reports it as `missing` (not as a stopped VM, which would make a story's start download the image silently), and `ensure` finishes it with `limactl start`, showing the download's progress. On Windows the root filesystem downloads to a `.download` file moved into place only after its checksum, so a new attempt starts that file again; `wsl --import` is all or nothing.

## Windows and WSL

The Windows scripts never install or turn on WSL: that needs an administrator and usually a restart. When WSL is off, the status is `unsupported` with the `wsl` check failing. The app tells that case apart (`runtimeNeedsWsl`) and explains how to turn it on (`wsl --install --no-distribution` in an administrator terminal, restart), with Check again; it starts nothing. Importing the distribution and provisioning it need no administrator.

## Linux

The runtime is the system's Docker Engine and Compose. The app installs nothing (`canInstall` is false): it says what to install and checks again on request.
