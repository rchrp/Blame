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

## Quality bar

A self-critique against Apple's page (December 2026) set these rules:

- **Every picture is a render or a photograph.** Objects drawn in CSS
  (gradient ceramics, a flat laptop, blurred "light") read as mock-ups.
  Products and art come from three.js renders; the sample app shows real
  photographs. CSS draws interfaces only.
- **What we stage must be worth looking at.** Apple shows pro work. The
  sample app is a photographer's portfolio, not a generic shop.
- **Colour and contrast live in the pictures**: rendered skies behind the
  highlights, the photographs, glowing orbs, a screen's light on a
  keyboard. The page around them stays black and quiet.
- **Depth over decoration.** A laptop is a real 3D object with its light on
  the floor; images have feathered edges, never a visible box.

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
- **Colour comes from pictures.** The sample app's photographs, the
  hero's ground rendered under five skies behind the highlight tiles (blue
  hour, aurora, violet, ember, electric blue), the wall of coloured copies,
  glowing orbs, the light of a laptop's screen. Chrome stays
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
| Laptop | A three.js render of a real MacBook Pro model (CC BY, credited under it, the maker's logo left out), played frame by frame by the scroll: shut in the dark, it opens, its screen comes on and lights the keys and the floor, and the real app works on it | The review moment |
| App shot | A capture of the real app on Halde (`app-shot.tsx`): a whole window or a part of one, radius 12-14, hairline edge, deep shadow; or bare, its background keyed out, laid straight on its tile (the decision's buttons) | Highlights, setup, review, epics, extras |
| Browser window | Safari's dark toolbar redrawn (`browser-frame.tsx`): lights, history, a centred address field, the user's app inside. Each window is its own stack, so its light edge never shows over a window laid on it | The copies, the agent's check |
| Live orb | A glass sphere drawn in WebGL (`orb.tsx`), lit by the light that runs around a working story's card in Blame (its "story-progress" border effect: the same blue to sky ramp, stroke, near and far glow), turning around its rim and scattered into the glass. The statement's has the app's blue; the epics' are violet, amber and emerald | The statement, epics |
| Orb | A three.js render of a glowing orb on black, screened into the page | Trust |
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
  Code, commands and branches use Geist Mono (`--code`).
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

0. **Hero.** The 3D landscape and the demo loop. "Free, open-source desktop
   app for coding agents" above "Don't just read the diff. See your app
   run.", the second line in the blue highlight, then the explainer as in
   the README: "Every task you give an agent gets its own running copy of
   your app: its own containers, ports, and a fresh database if you want
   one." Under the buttons: "macOS, Windows and Linux · No account needed".
   The finale repeats the slogan, so the page opens and closes on it.
1. **Highlights.** "Get the highlights." and a "Watch the film" link that
   opens the full demo. Five tall tiles on rendered skies that advance by
   themselves, with a progress pill and a pause button (Apple's gallery):
   its own running app; see it before you merge; set up once; as many as
   you like; yours.
2. **Statement** (pinned). Alone on the screen, a paragraph whose words
   light up as you scroll, then "A diff doesn't run. Your app does.", both
   lines centred over the live orb. The orb is dark glass under the first
   line and comes on with the second, lit like a story's card while its
   agent works; once on, its light keeps turning and its glow breathes.
   With reduced motion it is drawn once, on.
3. **Collision.** "Three agents. One localhost:3000." One terminal window
   split in three panes, one per agent, with real commands: the first dev
   server takes port 3000, the second fails with `EADDRINUSE`, the third
   migrates a database the others share and its tests run against the
   wrong app.
4. **The idea** (pinned). "One task. One branch. One running app." One app
   window splits into three copies of the user's app, each with its change;
   under each, only its task and its branch.
5. **Matrix** (dot field). The category line, "Worktrees isolate the code.
   Blame isolates the whole app.", then six big words of what a task gets:
   branch, ports, containers, database, variables, preview.
6. **Setup.** "It learns your project once." Text left, the Preview
   Environment card right; then three one-line facts.
7. **Review** (laptop). "Open the app. Then read the diff." A stage sticks
   to the screen while the scroll plays 120 rendered frames: the laptop,
   shut in the dark, opens; its screen comes on and lights the scene; on
   it, the real app opens US-14's preview, closes it and merges the story.
   With reduced motion, the preview frame stands alone. Two tiles under
   it: the agent checks its own work, you decide.
8. **Parallel.** "Run as many as you like." A wall of coloured copies of the
   app drifting with the scroll, then a card with two numbers: 5 minutes
   until an idle preview pauses, about 1 second to wake it.
9. **Epics.** "Hand it a whole goal." The real orchestrator on the page's
   black, no tile: the goal, the stories it created, the ones running, and
   a message typed in its composer. Its background is keyed out and its
   window is glass, with a hairline edge and rounded corners; three live
   orbs (violet, amber, emerald) sit behind it at scattered places, dimmed
   and blurred through it. Only the app fades in: a fading parent would
   switch the glass's blur off until the fade ends.
10. **There's more to like.** Tiles of different sizes, one feature and one
    line each: a model per task, component previews, Picture in Picture,
    Code Practices, desktop apps, MCP servers, new projects.
11. **Trust.** One centred card under a small blue orb: "Your computer.
    Your code. Your plan." Free,
    open source, no account, the provider you connect; provider logos. One
    quiet line about Blame Cloud under it.
12. **Finale.** The landscape returns at night. "Don't just read the diff. See
    your app run." Download and GitHub.

## The sample app

The visuals never show Blame's own website as "the user's app": they show
**Halde**, a landscape photographer's portfolio that sells prints in small
editions, so orders and a database make sense. It is a real page, built in
`~/Documents/blame-demo-motion/halde` (one HTML page, its CSS and free
Unsplash photos), exported per variant with `node scripts/export-halde.mjs`
and shown in the story as images (`public/art/halde`, `halde.tsx`): its
series fills the hero under a clear header, with the title in white.

| Task | Branch | Port | Change |
| --- | --- | --- | --- |
| US-12 Winter Light in the hero | `blame/story-12-winter-light-in-the-hero` | `:46021` | The hero shows the new series |
| US-13 Dark theme | `blame/story-13-dark-theme` | `:46023` | Whole site in dark |
| US-14 Edition badges | `blame/story-14-edition-badges` | `:46025` | "3 of 25 left" and "Sold out" on prints |

These are the names the real app shows: the demo app's `?halde` mode
(`demo-app/src/halde.ts`) gives its stories Halde's titles, branches,
diffs and previews. The collision's agents, before Blame, work in plain
folders (`halde-us-12`...) on branches of their own.

Two more variants, `exhibition` and `aurora`, only appear in the wall of
copies. The photographs are free Unsplash photos (Unsplash License):
lofoten `photo-1779991830181-f3493f08be2f`, bluehour
`photo-1705520354258-302bf84134ce`, aurora-violet
`photo-1531366936337-7c912a4589a7`, dune `photo-1708748513828-2227f6d39c04`,
aurora `photo-1517928260182-5688aead3066`, roses
`photo-1502736842968-bcaab72d0700`, wave `photo-1510279770292-4b34de9f5c23`,
turquoise `photo-1494879540385-bc170b0878a7`.

## Art pipeline

Everything is made in `~/Documents/blame-demo-motion`, then converted with
`cwebp` into `public/art`.

**Renders** (`src/art`), Remotion on the installed Chrome:

| Composition | Source | Output |
| --- | --- | --- |
| `Art-ground-<sky>-wide` / `-tall` | `art-stage.ts`, `palettes.ts`: the hero's ground under five skies | `ground-<sky>-wide.webp` (2000 px), `-tall.webp` (900 px) |
| `Art-orb-cube` | `orb-scene.ts` | `orb-small.webp` |
| `Art-laptop-sequence` (120 frames) | `LaptopSequence.tsx`, `laptop-model-scene.ts`: "macbook pro M3 16 inch 2024" by jackbaeten (Sketchfab, CC BY 4.0, `public/art/models`), its lid turned on its hinge, its screen fed with the app's frames (at 2x, unfogged, at full brightness), 3000 × 2000 | `laptop/000-119.webp` (2550 × 1700), `laptop/small/` (1200 × 800) |

Stills: `npx remotion still src/index.ts <Still> out/art/<name>.png`, then
`cwebp -q 82 -m 6 -resize <width> 0`. The laptop: `npx remotion render
src/index.ts Art-laptop-sequence out/laptop-sequence --sequence
--image-format=png`, then `scripts/export-laptop.sh`. The model's licence
asks for credit: the review section shows it under the laptop.

**The real app** on Halde: the demo app (`demo-app`, Blame's
`packages/app` on a fake API, its clock stepped by the capture) in its
`?halde&launch` mode.

- Screens: `node scripts/capture-halde.mjs` (2x PNGs in
  `out/screens-halde`), cropped by `scripts/export-app-shots.sh` into
  `public/art/app/<shot>.webp` and `-small.webp`, shown with `AppShot`.
  A shot laid bare on the page has the app's background keyed out by the
  export (the decision's buttons, `#0d0d0d`; the orchestrator from the
  `epic-composer` screen, `#0a0a0a`).
- The laptop's screen: `LAUNCH=1 SCALE=2 node scripts/capture-video.mjs
  laptop` plays the `laptop` scenario of `src/scenario.ts` (open US-14's
  preview, close it, Approve & Merge) frame by frame into
  `public/video-laptop`, with the cursor's path in
  `src/capture-laptop.json`; the render draws the cursor over each frame.

## Code

- `app/(en)/page.tsx` renders the hero, then `components/home/home-story.tsx`
  (the black story, then the finale).
- Each section is one file in `components/home/`, with its own CSS module.
  Shared pieces: `home.module.css` (tokens, type, frames), `section.tsx`
  (header and lead), `browser-frame.tsx`, `halde.tsx` (the sample app),
  `app-shot.tsx` (captures of the real app), `laptop-sequence.tsx` (frames
  played by the scroll), `orb.tsx` (the live orb, one WebGL shader drawn
  only while on screen) and `use-scroll-progress.ts` (scroll-driven
  values). Reveals use
  `components/scroll-reveal.tsx`.
- The laptop's stage sticks with CSS (`position: sticky`) and draws its
  frames on a canvas as a scrubbed GSAP tween moves; its frames load when
  the section is a screen and a half away, the first one first.
- Pinned sequences use GSAP ScrollTrigger with `scrub`, inside
  `gsap.matchMedia` so reduced motion (and, for the copies, phones) get the
  static layout. A pinned element sits in a wrapper of its own, so React
  never sees the pin spacer. Native scrolling, no smooth-scroll library and
  no snapping.
- The 3D stage (`components/story/story-stage.tsx`) stops rendering while the
  story covers it.
- Every visual is `aria-hidden` with a text alternative in the copy; every
  section works at 375 px wide.
