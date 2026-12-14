---
version: alpha
name: Skill Replay
description: A signal-box board that shows where a skill change re-routes past Jira tickets.
colors:
  primary: "oklch(33.7% 0.055 237.8)"
  paper: "oklch(96.1% 0.014 93)"
  paper-2: "oklch(92.4% 0.02 91.6)"
  paper-3: "oklch(88.5% 0.022 90)"
  ink: "oklch(33.7% 0.055 237.8)"
  ink-2: "oklch(27% 0.05 238)"
  muted: "oklch(49.6% 0.021 224)"
  rule: "oklch(85.7% 0.01 155)"
  rule-strong: "oklch(70% 0.015 200)"
  go: "oklch(43.5% 0.091 159.8)"
  go-wash: "oklch(93% 0.035 160)"
  stop: "oklch(47.5% 0.154 26.8)"
  stop-wash: "oklch(93% 0.03 27)"
  focus: "oklch(45% 0.16 255)"
  band: "oklch(33.7% 0.055 237.8)"
  on-band: "oklch(96.1% 0.014 93)"
  on-band-muted: "oklch(84% 0.02 230)"
  on-band-go: "oklch(82% 0.11 160)"
  on-band-stop: "oklch(80% 0.1 28)"
  on-band-focus: "oklch(88% 0.12 95)"
typography:
  verdict:
    fontFamily: Archivo Narrow
    fontSize: 2.5rem
    fontWeight: 650
    lineHeight: 1.08
  section:
    fontFamily: Archivo Narrow
    fontSize: 1.5rem
    fontWeight: 650
    lineHeight: 1.2
  body:
    fontFamily: Archivo Narrow
    fontSize: 1.0625rem
    fontWeight: 400
    lineHeight: 1.5
  mono:
    fontFamily: IBM Plex Mono
    fontSize: 0.875rem
    fontWeight: 400
    lineHeight: 1.55
spacing:
  3xs: 2px
  2xs: 4px
  xs: 8px
  sm: 12px
  md: 16px
  lg: 24px
  xl: 40px
  2xl: 64px
rounded:
  card: 6px
  pill: 999px
---

## Overview

Skill Replay is a regression test for the AI agents in a Jira site: a skill change is replayed on past tickets as Jira knew them, and the screen shows every decision it moves. The direction is "L'aiguillage", a railway signal box: each ticket is a train, the added line is a switch, and the team a person chose in Jira is the platform. It runs as a Forge Custom UI page, so fonts and pictures are self-hosted and the page makes no external request.

The screen reads top to bottom as the demo (v6, 11 Dec 2026): the answer first, then the proof. The first screen pairs a short computed title ("One line fixed 3 tickets and broke 1.") and three figures (Skill A, Skill B, tickets broken) with the signal panel: the added line, then the incident and the first regression drawn large across three station signs. Then the board of every ticket with the desk (selected ticket, your call), why the replay rewinds Jira (diff and the two plates), the same test on three projects, the replay form, a new run, and the notes. Every headline, count and verdict is computed from the recorded or new run, never typed into the markup.

## Colors

- `paper` is the enamel ground; `paper-2` is a raised plate (the diff, the selected row); `ink` is text, tracks and frames.
- `go` belongs to the added line and every fix; `stop` belongs to a regression only. Neither is decoration.
- A regression is never colour alone: it carries the word "Regression", a filled tag and a buffer-stop end on its track, so it reads in greyscale.
- `band` is the replay form surface; text, focus and signals on it use the `on-band-*` roles.

## Themes

| Token | Dark value |
|---|---|
| paper | oklch(21.5% 0.03 238) |
| paper-2 | oklch(26% 0.035 238) |
| paper-3 | oklch(30% 0.035 238) |
| ink | oklch(94% 0.014 93) |
| ink-2 | oklch(98% 0.01 93) |
| muted | oklch(77% 0.02 224) |
| rule | oklch(36% 0.02 230) |
| rule-strong | oklch(52% 0.02 225) |
| go | oklch(78% 0.13 160) |
| go-wash | oklch(30% 0.05 160) |
| stop | oklch(74% 0.15 27) |
| stop-wash | oklch(31% 0.06 27) |
| focus | oklch(85% 0.12 95) |
| band | oklch(16.5% 0.03 238) |
| on-band | oklch(94% 0.014 93) |

