---
summary: Look of the web app beyond ADR 0002 - shadows, status pills, empty states, menus, digits, danger style, colours by meaning, breaking of names and facts, narrow phones, paper; read before changing styles or a shared part
updated: 2026-12-30
source: Chris (the look's second pass, variants A and B, 2026-12-22; weights and Marke fein, 2026-11-13 and 2026-11-26); the redesign session of November 2026 and the walks after it; split out of app-ux.md on 2026-12-30
paths:
  - webapp/src/**/*.module.css
  - webapp/src/theme/**
  - webapp/src/styles/**
  - webapp/src/ui/**
---
# Look, beyond ADR 0002

Part of [app-ux.md](app-ux.md). Colours, type, shape and layout are decided in [ADR 0002, "The
look"](../adr/0002-app-rewrite-frontend-stack.md#the-look-marke-fein); target sizes are in
[app-ux-states-and-controls.md](app-ux-states-and-controls.md#targets-for-a-finger).

- **The look's second pass** (Chris, 2026-12-22: the designer's variants A and B taken as built). What a later change
  has to keep:
  - *Every page-level card stands on the one low shadow* (`--shadow`): lists (`ui/Rows.module.css`), panels and row
    cards, a diary's day, a report's chapter, the grows, a grow's plants - which stand on one card as every other list -
    and an alert, whose severity edge is an inset stripe beside it. A choice tile inside a card or a sheet stays flat: a
    card in a card needs no second shadow.
  - *One status pill*: every pill opens with the same dot, drawn by the pill itself (`.live::before`,
    `ui/ui.module.css`; Start's and Steuerung's `.pill` are pills of their own with the same dot, its size the tokens
    `--pill-dot` and `--pill-dot-gap`). No page renders a dot element. On a phone a pill alone on its row under a
    place's name or sentence stands at the left edge.
  - *A dotted term is a hint, not a second line of ink*: a hairline of dots at 55 % of the label's colour. It is the
    only sign that the word explains itself, so it must stay visible.
  - *The wide "+ … hinzufügen" buttons and a device's "Wartung · 15 Min" and "Neu starten" take the ghost button's
    brand-blue words* (`.wide`, `ui/ui.module.css`; `.controlStart`, `devices/Maintenance.module.css`). Not every
    outlined control does: "Abmelden" keeps its ink, and so do a card's small actions such as "Erstellen" on API-Tokens
    and "Kopieren" on a link.
  - *An empty list says what is missing in the middle of its dashed shape, with air round it*, and the page's
  - *An empty list says what is missing in the middle of its dashed shape, with air round it*, and the page's main lists
    under a mark of their subject in a soft round (`NothingHere`'s `icon`, `ui/PageState.tsx`; `.mark`,
    `ui/ui.module.css`). The mark says nothing the sentence does not; the way on under it is the ghost button. **The
    dashed shape is for "nothing here"**: a control that adds something is an outlined button, "+ Neuer Link" too.
  - *A phone's grow opens on its name*: "Alle Grows" and "+ Neuer Grow" are unframed words over it, and today's card
    carries the day's picture across its head with the day's name a size up; the days before keep the small picture.
    Only the grower's own page does (`opensOnToday`, `Days`): a shared page opens on its cover, which is that picture.
  - *A grid of rows gives up the list's shadow with its ground* (`.rows[data-grid]`, `ui/Rows.module.css`): beside the
    rail each row is a card of its own.
  - *A menu keeps the focus on its ⋯ when a choice is made* (`ui/Menu.tsx`): the chosen item leaves the page with the
    list, and a sheet it opened handed the focus to the nearest control - on a plant's page the harvest button. A
    question asked from a menu returns the focus to the ⋯ when it is cancelled.
- Every colour, size, radius and spacing step is a token in `webapp/src/theme/tokens.css`; a component never writes a
  literal colour. A screen counts as done once it is checked in dark and light, at phone and desktop width and in
  English and German, for the longest words in Spanish too.
- **Digits of one width only where figures stand under one another or change in place**: a table's column, an axis and a
  scale, a list's time column, a stepper's value, a countdown, the doses, Verlauf's cursor line - `.mono` or
  `--font-figure`. A sentence, a date, a chip, a title, a big figure and anything else that stands alone take the face's
  own digits (a cut "1" centred on a zero's width read "60, 1 %"); `.figure` sets only the figure's weight. Never
  `font-variant-numeric: tabular-nums`, which in Inter widens the hyphen, the stops and the space too (ADR 0002,
  "Face").
- A hover tint or ring is for a pointer that hovers (`@media (hover: hover)`): a tap leaves the pointer where it was,
  and a row or key that slid under it stayed filled or ringed as if focused. **A focus ring follows the shape it
  rings**: the live pill's is round like the pill, and the phone's logo, whose link reaches the screen's edge, has its
  ring drawn round the mark.
- **Paper is light whatever the theme**: the dark set is redefined for the screen only (ADR 0002, "Styling"), and what a
  printout does not need - the bars, "Alle Grows", ⋯ - is `data-print="omit"`.
- **A page's title fits a 320 px phone**: every `h1` hyphenates words of 16 letters or more, and below 360 px the title
  steps down from 26 to 24 px (`--text-title`, `src/styles/global.css`).
- **One danger style** (ADR 0002, "Shape"): the yes to a step that cannot be taken back is filled in the alarm's red
  under white words, and the control that opens its question is outlined in it - never amber, which is for what is
  wrong.
- QR codes stay dark on light in dark mode (`--qr-ink`, `--qr-paper`): some scanners cannot read an inverted code.
- Amber (`--warning`) is for what is wrong and for a state somebody chose that stops regulation (Regelung aus, a plan
  paused for a figure set by hand); a running output is the light brand blue (`--output`) and a lamp's light its own
  amber (`--lamp`), never the warning's colour. What is open - the bell's dot, the rail's count - is the alarm's red;
  work that is only due, the brand blue.
- Only a page's title is heavy and nothing is in capitals: a title 650, a name, a section's heading and the current tab
  600, figures and what is stressed - a button's, a chip's, a tag's words, a link, a section label - 500, text and an
  idle tab 400, in sentence case throughout (Chris, 2026-11-13: the brand look's type was "bold everywhere, nothing
  fine"; 2026-11-26: "Marke fein"; ADR 0002, "The look"). **A button is never a pill**: every button, field and stepper
  is at the control's 8 px; a chip that is a choice, a tag, a status pill and a badge are the pills.
- **Facts side by side break between two facts, never inside one** (`ui/Facts.tsx`): "24,3 °C · 66 % · Licht 80 %" is a
  row of facts with the dot in front of each, and the dot of whatever fact starts a line is not drawn - so no line ends
  on the separator and none begins with it. A fact may be a row of its own, which stays together while it fits a line.
  In running text a figure is bound to the unit after it (`unbroken`, `ui/fact-text.ts`).
- **A name a person gave breaks inside its box** (a 36-letter word in a place's name widened Start by 43 px at 320 px):
  the element that holds it breaks a word longer than its line, with a hyphen where the browser knows one and only in
  words of 16 letters or more (`hyphens: auto; hyphenate-limit-chars: 16` - Safari and Firefox ignore the limit and
  hyphenate any word). A choice chip wraps its name.
- **A name is shown as it was typed**: "120x120" stays "120x120" everywhere.
- A picture as bright as the page - a lit tent - keeps a hairline edge against it.
- **A primary button that cannot be pressed** takes the card's second surface, and its words step back towards that
  surface (`.primary:disabled`, `ui/ui.module.css`): the muted ink alone is nearly as bright as the ink in the dark
  theme, where such a button reads as one more quiet button. Buttons that wait for the device (`aria-disabled`) take the
  same ink.
