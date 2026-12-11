# The orchestrator

An orchestrator is an agent a person talks to that never writes code: it
breaks a goal into user stories, starts them itself, picks a model for each,
sleeps while their agents work, wakes when they are finished, and then
approves and merges, requests changes on, or rejects each one. It replaces
Plan Mode, which only proposed stories.

This is the contract of the build. The engine side and the screen are built
against it in parallel; a slice that needs to depart from it changes this
file in the same commit. `docs/engine-in-the-app.md` says how the app runs
agents on the engine; this file only adds what the orchestrator needs.

## Decisions (owner, 2026-11-21)

- Plan Mode is deleted, not extended.
- One conversation per **epic**: a goal, an integration branch, a budget. A
  project can have several epics, and several can run at once.
- The orchestrator creates and starts the stories itself. It is free to
  prepare a chain of dependent stories in advance, to start agents one at a
  time after each result, or to mix both. Nothing forces a chain.
- It decides itself, from each story's end report, to approve and merge, to
  request changes, or to reject.
- A story the harness verified is merged into the **epic's branch**. `main`
  (the epic's target branch) only moves when the person approves the epic.
- It can **never** approve a story whose checks failed, nor one whose
  checks never passed (they could not run, or never ran): the engine host
  refuses, whatever the prompt says.
- It picks a model by intent (cheaper, balanced, smarter), inside the range
  and the providers the person allows. The interface stays simple.
- It sleeps while the agents it started work, and is woken, never polling.
- There is no cap on how many agents work at once.

## What exists

| piece | where |
| --- | --- |
| A story's whole life in the engine host: create, queue, start, messages, pause, approve and merge, discard, the event of each ended turn | `EngineHost.stories` (`engine/stories/service.ts`), `engine/story-protocol.ts`; "Development stories" in `docs/engine-in-the-app.md` |
| A queued story waits for the stories in `startsAfter` and never starts if one was discarded or deleted; its first run uses `requestedModel` | `engine/stories/queue.ts`, `start.ts` |
| Story fields `startsAfter`, `modelIntent`, `requestedModel`, `epicId`; the `epics` resource | `packages/api` (`epics_controller.ts`, `story_links.ts`) |
| An intent turned into a model of the smart ranking, and the next model up | `engine/model-intent.ts` |
| A turn that only ends through a result the host accepts | completion contracts, "Tasks" in `docs/engine-in-the-app.md` |
| A tool call the person allows or denies | "Approvals" in `docs/engine-in-the-app.md` |
| The orchestrator's engine side (slice 1): the purpose, its tools and refusals, the epic's branch, the waking, the spend | `engine/purposes/orchestrator.ts`, `engine/orchestrator/`, `engine/orchestrator-protocol.ts`, `prompt/orchestrator-agent-system.txt`; proven by `engine/orchestrator.e2e.test.ts` |

## The epic

An epic is a row of the API's `epics` (`title`, `goal`, `status`, `branch`,
`targetBranch`, `engineSessionId`, `settings`, `mergedAt`, `mergeCommit`).

- `targetBranch`: the branch the epic merges into at the end; the project
  folder's current branch when the epic is created.
- `branch`: `epic/<slug>`, created from `targetBranch` by the host when the
  conversation's session is created, and written to the epic then. Every
  story of the epic has `epicId` and `targetBranch = epic.branch`, so the
  existing Approve & Merge lands it there and a later story's worktree
  starts from what was merged.
  - The slug is the title's words, lowercase, joined by dashes (40
    characters at most); a name another branch or epic of the project
    already has, or one git cannot make beside an existing branch (`epic`
    leaves no room for `epic/…`, `epic/x/y` none for `epic/x`), gets
    `-2`, `-3`…, and `epic-<slug>` when a branch is named `epic`
    (`orchestrator/branch.ts`). Two epics made at once in one folder take
    turns, so they never share a name.
  - `git branch <branch> <targetBranch>`: nothing is checked out, so the
    project folder and its branch never move. A folder on no branch (a
    detached HEAD) is refused. The name is kept on this computer first,
    then written to the epic (branch, target, session), then made; a
    missing branch is made again before stories are created or queued: a
    quit between two steps leaves a name the next call makes, never a
    branch no epic names.
  - **The branch is the one this host made.** A branch the API names that
    this computer did not keep is refused (at `createSession`), and so is
    one equal to the target. Nothing starts or merges once the API's
    branch differs from the kept one.
  - `createSession` is refused when the epic already names a session the
    engine has; a session it names that was never created is replaced. A
    config is built only for the epic's own session.
- `status`: `active` while the conversation can go on; `paused` after Pause
  all; `completed` once the epic's branch is merged into `targetBranch`;
  `discarded`. A status this build does not know is read as `paused`: never
  free to run.
