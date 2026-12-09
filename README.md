# kellyseale.com

The personal site of Kelly Seale, AI Systems Architect & Software Engineer. It is one static page shaped like a piece of hardware: a console whose screen, LCD, fader, buttons and rotary dial all work. Under the hero, a strip runs the same checks as [ui-gate](https://github.com/jordnlvr/ui-gate) on the page itself, live in your browser.

- **Static and self-hosted.** Plain HTML, CSS and JavaScript. No framework, no runtime dependencies, no CDN, no analytics. The page makes zero third-party requests.
- **Free to run.** GitHub Pages serves it at a custom domain.
- **Built from data.** Every fact on the page comes from one generated file, `data/profile.public.json`.
- **Gated.** The build refuses to produce a page that leaks a private term, and CI refuses to deploy a page that fails ui-gate.

## How it works

```
private resume JSON ──► scripts/sync-facts.mjs ──► data/profile.public.json ──► scripts/build.mjs ──► dist/
 (stays on the          strict allowlist,           committed, public,          pre-render + policy     GitHub Pages
  workstation)          fails closed                 the only input to CI        gate + budget
```

1. **`scripts/sync-facts.mjs`** reads the private resume on the author's workstation and writes `data/profile.public.json`. Only fields named in the script can pass. It checks that every approved claim still matches the resume, confirms each install command against npm, PyPI or GitHub, and stops without writing if anything fails or if the output contains a blocked term. `--check` compares the committed file with a fresh projection. `--offline` skips the registry calls.
2. **`data/site-copy.json`** holds the approved wording. Facts (names, titles, dates, links, the lab spec) come from the resume. A project appears only when it is in both.
3. **`scripts/build.mjs`** pre-renders `src/index.html` with the data, so the page reads fully without JavaScript. Then it copies the theme, fonts and assets into `dist/` and runs the **Policy & Confidentiality Gate** over every text file it wrote. The gate checks for:
   - blocked terms and phrases;
   - phone numbers and street addresses;
   - em dashes, emoji, PDF links and local paths;
   - weights under 400, uppercase kickers, and any third-party URL;
   - more than one use of the Concord2 download figure.

   Any hit exits non-zero. The build also enforces a first-load budget of 320 KB.
4. **`src/render.js`** is shared. Node runs it to pre-render, and the browser runs the same functions when the deck changes, so the two never drift.
5. **`scripts/render-og.mjs`** draws `src/assets/og-card.png` (1200×630) with Playwright, using the site's own fonts.

### Adding a project

Add the project to the resume, then add its approved copy (summary, install command, flow, checks) to `data/site-copy.json` and run `node scripts/sync-facts.mjs`. The project appears in the console's screen nav, the hero list and the tools grid. The shipped-systems count updates with it.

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
2. Edit the words in `src/index.html` and the brand mark in `src/favicon.svg`.
3. Change the site URL in `data/site-copy.json`, configure the custom domain in **Settings -> Pages**, and update the optional `CNAME` in `scripts/build.mjs`.
4. Run `node scripts/render-og.mjs` and `node scripts/build.mjs`.

## Commands

```bash
node scripts/sync-facts.mjs --resume <path>   # workstation only: refresh data/profile.public.json
node scripts/render-og.mjs                    # redraw the social card (needs Playwright)
node scripts/build.mjs                        # build dist/ and run the policy gate
npx ui-gate --serve dist --fail-on-warn
node scripts/verify-prod.mjs                  # 7 widths x 2 modes x 5 palettes, interactions, screenshots
```

The Playwright scripts use a local `playwright` install (`npm i --no-save playwright && npx playwright install chromium`) or `PLAYWRIGHT_CORE_PATH`.

## Deploy

`.github/workflows/deploy.yml` runs on every push to `main`. It:

1. builds `dist/` and runs the policy gate;
2. runs ui-gate on desktop and mobile in light and dark mode, and fails on any warning;
3. publishes with `actions/upload-pages-artifact` and `actions/deploy-pages`.

Pull requests run the same build and gate, but they don't deploy.

**GitHub Pages setup:** In **Settings -> Pages**, set **Source** to **GitHub Actions**, enter your custom domain (`kellyseale.com`), and enable **Enforce HTTPS** after DNS verifies (GitHub Actions deployments ignore the repo `CNAME` file).

## Licenses

- **Code and `themes.css`:** MIT.
- **Fonts** (Newsreader, Public Sans and JetBrains Mono, static Latin WOFF2 from Fontsource): SIL Open Font License 1.1. The license files sit beside the fonts in `src/assets/fonts/`.

The open-source tools linked from the site are personal MIT projects.