The dark theme follows `prefers-color-scheme`; active tracks brighten and guides stay recessed.

## Typography

- Archivo Narrow names things, like station signs: headlines, team names, buttons, labels. Uppercase is kept for the large then/now plates only.
- IBM Plex Mono is for ticket keys, skill text and the diff, and the team names an agent answered.
- Headlines and labels stay sentence case and untracked.

## Layout

- The container is 1440px with a 48px gutter, 24px under 60rem and 16px under 40rem.
- Desktop: the title and figures take 5 of 12 columns, the signal panel 7; title, sentence, figures and the primary action are visible at 1280 x 800. The board takes the main column and the desk sits sticky beside it; the diff sits beside the incident plates.
- Under 68rem the first screen stacks: title, sentence, figures, actions, then the panel. The panel keeps its three lanes at every width (they are a third of the panel each) and writes each route in words under the drawing.
- The board shares three lanes (streams, clients, group-coordinator) under one header. Under 52rem the shared lanes and the drawn tracks are dropped; every row writes its departure, arrival and Jira's choice in words.

## Shared frame: ShopFlow and the Kafka demo (12 Dec 2026)

ShopFlow (`#project`) and the recorded Kafka demo (`#home`, `#review-cards`, `#tickets`, `#proposal`, `#history`, `#agent`) are one product with one promise: **a person's decision becomes a test that can block a change**. In ShopFlow the test can block a routing rule; in Kafka it can block a new version of the AI router. The Kafka home says so in its lead and names the ShopFlow demo.

- Ground: `--taste-ground` cream on `html` and `body`, so the page is cream before the script paints (no orange flash). No desk colour, ring binding, dot grid, framed sheet or hard shadow; `--hard` is transparent. Orange survives only as the pencil's eraser.
- Bar: cotton, a 1px `rule-2` hairline under it, 64px. "Takeover" in Gochi Hand with the pencil, then a mono context after a hairline: "Sample project SHOP" / "Jira project KEY" on the project page, "Recorded demo Kafka" on the Kafka pages.
- The way across: one `.project-switch` link, mono, underlined. From the project: "Kafka demo →". From Kafka: "← ShopFlow demo" (public build), "← Jira project KEY" (Forge), "About Jira integration" (no project). Built by `barContext` / `switchLink` in `workspace.ts`. Under 640px the Kafka context and pencil hide so the way back keeps its row.
- Kafka nav: plain Gochi Hand words; the current page is yellow (`--taste-accent`) with an ink frame, like the pressed "To review" filter. No per-tab colours.
- Titles: page titles are hand-written (welcome, page heads, verdict, session end, ticket page); ticket titles stay in the body face. Gochi Hand uses `font-display: block` so titles never swap face after load.
- Accent: yellow is the one accent (highlighted word, current tab, margin note, "To review"). Mint and lilac stay inside the robot sketch only.
- Kafka home shows three facts. “To review” separates the original Version A disagreements from the remaining queue after saved tests or a version change. “Recorded answers” gives the date, model and scores, and identifies local replays when available. “Your tests” explains browser storage and how it differs from ShopFlow and Jira. Derive counts from the recording and current review state.

## Jira project page (#project)

Inside Jira the page runs with `layout: blank` (manifest), so it owns the whole viewport and Jira adds no title. It reads as a product page, in the shared frame below.

