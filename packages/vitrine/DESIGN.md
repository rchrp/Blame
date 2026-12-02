# Vitrine design

How the home page tells Blame's story, and the rules every section follows.
Read it before changing the home page. Change it when the page changes.

## What the page must make people feel

Blame is for developers who already hand a good part of their work to coding
agents. Agents now write faster than anyone can check, and what we check is a
diff. A diff doesn't run. The app does.

The main character is **the user's app, running, in several copies side by
side**. Not the agent, not the chat. The page moves the visitor from
"reading code" to "watching their app run", in this order:

1. **The pain.** A diff proves nothing. Agents in parallel step on each other.
2. **The idea.** One task, one branch, one running app.
3. **The how.** Blame learns once how to run the project.
4. **The check.** The app next to the diff.
5. **The scale.** Many tasks at once, and epics.
6. **The trust.** Local, open source, no account, your own plan.

Blame is not an IDE, a terminal multiplexer, another AI chat or a security
sandbox. No section may read like one.

## What the page may promise

Only what the stable release ships (v1.3.4 as of December 2026). Check the
README, which is checked against the stable release, before adding a claim.

- Never: a server mode, an agent in the cloud, a mobile app, token savings
  figures, "up to three agents" (there is no limit).
- Blame Cloud is a paid option for cloud previews and Vercel deploys. It is
  mentioned once, quietly, never as the main path.
- Measured numbers come from the README with its conditions (idle previews
  pause after 5 minutes and wake in about a second).

## Art direction

Apple product pages, the MacBook Pro PROLED XDR page in particular: black
almost everywhere, colour only from what the sections show.

- **The hero keeps the 3D landscape.** The story below it runs on plain
  black. The landscape dissolves into black where the story starts, and comes
  back at night for the final call to action, so the page opens and closes in
  the same place.
- **One special background.** The "what a task gets" section sits on a dot
  matrix, a field of tiny lights that switch on like services starting. It is
  the only patterned background on the page.
- **Colour comes from content.** The sample app's product photos, the green
  and red of diffs, the light a laptop screen throws on the page. Chrome stays
  neutral: no gradients on surfaces, no glows on buttons, no coloured borders.
- **Every section is different.** Same black, same type, but each section
  changes one thing: layout (centred, split, two columns), media frame
  (rounded tile, bordered frame, laptop), or motion (pinned sequence, lit
  words, simple reveal). Two neighbours never share all three.
- **Little text, well written.** One headline, at most one short paragraph per
  section. A section with numbers shows only the numbers. Never a wall of
  text, never a comparison table.

### Media frames

| Frame | Look | Used for |
| --- | --- | --- |
| Tile | Radius 28, surface `#111113`, no border, caption under or inside | Highlights, small feature visuals |
| Bordered frame | Radius 28, hairline `rgb(255 255 255 / 10%)`, black inside | The collision, the backlog |
| Laptop | Coded MacBook, black bezel, light spilling on the page under it | The review moment |
| Card | Radius 28, surface `#161618`, centred content | Numbers, trust |

### Tokens

- Background `#000`. Surfaces `#111113` (tile), `#161618` (card),
  `#1d1d1f` (raised). Hairline `rgb(255 255 255 / 10%)`.
- Text: primary `#f5f5f7`, secondary `#a1a1a6`, muted `#86868b` (5.6:1 on
  black, captions and meta only).
- Accent: Blame blue `#2f6bff` for links and the one key detail per visual.
  Diff green `#30c46c` and red `#ff5a5f` only inside diffs and statuses.
- Type: Inter (variable, optical sizes) for the whole site, weights 400, 500
  and 600. Display text uses the display optical size and tight tracking.
  - Section headline: 40 → 64 px, 600, line height 1.06, tracking -0.022em.
  - Eyebrow: 17 → 21 px, 600, primary colour, sentence case.
  - Lead: 19 → 21 px, 400, line height 1.4, muted, with an optional bold
    primary lead-in ("Set up once. Blame reads…").
  - Caption: 15 → 17 px, same two-tone rule.
  - Numbers: 40 → 56 px, 600, tabular.
- Radius: 28 tiles and frames, 16 cards inside them, 10 controls, 6 chips.
- Spacing: sections 160 px apart on desktop, 96 on phones. Text column at
  most 980 px, wide media at most 1180 px.
