// measure-b1-fold: serves dist/ on loopback, opens Chromium at 1440x900 and 390x844, and exits 1 unless the B1 faceplate
// proof sits inside the first viewport with no horizontal overflow:
//   the thesis paragraph (h1), the text "Concord2" (console title), the text "6,500" (console adoption line),
//   a Production badge (console), and the three stat meters "30+ years", "6,500+", "Production".
// Then it clicks Full (Accenture sentence visible, short line hidden) and Short (the reverse), and checks every stat
// link box is at least 48px tall. Screenshots go to dist-verify/b1-fold-<w>x<h>.png.
//
//   node scripts/measure-b1-fold.mjs
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './lib/playwright.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(ROOT, 'dist-verify');
if (!existsSync(path.join(DIST, 'index.html'))) { console.error('measure-b1-fold: dist/ is missing. Run node scripts/build.mjs first.'); process.exit(1); }
mkdirSync(OUT, { recursive: true });

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(DIST, path.normalize(p).replace(/^([/\\])+/, ''));
  if (!f.startsWith(DIST) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

const STATS = ['30+ years', '6,500+', 'Production'];
const ACCENTURE = 'From 1999 to 2004 at Accenture';
const SHORT = 'Never left the code.';
const issues = [];
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
try {
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    await page.goto(BASE, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    const m = await page.evaluate(({ STATS }) => {
      const vw = innerWidth, vh = innerHeight;
      const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), h: Math.round(r.height) }; };
      const panel = document.getElementById('panel');
      const title = panel && panel.querySelector('h2');
      const adopt = panel && [...panel.querySelectorAll('p')].find((p) => p.textContent.includes('6,500'));
      const badge = panel && [...panel.querySelectorAll('.badge')].find((b) => b.textContent.trim() === 'Production');
      const meters = [...document.querySelectorAll('.meters .meter')];
      const stat = (v) => meters.find((a) => a.querySelector('b')?.textContent.trim() === v);
      const items = {
        paragraph: box(document.querySelector('h1.thesis')),
        concord2: title && /Concord2/.test(title.textContent) ? box(title) : null,
        figure6500: box(adopt),
        productionBadge: box(badge),
        ...Object.fromEntries(STATS.map((v) => [`stat ${v}`, box(stat(v))])),
      };
      return { vw, vh, scrollWidth: document.documentElement.scrollWidth, items, meterHeights: meters.map((a) => Math.round(a.getBoundingClientRect().height)) };
    }, { STATS });
    for (const [k, b] of Object.entries(m.items)) {
      if (!b) { issues.push(`${w}x${h}: ${k} not found`); continue; }
      if (b.top < 0 || b.bottom > m.vh || b.left < 0 || b.right > m.vw) issues.push(`${w}x${h}: ${k} outside the ${m.vw}x${m.vh} viewport ${JSON.stringify(b)}`);
    }
    if (m.scrollWidth > m.vw) issues.push(`${w}x${h}: horizontal overflow, scrollWidth ${m.scrollWidth} > ${m.vw}`);
    if (m.meterHeights.length !== 3 || m.meterHeights.some((x) => x < 48)) issues.push(`${w}x${h}: stat link boxes must be three and at least 48px tall: ${m.meterHeights}`);
    await page.screenshot({ path: path.join(OUT, `b1-fold-${w}x${h}.png`) });

    const bioState = () => page.evaluate(({ ACCENTURE, SHORT }) => {
      const vis = (el) => !!el && !el.closest('[hidden]') && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0;
      const find = (s) => [...document.querySelectorAll('.bio-text p')].find((p) => p.textContent.includes(s));
      return { full: vis(find(ACCENTURE)), short: vis(find(SHORT)) };
    }, { ACCENTURE, SHORT });
    const start = await bioState();
    await page.click('.switch button[data-bio="full"]'); const full = await bioState();
    await page.click('.switch button[data-bio="short"]'); const short = await bioState();
    if (start.full || !start.short) issues.push(`${w}x${h}: default bio is not Short ${JSON.stringify(start)}`);
    if (!full.full || full.short) issues.push(`${w}x${h}: Full did not show the Accenture sentence and hide the short line ${JSON.stringify(full)}`);
    if (short.full || !short.short) issues.push(`${w}x${h}: Short did not restore the short line ${JSON.stringify(short)}`);
    console.log(`measure-b1-fold: ${w}x${h} · scrollWidth ${m.scrollWidth} · ${Object.entries(m.items).map(([k, b]) => `${k} ${b ? `${b.top}-${b.bottom}` : 'missing'}`).join(' · ')} · meters ${m.meterHeights.join('/')}px`);
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}
if (issues.length) { console.error(`measure-b1-fold: FAIL (${issues.length})\n- ${issues.join('\n- ')}`); process.exit(1); }
console.log('measure-b1-fold: PASS · 1440x900 and 390x844 · thesis, Concord2, 6,500, Production badge and three stats inside the first viewport · no horizontal overflow · Short/Full switch · stat boxes >= 48px');