- Bar: "Takeover" in Gochi Hand, then "Jira project KEY" in mono after a hairline, the Kafka demo link on the right. One row down to 390px.
- Hero: the computed title "Routing review for KEY" in Gochi Hand (40–64px), one lead sentence under it. No max-width on the page; padding `clamp(20px, 4vw, 64px)`.
- Figures: the four filters are the key figures, between two ink rules, label above a mono number. "To review" is the largest and turns yellow (`--taste-accent`) when selected; a pressed filter is cotton with an ink frame. 2 × 2 under 640px.
- Decisions: one cotton card per ticket on an auto-fill grid (min 300px); an open card spans the row for its form. The "Proposed rule" panel sits sticky in a 360–480px column and drops below the list under 1100px.
- Choices are chips, never drop-down menus: components are a radio group of pill chips (checked = filled ink), the words a pattern shares are toggle buttons (`aria-pressed`). Native radios keep arrow-key navigation.
- The rule's measure table stacks into labelled rows under 640px, so the verdict column never scrolls out of view.
- Below a rule, "Look up any ticket" holds the ticket form and the team's tests.
- Empty project (no routing decision, no rule history): `project-welcome.ts` replaces the zero counters with one hand-written title ("KEY has no routed tickets yet"), one sentence and two choices. "Try with sample tickets" is the yellow card (the one accent); "Set up my project" is cotton. From 1280px the title sits left and the choices right; under 640px they stack. Any error or unknown reply opens the normal page with its error: the sample never stands in for a failure.
- Sample mode: a yellow strip above the page says the six ShopFlow tickets live in this tab's memory and that the Jira project is unchanged, with "Reset sample" and "Back to KEY". Below it, the same review page in its ShopFlow copy, driven by the public demo's engine (`scripts/shop.mjs`).
- Setup guide: three numbered cotton steps (components, a component on a few tickets, check again). Step 1 names the components Jira already returned; step 3 re-reads the project and opens the review page as soon as a decision exists.
- Local check: `npm run dev`, then open `/?fake-jira` (SHOP double from `fixtures/shop-demo.csv`, real `project` resolver, dev server only). `/?fake-jira=empty` shows the empty-project welcome, `/?fake-jira=error` a refused read.

## Elevation & Depth

No shadows. Depth comes from surface change (paper, plate, band) and frame weight.

## Shapes

Corners are softened like enamel signs (`rounded.card`). Frames are 1.5px or 2px in ink; the selected row takes a 4px inset bar on its left edge.

## Components

- Signal panel: a `band` surface. The added line in mono with a green bar, three enamel station signs (filled `on-band`, `band` text), then one route per ticket: key, tag, title, the drawing, and the route in words. A route is a wide bed in the signal colour with a dark rail inside it; the ring is Jira's platform; a fix ends in an arrowhead inside the ring, a regression on a buffer stop outside it. A legend names dot, arrow and ring.
- Figures: three cells between two ink rules, the value in display weight, the label under it; Skill B in `go`, the broken count in `stop`.
- Projects table: one row per recorded experiment, the current one on `paper-2` with the ink bar; broken counts in `stop`, the incident as fixed (`go`) or still missed (`stop`) in words. The Kafka row follows the board, contested tickets included; the other two are recorded figures recomputed by `src/experiments.test.ts`.
- Track: two horizontals joined by one short oblique, from Skill A's team to Skill B's. A ring marks the team Jira chose. A fix ends in an arrowhead; a regression ends on a buffer stop. Only the selected row is drawn bold.
- Plates: "At decision" and "Today" are two plates of the same size, separated by a buffer post. The past plate is outlined; today's is filled ink.
- Provenance plate: a recorded run and a new run each carry a two-part plate (label, then detail); a new run's plate is green.
- Actions: one filled primary action per surface. Controls are 44px high at least, with a 3px focus outline that appears instantly.

## Do's and Don'ts

- Do keep recorded results and new runs visibly separate, each with its provenance plate.
- Do keep contested references and "Keep Skill B" visibly local to the page: nothing is written to Jira.
- Don't add a CDN or Google Fonts link; add a licensed file under `src/fonts` and its licence under `public/licenses`.
- Don't add entrance animation; state changes update in place.
- Don't bring back the generated switchyard illustration: the signal panel is the picture (its terms of use for a public submission were never confirmed).
- Don't draw every ticket as a bold route: one bold track at a time, the others thin.