- Motion: one easing `cubic-bezier(0.22, 1, 0.36, 1)`. Reveals rise 16 px
  and fade over 700 ms. Pinned sequences are scrubbed by the scroll, never
  played on a timer. Nothing loops except the highlights gallery, which can
  be paused. With reduced motion everything is shown in its final state.

## The sections

Copy is English. Each line below is the actual copy, or its intent when the
copy lives in the code.

0. **Hero** (unchanged): the 3D landscape, the headline, the demo loop.
1. **Highlights.** "Get the highlights." and a "Watch the film" link that
   opens the full demo. A horizontal gallery of five tall tiles that advances
   by itself, with a progress pill and a pause button (Apple's gallery):
   its own running app; see it before you merge; set up once; as many as you
   like; yours.
2. **Statement.** One paragraph in large type whose words light up as you
   scroll, ending on "A diff doesn't run. Your app does."
3. **Collision.** Eyebrow "The catch". "Three agents. One localhost:3000."
   Headline left, short paragraph right, then a bordered frame where three
   agents hit one shared port, database and Docker stack, and the errors
   arrive one by one.
4. **The idea** (pinned). "One task. One branch. One running app." One app
   window splits into three copies of the user's app, each with its change,
   its branch, its ports and its database. Ends on "Worktrees isolate the
   code. Blame isolates the whole app."
5. **What a task gets** (dot matrix). "Everything a task needs. Nothing it
   shares." Six big words with one-line captions, nothing else.
6. **Setup.** "It learns your project once." Split: text left, the Preview
   Environment card right (services, install, migrate, seed, validated). Then
   three small captions: read once, yours to edit, checked at every commit.
7. **Review** (laptop). "Open the app. Then read the diff." A laptop rises
   with Blame's review screen: the task's app beside its diff. Under it two
   tiles: the agent checks its own work in a real browser; you merge, open a
   PR or send it back.
8. **Parallel.** "Run as many as you like." A wide bordered frame with a busy
   backlog, then a card with two numbers: 5 min until an idle preview pauses,
   about 1 s to wake it.
9. **Epics.** "Hand it a whole goal." A tile where a goal becomes tasks, the
   tasks merge into the epic branch as their checks pass, and the last merge
   waits for you.
10. **The little things.** A grid of tiles of different sizes: a model per
    task, component previews, picture in picture, Code Practices, desktop
    apps, MCP servers, new projects.
11. **Trust.** A single centred card: free, open source, no account, runs on
    your computer, your Claude or ChatGPT plan, an API key or a local model.
    Provider logos under it. One quiet line about Blame Cloud.
12. **Finale.** The landscape returns at night. "Don't just read the diff. See
    your app run." Download and GitHub.

## The sample app

The visuals never show Blame's own website as "the user's app": they show
**Kiln**, a small ceramics shop with products, a cart and orders, so a
database makes sense. It is drawn in code in three variants, one per task:

| Task | Branch | Port | Change |
| --- | --- | --- | --- |
| US-12 Dark theme for the shop | `story/us-12-dark-theme` | `:46021` | Whole shop in dark |
| US-13 Show what's left in stock | `story/us-13-stock` | `:46023` | Stock badges on products |
| US-14 Winter collection banner | `story/us-14-winter` | `:46025` | A deep blue banner on top |

Product photos are coded objects (glazed bowls and cups on coloured
backdrops), the main source of colour in the story.

## Code

- `app/(en)/page.tsx` renders the hero, then `components/home/home-story.tsx`.
- Each section is one file in `components/home/`, with its own CSS module.
  Shared pieces: `section.tsx` (eyebrow, headline, lead), `frames.tsx`
  (tile, bordered frame, laptop), `kiln.tsx` (the sample app), `reveal.tsx`
  and `use-scroll-progress.ts` (scroll-driven motion).
- Pinned sequences use GSAP ScrollTrigger with `scrub`, set up in
  `useLayoutEffect` and killed on unmount. Native scrolling, no smooth-scroll
  library and no snapping.
- The 3D stage (`components/story/story-stage.tsx`) stops rendering while the
  story covers it.
- Every visual is `aria-hidden` with a text alternative in the copy; every
  section works at 375 px wide.
