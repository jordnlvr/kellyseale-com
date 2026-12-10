#!/usr/bin/env node
// render-og: draws the 1200x630 social card (src/assets/og-card.png) with Playwright.
// Matte carbon + champagne, the site's own self-hosted fonts, facts from data/profile.public.json.
//
//   node scripts/render-og.mjs
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from './lib/playwright.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const data = JSON.parse(readFileSync(path.join(ROOT, 'data', 'profile.public.json'), 'utf8'));
const fonts = pathToFileURL(path.join(ROOT, 'src', 'assets', 'fonts')).href;
const n = data.projects.length;
// The KS keycap, byte for byte the shipped favicon.
const mark = readFileSync(path.join(ROOT, 'src', 'favicon.svg'), 'utf8').trim();
const from = data.eras[0].from, to = data.eras[data.eras.length - 1].to;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const noise = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 .5 0 0 0 0 .5 0 0 0 0 .5 0 0 0 1 0'/%3E%3C/filter%3E%3Crect width='160' height='160' filter='url(%23n)'/%3E%3C/svg%3E\")";

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: N; font-weight: 600; src: url("${fonts}/newsreader-latin-600-normal.woff2"); }
@font-face { font-family: N; font-weight: 500; font-style: italic; src: url("${fonts}/newsreader-latin-500-italic.woff2"); }
@font-face { font-family: S; font-weight: 500; src: url("${fonts}/public-sans-latin-500-normal.woff2"); }
@font-face { font-family: S; font-weight: 600; src: url("${fonts}/public-sans-latin-600-normal.woff2"); }
@font-face { font-family: S; font-weight: 700; src: url("${fonts}/public-sans-latin-700-normal.woff2"); }
@font-face { font-family: M; font-weight: 500; src: url("${fonts}/jetbrains-mono-latin-500-normal.woff2"); }
* { box-sizing: border-box; margin: 0; }
html, body { width: 1200px; height: 630px; overflow: hidden; }
body { position: relative; background: #111111; color: #F3F1EC; font-family: S, sans-serif; -webkit-font-smoothing: antialiased; }
.grain { position: absolute; inset: 0; background: ${noise}; opacity: .06; mix-blend-mode: soft-light; }
.word { position: absolute; left: 0; right: 0; bottom: -78px; text-align: center; font: 700 252px/1 S; letter-spacing: -0.055em; color: #F3D66B; opacity: .95; }
.brand { position: absolute; left: 72px; top: 62px; display: flex; align-items: center; gap: 14px; font: 600 28px/1 S; letter-spacing: -0.01em; }
.brand svg { width: 40px; height: 40px; }
h1 { position: absolute; left: 72px; top: 184px; width: 700px; font: 600 44px/1.15 N; letter-spacing: -0.02em; }
.facts { position: absolute; left: 72px; top: 350px; display: flex; gap: 0; font: 500 21px/1.3 S; color: #C2BEB5; }
.facts span + span::before { content: ""; display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: #F3D66B; margin: 0 16px 4px; }
.dev { position: absolute; right: 64px; top: 56px; width: 340px; height: 290px; border-radius: 22px; padding: 14px;
  background: ${noise}, linear-gradient(180deg, #1F1F1D, #151513); background-blend-mode: soft-light, normal;
  box-shadow: inset 0 1px 0 rgba(255,255,255,.09), inset 0 -3px 0 rgba(0,0,0,.55), 0 30px 50px -24px rgba(0,0,0,.8); }
.scr { height: 168px; border-radius: 10px; background: #070707; padding: 7px; box-shadow: inset 0 2px 6px rgba(0,0,0,.8); }
.scr-in { height: 100%; border-radius: 5px; background: #0E0E0D; display: grid; grid-template-columns: 92px 1fr; overflow: hidden; }
.nav { background: #131312; border-right: 1px solid rgba(243,241,236,.09); padding: 12px 10px; display: flex; flex-direction: column; gap: 7px; }
.nav i { display: block; height: 7px; border-radius: 3px; background: rgba(243,241,236,.16); }
.nav i.on { background: #F3D66B; width: 80%; }
.pan { padding: 14px 16px; display: flex; flex-direction: column; gap: 9px; }
.pan b { font: 600 15px/1.2 S; color: #F3F1EC; }
.pan i { display: block; height: 6px; border-radius: 3px; background: rgba(243,241,236,.14); }
.pan .cmd { margin-top: auto; height: 26px; border-radius: 4px; background: #0C0C0B; border: 1px solid rgba(243,241,236,.18); font: 500 11px/24px M; color: #F3F1EC; padding: 0 8px; }
.deck { display: flex; align-items: center; gap: 18px; padding: 18px 6px 0; }
.lcd { width: 112px; height: 42px; border-radius: 7px; background: #0B0B0A; box-shadow: inset 0 2px 5px rgba(0,0,0,.8), inset 0 0 18px rgba(243,214,107,.12); display: flex; align-items: center; justify-content: center; font: 500 17px/1 M; color: #F4F2EC; }
.fad { flex: 1; height: 6px; border-radius: 3px; background: #0C0C0B; position: relative; box-shadow: inset 0 1px 2px rgba(0,0,0,.6); }
.fad::after { content: ""; position: absolute; right: 8%; top: -11px; width: 13px; height: 28px; border-radius: 3px; background: linear-gradient(90deg, #161614, #3A3A37 45%, #161614); box-shadow: 0 2px 4px rgba(0,0,0,.5); }
.dial { width: 64px; height: 64px; border-radius: 50%; background: radial-gradient(circle, transparent 28px, #F3D66B 28.5px 30px, transparent 30.5px); position: relative; }
.dial::before { content: ""; position: absolute; inset: 8px; border-radius: 50%; background: radial-gradient(circle at 40% 30%, #3A3A37, #161614 70%); box-shadow: 0 6px 10px -3px rgba(0,0,0,.65); }
.dial::after { content: ""; position: absolute; left: 50%; top: 12px; width: 3px; height: 12px; margin-left: -1.5px; border-radius: 2px; background: #F3D66B; }
</style></head><body>
<div class="grain"></div>
<div class="word">kellyseale</div>
<div class="brand">${mark}kellyseale.com</div>
<h1>${esc((/^[^.]*\./.exec(data.site.thesis) || [data.site.thesis])[0].trim())}</h1>
<div class="facts"><span>${esc(data.employerProduct.name)}</span><span>${n} open-source tools</span><span>${esc(data.lab.memory)} personal AI rig</span></div>
<div class="dev"><div class="scr"><div class="scr-in"><div class="nav"><i class="on"></i><i></i><i></i><i></i><i></i><i></i><i></i></div>
<div class="pan"><b>ui-gate</b><i style="width:92%"></i><i style="width:70%"></i><div class="cmd">npx ui-gate</div></div></div></div>
<div class="deck"><div class="lcd">${from}–${String(to).slice(2)}</div><div class="fad"></div><div class="dial"></div></div></div>
</body></html>`;

const dir = mkdtempSync(path.join(tmpdir(), 'ks-og-'));
const file = path.join(dir, 'og.html');
writeFileSync(file, html);
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(file).href);
  const faces = ['600 20px N', 'italic 500 20px N', '500 20px S', '700 20px S', '500 20px M'];
  const loaded = await page.evaluate(async (faces) => {
    await Promise.all(faces.map((f) => document.fonts.load(f)));
    await document.fonts.ready;
    return faces.map((f) => `${f}=${document.fonts.check(f)}`);
  }, faces);
  if (loaded.some((row) => row.endsWith('=false'))) throw new Error(`OG card fonts did not load: ${loaded.join(' | ')}`);
  const fit = await page.evaluate(() => {
    const h1 = document.querySelector('h1');
    const facts = document.querySelector('.facts');
    const hb = h1.getBoundingClientRect();
    const fb = facts.getBoundingClientRect();
    return { text: h1.textContent, bottom: hb.bottom, factsTop: fb.top, right: hb.right };
  });
  if (/Engineering the next era of software/.test(fit.text)) throw new Error('OG headline still uses the retired line');
  if (fit.bottom > fit.factsTop - 8 || fit.right > 1180) {
    throw new Error(`OG headline does not fit: bottom ${Math.round(fit.bottom)}, facts ${Math.round(fit.factsTop)}, right ${Math.round(fit.right)}`);
  }
  console.log(`render-og: headline fits (bottom ${Math.round(fit.bottom)}, facts ${Math.round(fit.factsTop)})`);
  const out = path.join(ROOT, 'src', 'assets', 'og-card.png');
  await page.screenshot({ path: out, type: 'png' });
  console.log(`render-og: wrote src/assets/og-card.png (1200x630)`);
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
