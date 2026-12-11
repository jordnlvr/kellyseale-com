# Lathe: rules for coding agents

You are building UI with **Lathe**, a tactile design system. Follow these rules exactly. The machine-readable version is `agents/contract.json`; it lists every class and token that exists. If a class is not in the contract, it does not exist. Do not invent one.

## Setup

```html
<!doctype html>
<html lang="en" data-world="graphite" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="stylesheet" href="/dist/lathe.css">
  <script defer src="/dist/lathe.js"></script>
</head>
<body class="lt">…</body>
</html>
```

Keep `fonts/` beside `dist/`. Appearance lives on `<html>`:

- `data-world`: graphite, ember, harbor, moss, dune, plum, oxide, arctic. Pick one for the product's job (see `worlds[].use` in the contract).
- `data-accent`: optional. Leave it off to get the world's default accent.
- `data-theme`: `dark`, `light` or `system`.

At runtime: `Lathe.set({ world: "harbor", accent: null, theme: "light" })`. It returns `false` and changes nothing if a value is unknown. `<div data-lathe-switcher></div>` renders World, Accent and Mode selects.

## Hard rules

1. **No raw colors.** Never write a hex, `rgb()`, `hsl()` or named color in product CSS or inline styles. Use the tokens (`var(--surface)`, `var(--ink-muted)`, …). Every token is solved to a WCAG contrast target in every world, accent and mode; a raw color breaks that guarantee.
2. **Color budget.** About 60% ground (`--bg`), 30% machined surfaces (`.lt-card`, `--surface`, `--raised`), 10% accent. Accent is for the one primary action, the selected nav item, the focal number and links.
3. **One focal moment per screen.** One `.lt-btn--primary` per form or dialog. One `.lt-kpi--focal` per KPI row. One hero per page.
4. **Accent pairs.** Text on an accent fill uses `--on-accent`. Accent-colored text, links and focus rings use `--accent-ink`, never `--accent`.
5. **Status is never color alone.** `.lt-badge--ok`, `--warn`, `--danger`, `--info` always carry a word ("Delayed", not just a red dot).
6. **Text hierarchy.** `--ink` for primary text and numbers, `--ink-muted` for secondary text, `--ink-subtle` only for meta, axis labels and placeholders.
7. **One light source.** Depth comes from `--light-angle` through the card, button and well recipes. Do not add your own drop shadows or glows.
8. **Numbers.** KPI values and table numbers use tabular figures: `.lt-num`, `.lt-mono`, or `class="is-num"` on table cells (right-aligned).
9. **Words.** Sentence case for labels and headings. Buttons name the outcome: "Save changes", "Create shipment", not "Submit" or "OK".
10. **Both modes.** Every screen ships in dark and light. Check both, plus a 390px phone width, before you say it is done.

## Building blocks

| Need | Use |
|---|---|
| App frame | `.lt-shell` with `.lt-sidenav`, `.lt-topbar`, `.lt-main` |
| Site page | `.lt-container`, `.lt-section`, `.lt-hero`, `.lt-display` + `.lt-accent-word` (one word) |
| Panel | `.lt-card` (`--raised`, `--flush`, `--interactive`), `.lt-card__head`, `.lt-card__title` |
| Inset area | `.lt-well`, `.lt-code` |
| Actions | `.lt-btn` (`--primary`, `--ghost`, `--danger`, `--sm`, `--lg`, `--icon`) |
| Forms | `.lt-field` > `.lt-label` + `.lt-input` / `.lt-select` / `.lt-textarea` + `.lt-hint`; `.lt-switch`, `.lt-check`, `.lt-segmented` |
| Navigation | `.lt-navlink[aria-current="page"]`, `.lt-tabs` with `role="tab"` |
| Data | `.lt-kpi` (`__label`, `__value`, `__unit`, `__delta[data-tone]`), `.lt-table` in `.lt-table-wrap` (add `.lt-table--stack` and `data-label` on each cell to stack rows as cards on phones), `.lt-meter`, `.lt-chart` (SVG: `.grid`, `.axis`, `.series`, `.area`, `.dot`) |
| Status | `.lt-badge--ok/warn/danger/info/accent` |
| Overlays | native `<dialog class="lt-dialog">` with `__body` and `__foot`; `Lathe.toast("Saved", { tone: "ok" })` |
| Empty | `.lt-empty` with a title, the reason, and a working next action |
| Layout | `.lt-stack`, `.lt-cluster`, `.lt-split`, `.lt-grid` (set `--min` for the column width) |

Spacing tokens: `--space-1` (4px) to `--space-9` (96px). Radii: `--radius-sm`, `--radius`, `--radius-lg`, `--radius-pill`.

## Definition of done

- No raw colors (search your diff for `#`, `rgb(`, `hsl(`).
- Every class you used appears in `agents/contract.json`.
- Dark and light both checked; 390px phone width has no sideways scroll; every control is at least 40px tall (44px on touch, which the kit handles).
- Focus is visible on every interactive element (the kit provides it; do not remove outlines without a replacement).
