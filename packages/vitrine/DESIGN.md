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
- **Colour comes from pictures.** The sample app's ceramics and its themes,
  the deep colour behind each highlight tile (navy, green, plum, ember,
  Blame blue, lit from below like a studio backdrop), the wall of coloured
  copies, the light a laptop screen throws on the page. Chrome stays
  neutral: no gradients on buttons or text, no glows, no coloured borders.
- **Every section is different.** Same black, same type, but each section
  changes one thing: layout (centred, text beside its visual, tiles), media frame
  (rounded tile, bordered frame, laptop), or motion (pinned sequence, lit
  words, simple reveal). Two neighbours never share all three.
- **One idea per screen.** A section is one block of text (an eyebrow, a
  headline, at most one short sentence or two), then one visual. Never two
  blocks of text in a row, never a headline on one side and its paragraph
  on the other, never text scattered around a visual. Captions under a
  visual are one short line each. A section with numbers shows only the
  numbers. No comparison tables.
- **Hierarchy from size, not from weight.** The headline is far bigger than
  everything else; the eyebrow and the lead are small and grey. Big moments
  (the statement, the category line, the finale) are alone on their screen.
- **Sections stand apart.** Wide black space between sections (up to
  14rem), and every section ends on its visual, so the next headline never
  sits under the previous section's text.

### Media frames

| Frame | Look | Used for |
| --- | --- | --- |
| Tile | Radius 28, surface `#111113`, no border, caption under or inside | Highlights, small feature visuals |
| Bordered frame | Radius 28, hairline `rgb(255 255 255 / 10%)`, black inside | The shared terminal, the trust card |
| Laptop | Coded MacBook, black bezel, light spilling on the page under it | The review moment |
| Card | Radius 28, surface `#161618`, centred content | Numbers |

### Tokens

Inter for everything. The scale, at desktop sizes:

| Role | Size | Weight | Colour |
| --- | --- | --- | --- |
| Punch line, finale | 84 → 96 px | 600, tracking -0.04em | primary, first line grey |
| Section headline | 76 px (40 on phones) | 600, tracking -0.03em | primary |
| Lit paragraph | 46 px | 600 | primary, unlit words at 20% |
| Big word or number | 52 → 56 px | 600 | primary |
| Eyebrow | 19 px | 600 | secondary |
| Lead | 19 px, line height 1.5 | 400 | muted |
| Caption | 17 px | 400, bold primary lead-in | muted |

- Background `#000`. Surfaces `#111113` (tile), `#161618` (card),
  `#1d1d1f` (raised). Hairline `rgb(255 255 255 / 10%)`.
- Text: primary `#f5f5f7`, secondary `#a1a1a6`, muted `#86868b` (5.6:1 on
  black, captions and meta only).
- Accent: Blame blue `#2f6bff` for links and the one key detail per visual.
  Diff green `#30c46c` and red `#ff5a5f` only inside diffs and statuses.
- Type: Inter (variable, optical sizes) for the whole site, weights 400, 500
  and 600. Display text uses the display optical size and tight tracking.
- Radius: 28 tiles and frames, 16 cards inside them, 10 controls, 6 chips.
- Spacing: sections up to 224 px apart on desktop, 128 on phones. Text
  column at most 980 px, leads at most 576 px, wide media at most 1180 px.
- Motion: one easing `cubic-bezier(0.22, 1, 0.36, 1)`. Reveals rise 16 px
  and fade over 700 ms. Pinned sequences are scrubbed by the scroll, never
  played on a timer. Nothing loops except the highlights gallery, which can
  be paused. With reduced motion everything is shown in its final state.

## The sections

Copy is English. Each line below is the actual copy, or its intent when the
copy lives in the code.

0. **Hero** (unchanged): the 3D landscape, the headline, the demo loop.
1. **Highlights.** "Get the highlights." and a "Watch the film" link that
   opens the full demo. Five tall tiles on deep colours that advance by
   themselves, with a progress pill and a pause button (Apple's gallery):
   its own running app; see it before you merge; set up once; as many as
   you like; yours.
2. **Statement** (pinned). Alone on the screen, a paragraph whose words
   light up as you scroll, then "A diff doesn't run. Your app does."
3. **Collision.** "Three agents. One localhost:3000." One shared terminal
   where three agents write, one line at a time, and break each other.
4. **The idea** (pinned). "One task. One branch. One running app." One app
   window splits into three copies of the user's app, each with its change;
   under each, only its task and its branch.
5. **Matrix** (dot field). The category line, "Worktrees isolate the code.
   Blame isolates the whole app.", then six big words of what a task gets:
   branch, ports, containers, database, variables, preview.
6. **Setup.** "It learns your project once." Text left, the Preview
   Environment card right; then three one-line facts.
7. **Review** (laptop). "Open the app. Then read the diff." A laptop opens
   on Blame's review screen; two tiles under it: the agent checks its own
   work, you decide.
8. **Parallel.** "Run as many as you like." A wall of coloured copies of the
   app drifting with the scroll, then a card with two numbers: 5 minutes
   until an idle preview pauses, about 1 second to wake it.
9. **Epics.** "Hand it a whole goal." A tile where a goal's tasks pass their
   checks and join the epic branch one after the other; the last merge waits
   for you.
10. **There's more to like.** Tiles of different sizes, one feature and one
    line each: a model per task, component previews, Picture in Picture,
    Code Practices, desktop apps, MCP servers, new projects.
11. **Trust.** One centred card: "Your computer. Your code. Your plan." Free,
    open source, no account, the provider you connect; provider logos. One
    quiet line about Blame Cloud under it.
12. **Finale.** The landscape returns at night. "Don't just read the diff. See
    your app run." Download and GitHub.

## The sample app

The visuals never show Blame's own website as "the user's app": they show
**Kiln**, a small ceramics shop with products, a cart and orders, so a
database makes sense. It is drawn in code in three variants, one per task:

| Task | Branch | Port | Change |
| --- | --- | --- | --- |
| US-12 Winter collection in the hero | `story/us-12-winter` | `:46021` | The hero on a deep blue |
| US-13 Dark theme for the shop | `story/us-13-dark-theme` | `:46023` | Whole shop in dark |
| US-14 Show what's left in stock | `story/us-14-stock` | `:46025` | Stock badges on products |

Two more variants, `sale` (an ember red hero) and `sage` (a green theme),
only appear in the wall of copies.

Product photos are coded objects (glazed bowls and cups on coloured
backdrops), the main source of colour in the story.

## Code

- `app/(en)/page.tsx` renders the hero, then `components/home/home-story.tsx`
  (the black story, then the finale).
- Each section is one file in `components/home/`, with its own CSS module.
  Shared pieces: `home.module.css` (tokens, type, frames), `section.tsx`
  (header and lead), `browser-frame.tsx`, `laptop.tsx`, `kiln.tsx` (the
  sample app), `blame-ui.tsx` (Blame's own screens, redrawn) and
  `use-scroll-progress.ts` (scroll-driven values). Reveals use
  `components/scroll-reveal.tsx`.
- Pinned sequences use GSAP ScrollTrigger with `scrub`, inside
  `gsap.matchMedia` so reduced motion (and, for the copies, phones) get the
  static layout. A pinned element sits in a wrapper of its own, so React
  never sees the pin spacer. Native scrolling, no smooth-scroll library and
  no snapping.
- The 3D stage (`components/story/story-stage.tsx`) stops rendering while the
  story covers it.
- Every visual is `aria-hidden` with a text alternative in the copy; every
  section works at 375 px wide.