- **Pause all is the host's** (`orchestrator/pause.ts`). The screen writes
  the status to the API and calls `epicChanged` (the host also reads every
  epic it runs each minute). When it reads `paused`, the host pauses the
  agents of the epic's stories at work (and one whose start was in flight,
  once it runs) and cuts the orchestrator's turn running then (that turn
  only), and keeps which; nothing starts and nothing wakes it meanwhile.
  The person can still talk to the orchestrator while paused: a turn they
  start runs and is answered (a message of theirs that waited through a
  quit goes on too; the engine's queue goes on from its first message, so
  a wake that waited with it is taken back first, and what it carried is
  told after the resume, once; a queue of wakes only waits for the
  resume); its acting tools refuse with "the epic is paused" (`create_stories`
  unless every story is held, `update_story` with `queue`, `message_story`,
  `approve_story`, `reject_story`), its reading tools work, and `end_turn` with `wait` is
  accepted. The resume itself wakes it only when the pause cut its turn (a
  `resumed` wake, `cut: "pause"`); after a `wait`, it is woken as after any
  wait: a `stories` wake when the stories the resume set going end, or an
  `idle` wake when nothing works or will start. When it reads `active`
  again, exactly those agents resume (each still paused where the pause
  left it) and the orchestrator's cut turn goes on (a `resumed` wake). The
  turns the pause cut are not news: no wake tells them. A story the person
  paused by hand, or a turn the person stopped, stays as it is through a
  pause and a resume. A story that ends otherwise meanwhile is told once
  the epic resumes.
  - What the pause means to stop is written before it acts (`pausing`:
    the stories at work, those whose start was in flight, whether it cuts
    the turn), and every step runs again safely, so a failure or a quit
    part way is taken up by the next look; `paused` once everything it
    meant to stop is stopped; `resuming`, also written ahead, while those
    resume. A quit while paused keeps all of it.
  - A story the person acts on from a window while the epic is paused (a
    message, a pause, a resume, a discard, back to the backlog) is theirs
    from then on: the resume leaves it as it is.
  - A pause's cut and its resume never count against the three resumes in
    a row after cuts. The cut turn is owed its `resumed` wake only while it
    is still the conversation's last turn and the person did not stop it;
    otherwise (the person talked meanwhile, or stopped a turn) the pause
    ends with the resume.
  - A story is resumed once, whoever resumes it first: a resume of an agent
    already running does nothing, and the person's act is heard before it
    runs (`touched` is awaited), so the epic's resume never doubles it.
    Since this branch, Resume on any story whose agent already runs does
    nothing, an ordinary story's too (it used to queue the resume message
    behind the running turn).
  - `epicChanged` answers whether the pause took: `EpicState.pause` is
    `{ phase: "pausing" | "paused", error? }` while the API says `paused`,
    with the reason when the host could not stop something or could not
    look (the project not read yet, another account, the engine not
    answering, in which case `epicChanged` fails saying so).
  - Resuming with the budget spent resumes the agents the pause stopped:
    running agents are not stopped by the budget (the owner's rule today),
    only new starts and messages are refused.
- `settings` (a JSON object the screen writes, the host reads on every turn):

| key | meaning |
| --- | --- |
| `orchestratorModel` | The model the orchestrator itself runs on (`providerId`, `modelId`, `credentialLabel?`, `reasoning?`). |
| `modelRange` | `{ min, max }` from 0 (cheapest) to 1 (smartest): the slice of the smart ranking stories may use. Default the whole scale. |
| `providers` | The providers stories may use; empty means all the connected ones. |
| `hiddenModels` | The models the person hid in the model selector (it keeps them per project on this computer; the screen copies them here). |
| `budgetMicroUsd` | What the epic may spend, stories and orchestrator together. Absent: no budget. |
| `askBeforeLaunch` | True: starting stories and approving a merge wait for the person's Allow. Default false. |

The host reads `settings` again for each message it builds a config for,
each tool call that needs it and each approval, so a change applies from
the next call on.

## The conversation

An `orchestrator` purpose (`engine/purposes/orchestrator.ts`), one session
per epic, its id in `epic.engineSessionId`. Plan Mode's `plan` purpose, its
prompt and `PlanSettings` are deleted; a `plan` session still in an engine
store is listed, followed and deleted like any other.

- **Workspace**: the epic's branch, read only: a detached checkout of it at
  `<parent>/.blame-worktrees/<project>/.epic/<branch>`, made when the
  conversation's config is read and moved after each merge, so the branch
  stays checked out nowhere. The project folder while the branch does not
  exist or Git fails. Harness tools `search_code`
  and `read_code` only: no `edit_code`, no `run_task`. It also gets the
  project conversation tools (web research, story history, attachments,
  read-only GitHub, the person's MCP servers and skills), and not
  `propose_user_stories` or a preview.
- **Settings** the renderer sends with each message (`OrchestratorSettings`
  in `engine/orchestrator-protocol.ts`): the workspace, `projectId`,
  `epicId`, `model`, the context cap and the personalization. The host reads
  the epic and its `settings` itself. `model` is the orchestrator's model as
  the window shows it (the epic's `orchestratorModel`, else the account's
  agent model): the epic's own setting wins when it has one, the window's is
  the fallback. (A departure: every purpose's settings carry a `model`, and
  the app reads it.) The host keeps the last settings a window sent for the
  epic, to write to the conversation itself after a restart.
- **Prompt** (`prompt/orchestrator-agent-system.txt`): the epic's title,
  goal, branch and target, and how to work: it never codes; a brief stands
  alone; independent work in parallel, tightly coupled steps in one story;
  decisions two stories share are taken in their briefs; a story is judged
  from the harness's verdict and the files changed; it speaks in ordinary
  messages and uses an `ask` card only for a choice of approach, a vague
  request or a missing access; it answers in the person's language.
- **How a turn ends**: a completion contract whose result is the client tool
  `end_turn` (`max_corrections: 2`). A reply that stops in text is corrected
  by the engine, as for a story; a refused `end_turn` goes back as the
  call's error. The tool only says how the turn ends: the orchestrator's
  messages are the text it writes, shown as they are in a chat (`reply` and
  `wait` carry none, `ask` adds a card, `finish` the summary). A turn that still does not end through it ends
  `contract_unmet`, and the epic shows `failed` (see "What the screen
  reads").
- **Where it runs**: on the computer that created its session (the host
  keeps the epics it runs in `<userData>/orchestrator-epics.json`, each with
  the API it was created through). The epic's queued stories start only
  there: the computer that runs a story is the one told of its turns. A
  story placed on one of the person's Blame servers is the exception (see
  "A story on a server").
- **What is kept is never dropped because the API does not show the
  epic** (a 404: another account, another deployment): the pending turns,
  what was heard, the counts, the merged stories' cost, the settings and
  the branch stay, the epic's stories are held, and all of it applies again
  once that account shows the epic. An epic is forgotten only once the API
  reads it `discarded`. Another API's epics are not looked at.
- **The kept file is never written over when it cannot be read.** A file
  that is not there starts empty; one that cannot be read (a disk or
  permission error) holds everything: every epic story waits (`unknown`),
  the epic's state shows the error, and it is read again on the next look.
  One that reads but is not JSON is set aside (`.corrupt-<time>`), and an
  epic whose conversation this computer's engine has (`session/list`, never
  Blame's database) is found again (`Orchestrator.adopt`): its entry is
  built from the API and the conversation's records, whose prompt names
  the branch this host made (it must be the epic's), whose config gives the
  folder and the model, and whose tool results give the rest: each
  `message_story` result (one that says `changesRequested` counted as a
  request for changes, whatever its `kind`), the turns the boards and
  reports named (`lastTurn.turn`, `turn`: heard, while still the story
  session's), and the cost they last showed of a story whose session is
  gone (a merged one). Wakes are in the records already, and the turns not
  told yet are found from the story sessions. What cannot be found again:
  the pause's list (a story it stopped stays paused through the resume:
  the person resumes it), what a merged story spent after the last board
  or report showed it, the turns a pause made heard (told once more),
  whether the person stopped the last turn (a cut last turn is left to the
  person, shown `stopped`, rather than resumed), and the last `idle` wake
  (told once more).
- **What is kept of a story goes only once it is merged or rejected** (its
  heard and pending turns): no cap evicts anything else, however long the
  epic.
- **The queue's gate** (`orchestrator/gate.ts`): a queued story of an epic
  waits with the reason `{ kind: "epic", epicId, hold }`, `hold` being
  `paused` (paused or over), `budget` (spent, from the spend kept on disk,
  so from the first start after a launch), `elsewhere` (its conversation
  runs on another computer; never on the Blame server a story was placed
  on, see "A story on a server"), `direct` (no working preview environment),
  `branch` (its branch is gone, see below) or `unknown` (not read yet). Its
  card says so. Only the epic's own stories are looked at again, and only
  when its gate changed: no other story's backoff is touched.
- **A lost branch**: each look checks the epic's branch. While no story was
  merged into it, it is made again from the target; once one was, it never
  is (later stories would build without that work and a summary would be
  false): the epic holds (`hold: "branch"`), its state says the branch is
  gone, and `create_stories` and `update_story` refuse until the person
  restores it. `update_story` with `queue` makes a queued story's branch
  back too, not only a held one's.
- **An epic's story never runs Direct**: when the project's preview
  environment broke after the story was created (or Direct is its run
  mode), `stories/start.ts` makes it wait with `hold: "direct"` instead of
  running in the person's folder on its branch.
- **A story on the person's computer (`placement: "host"`)**: for work
  the Linux VM cannot do or check (a GPU, macOS or Windows APIs, a
  device). Run mode and workspace mode `host`: a worktree of its own on
  this computer, outside Blame Runtime (`<app data>/host/worktrees`), on
  the epic's branch like any other; no managed preview, harness not
  isolated (it refuses rm, kill, docker and Git changes). It needs a
  `placementReason`, cannot be held, needs no preview environment, and
  `create_stories` always waits for the person's Allow
  (`orchestrator/placement.ts`), whatever `askBeforeLaunch` says. One
  runs at a time: the next waits with `host-busy` (`hostSeat` in
  `stories/queue.ts`), and `message_story` refuses a host story while
  another works on the computer. `update_story` with `queue` keeps its
  placement. Its agent has no preview tools. `epic_board` lists both environments, with this
  computer's OS, CPU, memory and GPU. A story's place in the app reads
  "this computer". Not on a Blame server (it runs there as the server's
  stories do).
- **A story on a server (`placement: "server"`, `server`)**: for work that
  needs one of the person's machines they added as a Blame server (over
  SSH): its GPU, Linux, memory. The orchestrator stays on this computer;
  the story's worktree, agent, checks and preview are on the server, on
  the epic's branch, which the app pushes there before the start
  (`app.syncProject`). It is created with `runnerId: "server:<id>"` and
  run mode Local Container whatever the person's (a server is Linux: its
  agent's commands run on the server itself, seeing its GPU), after the
  same preview environment check. It needs a `placementReason`, cannot be
  held, and `create_stories` always waits for the person's Allow; the
  server must be one `epic_board` lists in `environments.servers` (name,
  state, OS, CPU, memory, NVIDIA GPUs from `nvidia-smi`; a server of
  before says none) and connected now, else the call is refused. Its
  server reads the project at once (`storyRefresh`), so the story starts
  without waiting for its minute.
  - What the orchestrator asks of it goes to the server's engine host
    through the app (`storyServerCall`, `orchestrator/server-stories.ts`,
    `story-server-epics.ts`): its session's status (never read on this
    computer's engine: that would end its turn there), messages (with the
    orchestrator as their origin), pause, discard, queue, and its work
    with Git (`storyGit`: `diff`, `ls-files` and `grep` only, in its
    worktree). `approve_story` merges it here, as a window's Approve &
    Merge does (`approveHere`): its work committed there, its branch
    fetched here, merged into the epic's branch in the project folder with
    conflicts refused, then the story done on the server. A merge
    conflict crosses the app with its name and files
    (`engineErrorPayload`), so it is refused as any other.
  - Waking: when the server tells the app a story of an epic moved (its
    status or its agent's), the app has this computer's engine host read
    the project again and look at the epic (`storyRefresh`, then
    `epicChanged`, once for a burst of 1.5 s); each look reads the
    server's sessions for ended turns, so a telling the app missed is
    found at the next minute's look.
  - The server's queue starts it while the epic is `active` and holds it
    (`paused`) otherwise, reading the epic from the API every 30 s at
    most; it knows nothing of the budget or the branch, which this
    computer minds before it creates or queues a story.
  - Not covered: the queue's waits on the server are not on this
    computer's board (`epic_board` shows the story queued, without why);
    the person's own acts on it from a window do not mark it theirs
    through the epic's pause; a server that is unreachable leaves its
    stories as they were, and every call to them fails until it is back.

### Tools

Every tool that acts takes a `reason`, one sentence the screen shows as the
decision log: in the person's language, addressed to them ("you", never "the
person"). A refusal is the call's error, read by both: its first
sentence says what happened in plain words for the person (the screen shows
it as "Refused: …"), and what the orchestrator should do comes after. A
story is named by its id or its number (`US-004`); a story of another epic
or none is refused by every tool. The inputs are `OrchestratorToolInputs`
(`engine/orchestrator-protocol.ts`); each answers JSON the model reads.

| tool | input | does | the host refuses when |
| --- | --- | --- | --- |
| `epic_board` | none | The epic (title, status, branch, target), each story (id, number, title, status or `working`, `paused`, what a queued one waits for in words and `needsPerson` when only the person can start it, intent, its `placement` and `server` when not in the VM, model, turns, last turn's outcome and verdict, cost, changes requested), the board's counts, the spend, and where a story can run (`environments`: the VM, this computer, the person's servers). Its last ended turn counts as heard. | |
| `create_stories` | `reason`, `stories: [{ key, title, brief, startsAfter?, intent, hold?, placement?, placementReason?, server? }]` | Creates the stories with the epic's id, its branch as their target, `modelIntent`, the `requestedModel` its intent resolves to (`resolveModelIntent` with the epic's range, providers and hidden models, the account's agent model as fallback) and the person's run mode (Local Container when it is Direct); queued unless `hold`. Ordered so a story comes after those of the call it starts after. Answers each story's key, id, number, model and whether it is queued or held. | the budget is spent; a key is missing or repeated; a dependency is neither a key of the call nor a story of the epic, or is rejected; the keys close a cycle; the project has no working preview environment (its stories would run Direct, in the project folder on its branch, not on the epic's branch) unless every story is held or on the person's computer; a host or server story has no `placementReason` or is held; a server story names no server of the person's, or one not connected; the person's run mode is Cloud Sandbox (the server in a story's sandbox has no conversation of the epic, so it would hold the story for ever) unless every story is held or on the person's computer or a server; no model can be chosen; nothing ranks in the epic's range and the account's agent model is on a provider the epic does not allow, or hidden |
| `update_story` | `reason`, `storyId`, `title?`, `brief?`, `startsAfter?` (ids, replaces the list), `intent?`, `queue?` | Changes a story not started (in the backlog or queued); a new intent resolves its model again; `queue` queues a held one. | the story started; a dependency is not another story of the epic; `queue` with the budget spent, no working preview environment, or Cloud Sandbox as the run mode |
| `story_report` | `storyId` | The last turn's outcome, `verified` (its `finish_task` was accepted and a check passed on the final work), the `failingChecks`, or `unverified` (its `finish_task` was accepted but no check passed on the work, in the harness's words), the error, the agent's whole reply and the screenshots it attached to it (`images`, at most 4, `screenshot:<sha256>` refs, also sent as image blocks so the model sees them: `lastReplyImages` of the session status, each with the blob its tools returned, a preview's screenshot or an image file `read_code` read (the engine names one no text named as `screenshot:<sha256>`, so a host story without a preview can show what it rendered); a story on the VM's engine sends the bytes read from the account instead, and one not readable yet is left out), the files changed against its base (`git diff --name-status` in its worktree plus untracked files, or base to merge once merged), turns, model, cost, changes requested. A story this computer does not run says its outcome is unknown here; one placed on a server is read there. The turn it shows counts as heard. | |
| `story_diff` | `storyId`, `path?` | The story's changes as a unified diff against its base: in its worktree (untracked files shown whole), else base to merge. Run leftovers (`.blame`, `.blame-preview`, `.pnpm-store`, `node_modules`) are left out, here and in `story_report`'s files. Cut at 40,000 characters; `path` narrows it. | the story has no base commit, or neither a worktree nor a merge here; the path leaves the project |
| `message_story` | `reason`, `storyId`, `kind: "answer" \| "changes"`, `message`, `escalate?`, `cheaper?`, `afterTurn?` | Sends the agent the message (a paused or reviewed story works again). To an agent at work it joins the running turn (a steer, read at its next request) unless `afterTurn`, which queues it behind that turn; `escalate` always opens a turn of its own. The answer says which (`delivery`). A message to a story in review is a request for changes whatever its `kind`. `escalate` runs the turn on the next model up (`escalateModel` from its last model, in the epic's range), `cheaper` on the next one down (`cheaperModel`), for a mechanical follow-up; the story keeps it. Answers the requests and messages left. | the budget is spent; a fourth request for changes on the story; a seventh message of any kind to it (the counts are kept on this computer, counted before the message goes); `escalate` when it already runs on the top of the range, `cheaper` on its bottom, both at once |
| `approve_story` | `reason`, `storyId` | Approve & Merge into the epic's branch, with the orchestrator's model for the commit message; the stories that start after it can start. A story that ended `completed` with `unverified` (the harness accepted the finish but no check passed on the work: none covers it, or none could run here) merges too: the result carries `unverified`, the timeline says « without a passing check », and the epic's state keeps it in `unchecked`, listed in the epic's review and in the summary its merge and pull request messages are written from. | the story is not in review; its agent works; neither this computer nor the server it was placed on has its records; its last turn did not end `completed` (the harness did not accept its `finish_task`, or a check failed), or ended `unverified` because a test suite failed on it, whatever the prompt says; its target is not the epic's branch as this host made and kept it, or that branch is the target branch, or the API names another; it ran Direct; the merge of the epic's branch into it conflicts (aborted, never resolved by the merge agent: ask for changes, its agent merges the epic's branch in and passes its checks again) |
| `reject_story` | `reason`, `storyId` | Discards the story; its worktree goes. | the story is merged |
| `end_turn` | `action: "wait" \| "reply" \| "ask" \| "finish"`, `reason`, `question?` and `options?` (ask), `summary?` (finish), `images?` | Ends the turn, whoever wrote last. `images` (at most 6, `{ ref, caption? }`) are screenshots `story_report` showed the orchestrator in this epic (kept with the epic as `shownImages`, so a story merged since still counts), shown above its message like a story's `finish_task` images (`turnReplyImages` reads both), and under the question or the summary of an `ask` or a `finish`; any other ref is refused. It carries no message: what the person reads is the text the orchestrator wrote before it, as in a chat. `wait` sleeps until woken (also after answering the person mid-epic while stories work); `reply` hands the turn back to the person after its message, with no card (chatting before any story, a plan to show first, an answer, a report); `ask` does the same and adds a card, a short `question` with `options` the person clicks, for a decision or an action only they can take; `finish` gives the epic's summary for the person's review. | `wait` while no story of the epic works or will start by itself (a queued story waiting for a story in review, paused, held or rejected, held by the epic, waiting for the person (no model, a missing tool, Git without a name, the runtime to install), or whose start has kept failing for 90 s); `reply` while a story of the epic works or will start by itself, or while the epic is paused with stories not merged or rejected (nothing would wake it: it ends with `wait`); `ask` without a question; `finish` while a story is neither merged (`done`) nor rejected, or without a summary |

With `askBeforeLaunch`, `create_stories` (unless every story is held),
`update_story` when it queues, and `approve_story` need the person's
approval through the engine's approval request. The three tools always
declare `needs_approval`; the host answers the request at once when the
epic does not ask (`Orchestrator.approval`); any other tool's approval
request is the person's. So the tool list, part of the
provider's cached prompt, never changes with the setting, which applies
from the next call; the transcript records each call's approval as
requested and resolved, an instant apart when it was not asked.

### Waking

The host listens to `stories.onTurnEnded`. For a story of an epic whose
conversation runs here, it keeps the ended turn (in
`<userData>/orchestrator-epics.json`) and looks at the epic. It sends the
epic's session one message when:

- no story of the epic is working any more (its agent runs, or it is being
  started or merged), or
- the story that ended is one another story of the epic (not merged or
  rejected) starts after.

It also writes to the conversation when its last turn was cut by a quit or
a crash (`resumed`: it goes on from the board), and when it waits while
nothing of the epic works or will start by itself and no ended turn is left
to tell (`idle`: a story deleted from the board, the budget spent, a story
waiting for the person, a start that keeps failing). An `idle` wake is told
once for each `wait` it ended with: the same wait with the same stories'
states and blocked reasons is not told again, so a story whose start
alternates between an error and another wait cannot wake the orchestrator
over and over; a `wait` accepted after it (something worked then) is
answered by a new `idle` wake once nothing does, so an accepted wait never
leaves the epic with nothing that can wake it. A blocked story's start
attempt (its wait needs the person, or its start keeps failing) is not
work: the queue keeps its wait through the attempt, and it ends with it.
A start counts as failing from its first error until it starts, whatever
it waits for in between, and is blocked after 90 s. A message that waited behind a turn
through a quit is sent on (`promote`). A conversation cut again and again
is resumed three times in a row, then left to the person (it shows
`failed`); a pause's cut does not count.

Nothing is sent while the epic is not `active`, while a turn runs or a
message waits behind one, before its first turn, after `reply` or `ask`, or
after the person stopped its turn (the host's `interrupt`): it is sent when
the epic resumes, the person answers or writes, once that turn ends. When
the person writes while stories work, the orchestrator answers and ends with
`wait`, and the stories' wake still comes (the host refuses `reply` then, as
it would leave nothing to wake it); before any story exists it hands the
turn back with `reply`, or `ask` when it needs a decision (the prompt and
`end_turn` say so).

**The message** is the host's, never the person's: a user message of one
`context` block, no `text` block, whose text is `<orchestrator_wake>`, a
line for the model, a JSON line (`OrchestratorWake`), `</orchestrator_wake>`.
The model reads it as text; the transcript keeps it as a user item whose
blocks are that one context block. `parseOrchestratorWake(blocks)` (in
`engine-protocol`) gives the wake or `undefined`. Only the host writes one:
`send` refuses a window's message whose context reads as a wake ("Only
Blame writes the orchestrator's wake"), so a window can neither show one
nor make a turn count as told. The screen shows it as an event row, never
as something the person wrote. It carries:

- `reason`: `stories`, `resumed` or `idle`;
- `cut?` (with `resumed`): what cut the turn, `pause` (the epic's pause,
  now resumed) or `quit` (Blame stopped while it worked: a quit, a crash,
  the engine stopping); the model's line says which, and a wake written
  before this field reads as `quit`;
- `stories`: each story turn that ended since the orchestrator last heard of
  it: `storyId`, `number`, `title`, `session`, `turn`, `outcome` (the turn's
  status), `verified`, `failingChecks?`, `unverified?`, `error?`, `status` (the story's,
  once the end was applied), `reply?` (its first six lines);
- `board`: the counts (`working`, `queued`, `held`, `inReview`, `paused`,
  `merged`, `rejected`);
- `blocked?`: the queued stories only the person can start, each with
  `storyId`, `number`, `title`, `reason` in words (a start that keeps
  failing gives its error);
- `budget?`: `spent`, `remainingMicroUsd`, with a budget.

The orchestrator calls `story_report` for more.

**Each ended turn is told exactly once, across a quit.** What a wake
carried is in the conversation's records (rewound wakes included), which
the host reads back: that set is what was reported. A wake whose turn
ended before it ever ran (taken back, or dropped behind an interrupted
turn) told nothing: what it carried is told again. An ended turn not in it
is told by the next wake. The candidates are the turns the story service
told, kept here before the wake goes and dropped once the records have
them, and the ended turns of the sessions of the epic's stories this
computer runs (`status`), read again on every look, so a telling lost in a
crash (between the story service's ledger and this file) is found there.
What the orchestrator's own `epic_board` or `story_report` showed it counts
as heard, exactly the turns the answer showed (each story's last ended
turn): no wake repeats them (kept in the same file, the last 500). The
message is in the engine's records by the time `send` answers (the engine
appends it before it accepts the message), so the next look reads it. A
story whose agent still works is left until its end is settled. The host
looks at an epic on each ended story turn, each end of an orchestrator
turn, `epicChanged`, `epicState`, sign-in and every minute, one look at a
time per epic.

## The epic's preview

The person sees the result of every approved story together: **Preview
the epic** in the epic's panel opens a docked preview of the epic's
branch, as a story's preview runs.

- The window asks the host (`epicPreview`); the host asks the desktop
  (`syncEpicPreview`, `epic-preview-worktree.ts`) for a worktree of the
  branch in the runtime VM, next to the stories' worktrees
  (`<worktrees>/<project>/epic-<slug>`), made the first time. Without a
  running Blame Runtime (macOS, Windows) it says so instead.
- It is **detached** (the branch stays free for Approve & Merge) and
  locked like a story's worktree. Its path is kept in the epic's entry
  (`preview`).
- Each approval moves it to the branch's new commit: a forced checkout
  and `git clean -fd` (ignored installs and builds stay), then the
  preview's dependency refresh when it runs. A worktree whose folder went
  is taken over with `worktree add --force --force`, never a `prune`.
- The preview is the story preview with no story (`previewSessionKey`
  `epic:<id>`, `workspaceMode` local-container): the project's run
  configurations, started by the person.
- It gets the project's ignored environment files, as a story's worktree
  does (`prepareStoryEnvFiles`).
- Merging or discarding the epic removes it, with the orchestrator's
  reading checkout (`previews.drop`, `previews.discard`); opening its pull
  request keeps both. The move after an approval runs in the background.
- Not done: the orchestrator's own preview tools on it, checks run on the
  epic's branch after a merge, and the cleanup of an epic deleted (not
  discarded) without a review.

## The review

Once every story is merged or rejected (one at least merged) and the
orchestrator is not working, its screen offers the person the review
(`epicReview`, `orchestrator/review.ts`, under the conversation), on the
computer that runs its conversation:

- **Merge into the target**: the epic's branch goes through the same flow as
  a story's Approve & Merge (`approveAndMerge`): the target merged into the
  branch first (an agent resolves conflicts, with the orchestrator's model),
  then the target fast-forwarded wherever it is checked out, pushed only when
  asked. The epic is written `completed`, with `mergedAt` and `mergeCommit`.
- **Open pull request**: the branch pushed and its GitHub pull request opened
  or found (`openPullRequest`); its URL is kept in `settings.pullRequestUrl`.
  The epic stays open until the person merges it, here or on GitHub.
- Both run in a checkout of the epic's branch: the person's own when they
  checked it out (refused while it has uncommitted changes), else a temporary
  worktree removed afterwards.
- Refused while a story is neither merged nor rejected, when no story was
  merged, while the orchestrator's turn runs, when the branch is not the one
  this host made (or is gone), and once the epic is completed or discarded.

Not built yet: checks run on the epic's branch after each merge, and a
preview of the epic's branch.

## The spend

Computed by the host from the records, never stored by the API:

- a story's cost is what its session's requests cost, rewound ones included
  (`status.spentMicroUsd`, from the transcript's `usage.spent`). It is read
  for the stories this computer runs and at work, and kept per story and
  session in `<userData>/orchestrator-epics.json`, since a merged story's
  session is deleted from this computer;
- the orchestrator's cost is its own session's, read the same way and kept
  there too;
- the epic's total is both; `spent` once it reaches `budgetMicroUsd`. The
  queue's gate reads the kept amounts, never a flag held in memory, so a
  spent epic's stories stay held from the first start after a launch, and
  what a story's ended turn spent is kept before its dependents can start.
  `unpricedRequests` counts requests the catalog had no price for: the
  totals are then a floor.

Not counted: the git flows' agents (commit messages, conflicts), titles and
other tasks, and ultra mode's helpers (sessions of their own).

`epic_board` shows it (as dollars), `epicState` and the `epic` event give it
to the screen (micro-USD, `EpicSpend`). Once the budget is spent the host
refuses `create_stories`, `update_story` that queues and `message_story`,
and the queue holds the epic's queued stories; approving and rejecting go
on, and the orchestrator is woken (`idle`) to wrap up.

## What the screen reads

- `platform.engine.call("epicState", { epicId })` and the `epic` event
  (`onEpic`, `{ type: "epic", epicId, state }`, sent when the state
  changes): an `EpicState` (`engine/orchestrator-protocol.ts`):
  `conversation` (`idle`, `working`, `waiting`, `replied`, `asking`,
  `finished`, `stopped`, `failed`), `approvals` (while `working`, the
  calls of its turn that wait for the person to allow or deny them),
  `problems` (every problem of the epic's own the
  person must act on, each `{ kind, message }`, in this order: `kept-file`
  when what this computer keeps cannot be read, `turn` when the last turn
  failed, `wake` when a wake could not be sent, `branch` when the epic's
  branch is gone after stories were merged into it; a queued story that
  waits for the person is in `blocked`, and why a pause did not take is
  `pause.error`, neither in `problems`), `error` (the first of `problems`,
  kept for compatibility: one shows, the others hide behind it), `question` (`text`, `options`) of an `ask`, `summary` of a
  `finish`, `unreported` (ended turns not told yet), `blocked` (the queued
  stories only the person can start, with why; the epic's own pause is not
  listed, since the person chose it) and `spend`. The epic switcher shows
  working for `working`/`waiting`, needs you for `replied`, `asking`,
  `stopped`, `failed`, any `approvals` or any `blocked`, done for
  `finished`.
- A queued story's card reads the `epic` wait reason (`storyWaitText`).
- `resolveModelIntent` and `escalateModel` come from `engine-protocol`, so
  the screen shows the same choice the host makes.
- `epicChanged({ epicId })` after writing an epic's settings or status.
- `createSession({ session, purpose: "orchestrator", settings })` creates
  the conversation and the epic's branch; `send` with the same settings for
  each of the person's messages; `interrupt` stops a turn for good (it is
  not resumed).
- In the transcript: a user item that `parseOrchestratorWake` reads is the
  host's wake (an event row); each orchestrator tool call is a decision row
  (`name`, the input's `reason` and `storyId`); `approve_story`,
  `create_stories` and `update_story` may show Allow and Deny (an approval
  the host answered at once leaves its records too).

## The screen

- Select **Orchestrator** in the sidebar to return to the current epic.
  The title at the top opens the project's epic history and **New epic**.
  The command palette also offers **New epic**.
- Choose the orchestrator's model in the goal editor's Markdown toolbar.
  Under **Story agents**, choose the providers and model range. Drag the two
  handles to set the range, or focus a handle and use the arrow keys. The
  model names below the slider update as you move it. Bring the handles
  together to use a single model.
  These choices stay with the project's draft and apply from the first turn.
- An open epic uses the chat timeline. The orchestrator writes ordinary
  messages, before, between and after its tool calls, and its last one is
  its answer: no card is needed to say something. Each created story appears
  as a link to its session. Open the work log to inspect tool calls and
  lookups (`story_report`, `story_diff`, `epic_board`, the code and web
  searches); `end_turn` is not a step there. Story updates are grouped by
  report: each says how the story's turn ended ("checks pass" when the
  harness accepted its finish and no check failed, which a turn that changed
  nothing also gets) and the first sentence of the story's reply.
- Under each finished turn stay what its folded work decided: the
  orchestrator's last message before its last decision when the turn has no
  reply of its own, then a **Decisions** list with story chips (merged,
  created, updated, asked for changes, sent a message or answered, refused,
  denied, a refused `end_turn` such as "Tried to wait: refused, nothing would
  wake it"), then how it ended. A call Blame stopped in reads "Outcome
  unknown", never "Refused", and a cut turn has no answer of its own. A wait
  after the orchestrator's words drops its reason; a finish after a reply
  shows the review branch without the summary.
- When an epic of the open project starts waiting for the person (a call
  to approve, a question, the epic finished), a system notification says so
  once per change while Blame is in the background; its click opens the
  epic.
- A card appears only when the orchestrator needs an action from the person
  (`ask`): its short question with the options it offers, under the
  messages. The options and the composer both answer it. Press Command+Enter
  on macOS or Ctrl+Enter elsewhere to send the first option. A `reply`
  leaves no card: the person just writes back.
- The statistics panel stays expanded. It shows the orchestrator's model and
  context, total epic spend, branch, status, and changes reported by the stories.
  Stories are grouped by status and open in the backlog drawer. Pause (Resume
  while paused) and settings are two icon buttons at the panel's top right,
  the look of the fold button the story drawer and the chat give their own
  panel, and stay in place while the panel scrolls. The title can be edited
  in settings.
- The screen reads and writes epics through the API, stories through the
  backlog store filtered by `epicId`, and the queue's wait reasons through
  the story service's events.

## Slices

1. **Engine** (in `main` since 2026-11-22): the purpose, the tools, the
   waking, the epic's branch, the budget refusals, the host's pause. Proven
   with the real engine, real git, the local API and a scripted model, no
   window (`orchestrator.e2e.test.ts`).
2. **Screen** (in `main` since 2026-11-22): the sidebar entry, the epic
   page with its board and settings, the conversation, the removal of Plan
   Mode's interface and of the `plan` purpose.

   The Electron drive (`packages/desktop/scripts/orchestrator-drive.mjs`)
   exercises the conversation and statistics panel with the real engine,
   local API, Git worktrees and a scripted model. Verified scenarios include
   two dependent stories merging, failed checks, questions, allowing and
   denying approvals, pausing and resuming an epic, a blocked story, and
   resolving a conflict before retrying the merge. Its `server` scenario
   (`--server <host> --ssh-config <file>`, a throwaway Linux machine that
   runs this checkout's Blame server) places a story on that server, runs
   it there, wakes the orchestrator from the server's event, reads its
   report and diff there and merges it into the epic's branch on the Mac
   (driven 2026-12-11 against an Ubuntu 24.04 Lima VM).
   Quitting while a story runs can leave it paused after relaunch. Actual
   Local Container and Cloud Preview execution and two computers sharing an
   epic still need a separate run.
3. **Epic review**: the person's merge of the epic into its target, or its
   pull request (in `main` since 2026-11-25, "The review"). Still to build:
   checks on the epic's branch after each merge, a preview of the epic's
   branch.
4. **Later**: agent checks admitted by free memory, an atomic claim so two
   computers never start the same story, previews prepared without a window
   showing the project, a structured question in `finish_task`.
