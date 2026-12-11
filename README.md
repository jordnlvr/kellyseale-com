# kellyseale.com

The personal site of Kelly Seale, AI Systems Architect & Software Engineer. It is one static page shaped like a piece of hardware: a console whose screen, LCD, fader, buttons and rotary dial all work. Under the hero, a strip runs the same checks as [ui-gate](https://github.com/jordnlvr/ui-gate) on the page itself, live in your browser.

- **Static and self-hosted.** Plain HTML, CSS and JavaScript. No framework, no runtime dependencies, no CDN, no analytics. The page makes zero third-party requests.
- **Free to run.** GitHub Pages serves it at a custom domain.
- **Built from data.** Every fact on the page comes from one generated file, `data/profile.public.json`.
- **Gated.** The build refuses to produce a page that leaks a private term, and CI refuses to deploy a page that fails ui-gate.

## How it works

```
private resume JSON  ─┐
portfolio manifest   ─┼─► scripts/sync-facts.mjs ──► data/profile.public.json ──► scripts/build.mjs ──► dist/
approved site copy   ─┘    strict allowlist,           committed, public,          pre-render + policy     GitHub Pages
 (workstation only)        fails closed                 the only input to CI        gate + PDF + budget
```

1. **`scripts/sync-facts.mjs`** reads the private resume and the portfolio manifest on the author's workstation and writes `data/profile.public.json`. Only fields named in the script can pass. It checks that every approved claim still matches the resume, confirms each install command and release against npm, PyPI or GitHub, verifies the approved PDF, and stops without writing if anything fails or if the output contains a blocked term. On success it also writes **`data/prepublish-receipt.json`**: the SHA-256 of the public snapshot and of the approved PDF, plus a record that the private local policy and the private resume rules both ran with zero hits. It holds hashes and flags only, never a private term or a workstation path. `--check` compares the committed snapshot and receipt with a fresh projection. `--offline` skips the registry calls. `--benchmark <path>` checks the published tok/s figures against the measured run.
2. **The portfolio manifest** owns the roster: which public projects are flagships (console, tools grid, release log), which are live commercial products with private source (`commercial_spotlight`: console and a Selected recent work card, linked only to their public live site), which are rig evidence (linked only from the Personal AI rig trace), their install commands, licenses and release refs. **`data/site-copy.json`** holds only the approved wording, keyed by project ID.
3. **`scripts/build.mjs`** first refuses to run unless the committed prepublish receipt matches the exact bytes of `data/profile.public.json` and the approved PDF, so CI (which never sees the private rules) cannot deploy a snapshot the workstation did not clear. It then validates every snapshot asset path (relative POSIX only, contained in `src/` and `dist/`, regular file, no links, the PDF on an explicit `assets/resume/` allowlist) before it creates or copies anything. It pre-renders `src/index.html` with the data, so the page reads fully without JavaScript. Then it copies the theme, fonts and assets into `dist/` and runs the **Policy & Confidentiality Gate** over every text file it wrote. The gate checks for:
   - blocked terms and phrases;
   - phone numbers and street addresses;
   - em dashes, emoji, local paths, and any PDF link or file other than the one approved path;
   - weights under 400, uppercase kickers, and any third-party URL;
   - more than three uses of the Concord2 download figure in `index.html`, more than one in `proof.json`, or any use in another file (the figure is read from the metric sentence in the snapshot, so a new figure needs no script edit).

   Any hit exits non-zero. The build also enforces a zero-exclusion first-load budget of 550 KB raw, including the eagerly loaded About portrait, proof screenshots, rig photo and the Concord2 demo poster (the default console stage), and `scripts/verify-prod.mjs` re-measures it in Chromium.
   On-click media (the other console screenshots under `assets/console-*.jpg`, plus the voiced tours `assets/leaguemanage-tour.mp4` and `assets/concord2-tour.mp4` and their `.vtt` captions on an exact allowlist) passes the same containment checks, a size cap and a content sniff in `resolveMedia`, and must cost 0 bytes until clicked: the `<video>` element is created only when someone presses Watch, switching console screens pauses it and restores the poster, and one video plays at a time. Shipped CSS and JS are the exact source bytes.

   **The one approved PDF** (`resumePdf` in the site copy) is checked by exact SHA-256, byte limit, page count, ordered text anchors, link targets and empty metadata, with two independent parsers (pypdf and PyMuPDF via `scripts/lib/inspect-pdf.py`). Active content, attachments, XMP and layers are refused. Every page annotation must be a link whose own action is a plain URI. `/A` is read as layout attributes only on elements reached through the real structure tree, and only for known attribute owners with no action keys. Set `KS_PDF_PYTHON` to a Python with both parsers, or the scripts use `uv run --offline`. `node scripts/test-policy.mjs` proves the gate fails on tampering and leaks.
4. **`src/render.js`** is shared. Node runs it to pre-render, and the browser runs the same functions when the deck changes, so the two never drift.
5. **`scripts/render-og.mjs`** draws `src/assets/og-card.png` (1200×630) with Playwright, using the site's own fonts.

### Adding a project

Add the project to the portfolio manifest with `placement: "flagship"` and its showcase receipt, add its approved copy (summary, flow, checks) to `data/site-copy.json` keyed by the same ID, and run `node scripts/sync-facts.mjs`. The project appears in the console's screen nav, the tools grid and the release log. The system count updates with it.

### Adding a commercial product

A live product whose source stays private gets `placement: "commercial_spotlight"` in the manifest: public, active, a unique rank, an `https://` `liveUrl`, a `client`, a `releaseRef`, and no `repo`, license or install command. Its approved copy goes under `commercialProducts` in `data/site-copy.json` (deck screen, spotlight card, three highlights, a builder's note, an `assets/proof-*` image, and optionally a `clubHub` link on the same origin and a `video` tour with matching captions). It appears right under the employer product in the console and in Selected recent work, counts as a system, and is listed in `proof.json` under `commercialProducts`.

### Updating the one-page brief PDF

Scrub the new export into place, pin the printed SHA-256 in `resumePdf.sha256` in `data/site-copy.json`, then run `sync-facts.mjs` and `build.mjs`:

```bash
uv run --no-project --with pypdf==7.3.1 python scripts/lib/scrub-pdf.py <new-brief.pdf> src/assets/resume/Kelly-Seale-Startup-Brief-1Page.pdf
```

The scrub drops the Info dictionary, XMP, attachments and document actions, writes no file ID, and gives the same bytes for the same input. The author's workstation wraps the whole chain (resume export, scrub, pin, sync, tests, build, both browser gates) in one command.

### Case studies: `/work/merge-gates/`, `/work/concord2/`, `/work/leaguemanage/`

`src/work/merge-gates.json` is a strictly structured spec (sections of `p`, `list`, `code`, `architecture`, `evidence` and `callout` blocks, with inline `strong`, `em`, `code` and `link` runs). `scripts/lib/case-study.mjs` validates it fail-closed (unknown keys, empty strings, unsafe URLs, images outside the validated proof screenshots) and renders both `/work/merge-gates/` (through `src/work/case-study.html` and `src/work/work.css`) and the plain Markdown view `/work/merge-gates.md` from the same object, so the two cannot drift. `src/work/concord2.json` and `src/work/leaguemanage.json` use the same renderer and add a click-to-play `video` block (the poster loads with the page; the MP4 and captions load only on Play); the home Concord2 card and the `#league-manage` spotlight each link to their case study. There is no Markdown parser. `node --test scripts/test-case-study.mjs` (also in CI) covers the validator, escaping, Markdown output, content parity and the build integration.

### Adding writing

`writing` is empty, so the section and its nav link don't render. Add entries to `data/site-copy.json` (`title`, `url`, `date` as `YYYY-MM-DD`, optional `summary`) and both appear.

## Themes: `src/themes.css`

The palette engine is standalone and has no layout, so you can drop it into any project:

```html
<html data-palette="champagne" data-theme="dark">
<link rel="stylesheet" href="themes.css">
```

| Palette | Ground | Accent | Feel |
|---|---|---|---|
| `champagne` (default) | matte carbon `#111111` / bone `#F4F1EA` | `#F3D66B` | studio hardware |
| `ember` | warm obsidian `#0B0908` / `#F8F4EE` | `#FF7A45` | illuminated control desk |
| `safety` | carbon grey `#141517` / `#ECEDEF` | `#FF5F00` | industrial precision |
| `lime` | graphite `#0E0F11` / frost `#E5E8EB` | `#D4F54A` | machined console |
| `mint` | pine-black `#050B0D` / `#F0F4F2` | `#1FDC8A` | calm orchestrator |

Each palette follows a 60/30/10 split:

- **60:** the ground (`--bg`).
- **30:** surfaces (`--surface`, `--chassis-*`, `--screen`, `--well`).
- **10:** one accent (`--accent`, `--accent-text`, `--on-accent`).

Every text token measures at least 4.5:1 against every ground and surface in all 10 combinations. None of the palettes uses navy. The header of `themes.css` lists every token.

On kellyseale.com, `?palette=ember&theme=light` overrides the saved choice. Visitor choices persist in `localStorage` (`ks-palette`, `ks-theme`). A small inline script applies them before first paint, so the page never flashes the wrong theme.

## Reusing this as a template

1. Replace `data/profile.public.json` with your own, by hand or with your own sync script. Keep the same shape.
2. Edit the words in `src/index.html` and the KS keycap mark (`src/favicon.svg`, the header SVG, `keycap()` in `src/app.js`; the OG card reads `favicon.svg`).
3. Change the site URL in `data/site-copy.json`, configure the custom domain in **Settings -> Pages**, and update the optional `CNAME` in `scripts/build.mjs`.
4. Run `node scripts/render-og.mjs` and `node scripts/build.mjs`.

## Commands

```bash
node scripts/sync-facts.mjs --manifest <path> --resume <path> --snapshot-year 2026   # workstation only
node scripts/test-policy.mjs                  # policy and PDF negative fixtures
node scripts/render-og.mjs                    # redraw the social card (needs Playwright)
node scripts/build.mjs                        # build dist/, policy gate, approved PDF check
node --test scripts/test-case-study.mjs       # case-study validator, escaping, Markdown parity, build integration
npm run gate                                  # ui-gate: / and the 3 case studies x 5 palettes x 4 views (80), fail on warn
node scripts/verify-prod.mjs                  # 7 widths x 2 modes x 5 palettes on / and the 3 case studies, every console screen, interactions
```

The Playwright scripts use a local `playwright` install (`npm i --no-save playwright && npx playwright install chromium`) or `PLAYWRIGHT_CORE_PATH`. `PLAYWRIGHT_CHROMIUM_EXECUTABLE` points them at a specific Chromium build.

## Deploy

`.github/workflows/deploy.yml` runs on every push to `main`. It:

1. installs the two PDF parsers and runs `scripts/test-policy.mjs` and `node --test scripts/test-case-study.mjs`;
2. builds `dist/` and runs the policy gate and the approved PDF check;
3. runs ui-gate on all 5 palettes for `/`, `/work/merge-gates/`, `/work/concord2/` and `/work/leaguemanage/` (`ui-gate.json`, 80 views), desktop and mobile, light and dark, and fails on any warning;
4. publishes with `actions/upload-pages-artifact` and `actions/deploy-pages`.

Pull requests run the same build and gate, but they don't deploy.

**GitHub Pages setup:** In **Settings -> Pages**, set **Source** to **GitHub Actions**, enter your custom domain (`kellyseale.com`), and enable **Enforce HTTPS** after DNS verifies (GitHub Actions deployments ignore the repo `CNAME` file).

## Licenses

- **Code and `themes.css`:** MIT.
- **Fonts** (Newsreader, Public Sans and JetBrains Mono, static Latin WOFF2 from Fontsource): SIL Open Font License 1.1. The license files sit beside the fonts in `src/assets/fonts/`.

The open-source tools linked from the site are personal MIT projects.
