#!/usr/bin/env node
// verify-prod: serves dist/ on loopback and checks the real page in Chromium.
//   7 widths x 2 modes x 5 palettes: console errors, horizontal overflow, text contrast, clipped text,
//   tap targets, self-hosted fonts loaded, third-party requests, and the live self-check strip's own verdict.
//   Plus era view, deck interactions, persistence, transfer size and the review screenshots in dist-verify/.
//   v3.6: the Concord2 demo in the hero console and the Shipped Work card (0 bytes before click, 206 MP4, 72 captions,
//   Back to summary, Close demo, and one video at a time across all four placements).
//   v3.7: the Concord2 console is visual-first like LeagueManage: an eager 16:9 poster with the play overlay swaps in place
//   for the player; leaving the screen restores the poster. The poster is the one console-*.jpg counted in the cold load.
//
//   node scripts/verify-prod.mjs
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from './lib/playwright.mjs';
import { parseSpec, pctText, renderMarkdown, validateSpec } from './lib/case-study.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(ROOT, 'dist-verify');
mkdirSync(OUT, { recursive: true });
if (!existsSync(path.join(DIST, 'index.html'))) { console.error('verify-prod: dist/ is missing. Run node scripts/build.mjs first.'); process.exit(1); }

// ---------- loopback static server ----------
const MIME = { '.md': 'text/markdown; charset=utf-8', '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.pdf': 'application/pdf', '.woff2': 'font/woff2', '.json': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain', '.mp4': 'video/mp4', '.vtt': 'text/vtt; charset=utf-8' };
const served = []; // [path, status] for the on-click media checks
const server = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(DIST, path.normalize(p).replace(/^([/\\])+/, ''));
  if (!f.startsWith(DIST) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  const body = readFileSync(f), type = MIME[path.extname(f)] || 'application/octet-stream';
  // Byte ranges, like GitHub Pages, so the video element streams the tour the way it will in production.
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  if (m) {
    const start = +m[1], end = Math.min(m[2] ? +m[2] : body.length - 1, body.length - 1);
    served.push([p, 206]);
    res.writeHead(206, { 'content-type': type, 'cache-control': 'no-store', 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${body.length}`, 'content-length': end - start + 1 });
    res.end(body.subarray(start, end + 1));
    return;
  }
  served.push([p, 200]);
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'accept-ranges': 'bytes' });
  res.end(body);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
const PALS = ['champagne', 'ember', 'safety', 'lime', 'mint'];
const WIDTHS = [[1440, 900], [1366, 768], [1280, 800], [1024, 768], [768, 1024], [390, 844], [320, 640]];
const issues = [];
const thirdParty = new Set();
// Same definition as build.mjs: 100% of the bytes a fresh Chrome context fetches at 1440x900 before any interaction.
// Zero exclusions (the rig photo and the default Concord2 poster count). Both tour MP4s/VTTs and the other console-*.jpg
// screenshots must be 0 bytes until clicked.
const COLD_LOAD_BUDGET_KB = 550;
const GUIDE = 'https://league-manage-production.up.railway.app/guide';
const HUB = 'https://league-manage-production.up.railway.app/';

async function open(width, height, q = '', opts = {}) {
  const ctx = opts.ctx || await browser.newContext({ viewport: { width, height }, deviceScaleFactor: opts.dsf || 1, isMobile: width <= 430, hasTouch: width <= 430, reducedMotion: opts.motion ? 'no-preference' : 'reduce' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('request', (r) => { const u = r.url(); if (!u.startsWith(BASE) && !u.startsWith('data:')) thirdParty.add(u); });
  await page.goto(BASE + q, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => document.querySelectorAll('.reveal').forEach((e) => e.classList.add('in')));
  await page.waitForTimeout(opts.motion ? 1200 : 350);
  return { ctx, page, errors };
}

// In-page audit: every visible text node against its composited background, tap targets, clipping, overflow, fonts.
const AUDIT = (minTap) => {
  const parse = (c) => { const m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return null; const p = m[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; };
  const blend = (f, b) => { const a = f[3]; return [f[0] * a + b[0] * (1 - a), f[1] * a + b[1] * (1 - a), f[2] * a + b[2] * (1 - a), 1]; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const bgOf = (el) => { const layers = []; for (let n = el; n && n.nodeType === 1; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; } } let base = parse(getComputedStyle(document.body).backgroundColor) || [0, 0, 0, 1]; for (let i = layers.length - 1; i >= 0; i--) base = blend(layers[i], base); return base; };
  const vis = (el) => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.05; };
  let min = 99, fails = [], n = 0, tiny = [];
  document.querySelectorAll('body *').forEach((el) => {
    if (el.closest('.sr-only, [aria-hidden="true"], svg, script, style, .skip')) return;
    let own = false; for (const c of el.childNodes) if (c.nodeType === 3 && c.textContent.trim()) { own = true; break; }
    if (!own || !vis(el)) return;
    const s = getComputedStyle(el); const fg = parse(s.color); if (!fg) return;
    const bg = bgOf(el); const r = ratio(blend(fg, bg), bg); const size = parseFloat(s.fontSize), wt = +s.fontWeight;
    if (size < 12.5) tiny.push(el.textContent.trim().slice(0, 30) + ' ' + size + 'px');
    if (wt < 400) tiny.push('thin weight ' + wt + ': ' + el.textContent.trim().slice(0, 30));
    const need = (size >= 24 || (size >= 18.66 && wt >= 700)) ? 3 : 4.5; n++; if (r < min) min = r;
    if (r < need) fails.push({ text: el.textContent.trim().slice(0, 40), ratio: +r.toFixed(2) });
  });
  const ctrls = [...document.querySelectorAll('a[href], button, input, [role="slider"]')].filter((el) => vis(el) && !el.closest('.skip'));
  const small = ctrls.filter((el) => { const r = el.getBoundingClientRect(); return r.width < minTap - 0.5 || r.height < minTap - 0.5; }).map((el) => (el.getAttribute('aria-label') || el.textContent.trim() || el.tagName).slice(0, 30));
  const clipped = [...document.querySelectorAll('h1, h2, h3, p, dd, dt, li, button, a, .cmd code, .check .v, .lcd b, .fader-top b')]
    .filter((e) => e.offsetParent && !e.closest('.snav ul, .sr-only') && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 2) && getComputedStyle(e).overflow !== 'visible' && getComputedStyle(e).textOverflow !== 'ellipsis')
    .map((e) => e.textContent.trim().slice(0, 40));
  const ellipsed = [...document.querySelectorAll('.cmd code, .check .v, .fader-top b')].filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent.trim());
  const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  const fontsOk = ['600 16px "Newsreader"', 'italic 500 16px "Newsreader"', '400 16px "Public Sans"', '600 16px "Public Sans"', '400 16px "JetBrains Mono"'].every((f) => document.fonts.check(f));
  const loadedFaces = [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family} ${f.weight} ${f.style}`);
  return { min: +min.toFixed(2), fails, n, taps: `${ctrls.length - small.length}/${ctrls.length}`, small, clipped, ellipsed, overflow, tiny, fontsOk, loadedFaces };
};

const out = { base: BASE, combos: 0, failing: 0, minContrast: 99, minWhere: '', taps: {}, consoleErrors: 0, maxOverflow: 0, strip: [], interactions: {}, transfer: {}, era: [] };

// ---------- 1. matrix ----------
for (const [w, h] of WIDTHS) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 430, hasTouch: w <= 430, reducedMotion: 'reduce' });
  for (const theme of ['dark', 'light']) {
    for (const pal of PALS) {
      const { page, errors } = await open(w, h, `?palette=${pal}&theme=${theme}`, { ctx });
      const a = await page.evaluate(AUDIT, w <= 768 ? 44 : 24);
      const strip = await page.evaluate(() => { const r = window.ksRunAudit(); return { overflow: r.overflow, contrastMin: r.contrastMin, fails: r.contrastFails.length, taps: r.taps.ok + '/' + r.taps.total, tapMin: r.taps.min, errors: r.errors, led: document.getElementById('gate-led').classList.contains('fail') ? 'fail' : 'pass' }; });
      const tag = `${w} ${theme} ${pal}`;
      out.combos++;
      const bad = [];
      if (errors.length) bad.push(`console: ${errors.join(' | ')}`);
      if (a.overflow > 0) bad.push(`overflow ${a.overflow}px`);
      if (a.fails.length) bad.push(`contrast ${JSON.stringify(a.fails.slice(0, 4))}`);
      if (a.small.length) bad.push(`tap targets under ${w <= 768 ? 44 : 24}px: ${a.small.join(', ')}`);
      if (a.clipped.length) bad.push(`clipped: ${a.clipped.join(' | ')}`);
      if (a.ellipsed.length) bad.push(`truncated: ${a.ellipsed.join(' | ')}`);
      if (a.tiny.length) bad.push(`small or thin text: ${a.tiny.slice(0, 4).join(' | ')}`);
      if (!a.fontsOk) bad.push('self-hosted fonts not loaded');
      if (strip.led !== 'pass') bad.push(`live strip says needs a look: ${JSON.stringify(strip)}`);
      if (bad.length) { out.failing++; issues.push(`${tag}: ${bad.join('; ')}`); }
      out.consoleErrors += errors.length;
      out.maxOverflow = Math.max(out.maxOverflow, a.overflow);
      if (a.min < out.minContrast) { out.minContrast = a.min; out.minWhere = tag; }
      out.taps[w] = a.taps;
      if (pal === 'champagne') out.strip.push(`${w} ${theme}: contrast ${strip.contrastMin}:1, taps ${strip.taps} (${strip.tapMin}px+), overflow ${strip.overflow}px, errors ${strip.errors}`);
      if (w === 1440 && theme === 'dark' && pal === 'champagne') out.fontsLoaded = a.loadedFaces;
      await page.close();
    }
  }
  await ctx.close();
}

// ---------- 1b. every console screen fits at every width (no clipped command, button or card) ----------
out.panels = {};
for (const [w, h] of WIDTHS) {
  const { ctx, page, errors } = await open(w, h, '?palette=champagne&theme=dark');
  const n = await page.locator('.snav button[data-sys]').count();
  const bad = [];
  for (let i = 0; i < n; i++) {
    await page.click(`.snav button[data-sys="${i}"]`);
    // v3.2: visual screens mount their screenshot on click; it must load, fit and never clip.
    await page.waitForFunction(() => [...document.querySelectorAll('#panel img')].every((im) => im.complete && im.naturalWidth > 0), null, { timeout: 8000 }).catch(() => {});
    const media = await page.evaluate(() => {
      const p = document.getElementById('panel'), pr = p.getBoundingClientRect();
      return [...p.querySelectorAll('img')].map((im) => { const r = im.getBoundingClientRect(); return { src: im.getAttribute('src'), ok: im.complete && im.naturalWidth > 0, alt: im.alt.length, fits: r.left >= pr.left - 1 && r.right <= pr.right + 1 && r.top >= pr.top - 1 && r.bottom <= pr.bottom + 1 && r.width > 120 && r.height > 60 }; });
    });
    const a = await page.evaluate(AUDIT, w <= 768 ? 44 : 24);
    const tabName = await page.$eval('#panel h2', (e) => e.textContent);
    if (media.length !== 1) bad.push(`${tabName}: expected one framed visual, found ${media.length}`);
    for (const m of media) if (!m.ok || !m.fits || m.alt < 30) bad.push(`${tabName}: image ${m.src} ${JSON.stringify(m)}`);
    if (a.fails.length || a.small.length || a.clipped.length || a.overflow || a.tiny.length) bad.push(`${tabName}: ${JSON.stringify({ contrast: a.fails, taps: a.small, clipped: a.clipped, overflow: a.overflow, tiny: a.tiny })}`);
    const r = await page.evaluate(() => {
      const p = document.getElementById('panel'), pr = p.getBoundingClientRect();
      const kids = [...p.querySelectorAll('*')].filter((e) => e.getClientRects().length && getComputedStyle(e).display !== 'none');
      const below = kids.filter((e) => e.getBoundingClientRect().bottom > pr.bottom + 1 || e.getBoundingClientRect().right > pr.right + 1).length;
      const wide = [...p.querySelectorAll('.cmd code, .p-btn, .p-card')].filter((e) => e.scrollWidth > e.clientWidth + 1).length;
      const gh = p.querySelector('.p-acts a[href^="https://github.com/jordnlvr/"]');
      return { name: p.querySelector('h2').textContent, below, wide, github: !!gh, mit: !!p.querySelector('.p-cmd') };
    });
    if (r.below || r.wide) bad.push(`${r.name}: ${r.below} below or right of the screen, ${r.wide} overflowing`);
    // v3.7: the Concord2 default screen is visual-first: adoption badge, then a true 16:9 poster whose play overlay sits inside
    // the frame, then the single-action well. Play swaps the poster in place; re-selecting the tab restores it.
    if (i === 0) {
      const frame = () => page.evaluate(() => {
        const p = document.getElementById('panel'), pr = p.getBoundingClientRect(), f = p.querySelector('.p-frame.is-tour'), fr = f && f.getBoundingClientRect();
        const btn = p.querySelector('.tour-play'), br = btn && btn.getBoundingClientRect(), v = p.querySelector('video'), vr = v && v.getBoundingClientRect();
        const kids = [...p.querySelectorAll('*')].filter((e) => e.getClientRects().length && getComputedStyle(e).display !== 'none');
        return { poster: (p.querySelector('.p-frame.is-tour img') || {}).getAttribute?.('src') || null, ratio: fr ? +(fr.width / fr.height).toFixed(2) : 0, h: fr ? Math.round(fr.height) : 0,
          playInside: !!(br && br.left >= fr.left && br.right <= fr.right + 0.5 && br.bottom <= fr.bottom + 0.5), video: !!v, videoRatio: vr ? +(vr.width / vr.height).toFixed(2) : 0,
          order: [...p.children].map((e) => e.className.split(' ')[0]).join(' > '), wellBtns: [...p.querySelectorAll('.p-well .p-btn, .p-well button')].map((b) => b.textContent.trim()),
          below: kids.filter((e) => e.getBoundingClientRect().bottom > pr.bottom + 1 || e.getBoundingClientRect().right > pr.right + 1).length };
      });
      const d = await frame();
      if (d.poster !== 'assets/console-concord2-poster.jpg' || Math.abs(d.ratio - 1.78) > 0.03 || d.h < 130 || !d.playInside || d.video || d.below ||
        d.order !== 'p-meta > p-title > p-adopt > p-credit > p-stage > p-well' || d.wellBtns.join('|') !== 'Mendix Marketplace') bad.push(`Concord2 poster screen: ${JSON.stringify(d)}`);
      await page.click('#panel .tour-play');
      await page.waitForSelector('#panel video', { timeout: 5000 }).catch(() => {});
      const pd = await frame();
      const da = await page.evaluate(AUDIT, w <= 768 ? 44 : 24);
      if (!pd.video || Math.abs(pd.videoRatio - 1.78) > 0.03 || pd.poster || pd.below || pd.wellBtns.join('|') !== 'Mendix Marketplace') bad.push(`Concord2 playing screen: ${JSON.stringify(pd)}`);
      if (da.fails.length || da.small.length || da.clipped.length || da.overflow) bad.push(`Concord2 playing screen: ${JSON.stringify({ contrast: da.fails, taps: da.small, clipped: da.clipped, overflow: da.overflow })}`);
      await page.click('.snav button[data-sys="0"]');
      const back = await frame();
      if (back.video || back.poster !== 'assets/console-concord2-poster.jpg') bad.push(`Concord2 poster not restored: ${JSON.stringify(back)}`);
      (out.concordStage ||= {})[w] = `${Math.round(d.h * d.ratio)}x${d.h}`;
    }
    // v3.3: one readable takeaway under each open-source screenshot, the rig spec bar as the figure's caption below the render,
    // and no text separators anywhere a wrap could strand them.
    const f = await page.evaluate(() => {
      const p = document.getElementById('panel');
      const fig = p.querySelector('figure'), cap = fig && fig.querySelector(':scope > figcaption'), img = fig && fig.querySelector('img');
      const cs = cap && getComputedStyle(cap), cr = cap && cap.getBoundingClientRect(), ir = img && img.getBoundingClientRect();
      const lines = cap && Math.round(cr.height / parseFloat(cs.lineHeight || '18'));
      return { kind: p.querySelector('.p-cmd') ? 'mit' : (p.querySelector('.is-rig') ? 'lab' : 'other'), cap: cap && cap.textContent.trim(), size: cs && parseFloat(cs.fontSize), lines,
        below: !!(cap && ir && cr.top >= ir.bottom - 0.5), middots: [...p.querySelectorAll('*')].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && /^\s*·\s*$/.test(n.textContent))).length,
        chips: [...p.querySelectorAll('.p-plugins li, .p-chips li')].map((e) => e.textContent.trim()) };
    });
    if ((f.kind === 'mit' || f.kind === 'lab') && (!f.cap || !f.below || f.size < 12.5)) bad.push(`${r.name}: figcaption missing, overlapping the image or under 12.5px: ${JSON.stringify(f)}`);
    if (f.middots) bad.push(`${r.name}: ${f.middots} free-standing separator(s) can dangle at a wrap`);
    if (w === 1440 && f.kind === 'mit' && f.lines > 1) bad.push(`${r.name}: takeaway wraps to ${f.lines} lines at 1440`);
    (out.captions ||= {})[r.name] = f.cap;
    if (r.mit && !r.github) bad.push(`${r.name}: no GitHub button beside the command`);
  }
  if (bad.length || errors.length) issues.push(`console ${w}x${h}: ${[...bad, ...errors].join('; ')}`);
  out.panels[w] = `${n} screens, ${bad.length} bad`;
  await ctx.close();
}

// ---------- 1c. v2 content contract: rig evidence stays out of the shipped roster, approved PDF and rig image are served ----------
{
  const { ctx, page } = await open(1440, 900, '');
  const c = await page.evaluate(async () => {
    const names = (sel) => [...document.querySelectorAll(sel)].map((e) => e.textContent.trim());
    const pdf = document.querySelector('#contact a[type="application/pdf"]');
    const res = pdf ? await fetch(pdf.href) : null;
    const img = document.querySelector('.rig-frame img');
    img.loading = 'eager'; await img.decode().catch(() => {});
    const portrait = document.querySelector('.about-portrait img');
    if (portrait) await portrait.decode().catch(() => {});
    const proofs = [...document.querySelectorAll('.tool-proof img')];
    await Promise.all(proofs.map((p) => p.decode().catch(() => {})));
    const ledgerRes = await fetch('proof.json').catch(() => null);
    const ledgerJson = ledgerRes ? await ledgerRes.json().catch(() => null) : null;
    const ledger = ledgerRes && { status: ledgerRes.status, ok: !!ledgerJson?.flagships };
    const lmCard = document.getElementById('league-manage');
    const lmImg = lmCard && lmCard.querySelector('.lm-shot img');
    if (lmImg) await lmImg.decode().catch(() => {});
    return {
      proofs: proofs.map((p) => ({ w: p.naturalWidth, loading: p.loading, alt: p.alt.length, repo: p.closest('a').getAttribute('href'), card: p.closest('.tool').querySelector('h3 > span').textContent })),
      layers: names('.stack-layers h4'), nameplate: (document.querySelector('.nameplate') || {}).textContent || '', adopt: (document.querySelector('#panel .p-adopt') || {}).textContent || '',
      adoptAfterRerender: (() => { const p = document.getElementById('panel'), html0 = p.innerHTML, adopt0 = (p.querySelector('.p-adopt') || {}).textContent; document.querySelector('.hw[data-act="next"]').click(); document.querySelector('.hw[data-act="prev"]').click(); return !!adopt0 && (p.querySelector('.p-adopt') || {}).textContent === adopt0 && p.innerHTML === html0; })(),
      lm: lmCard && {
        label: lmCard.previousElementSibling && lmCard.previousElementSibling.textContent.replace(/\s+/g, ' ').trim(),
        after: (() => { let n = lmCard.previousElementSibling; while (n && !n.matches('article')) n = n.previousElementSibling; return n && n.className; })(),
        img: lmImg && { w: lmImg.naturalWidth, loading: lmImg.loading, alt: lmImg.alt.length, href: lmImg.closest('a').getAttribute('href') },
        guide: [...new Set([...lmCard.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')))].sort().join(' ') === ['/work/leaguemanage/', 'https://league-manage-production.up.railway.app/', 'https://league-manage-production.up.railway.app/guide'].sort().join(' '),
        acts: [...lmCard.querySelectorAll('.lm-acts a, .lm-acts button')].map((e) => e.textContent.replace(/\s+/g, ' ').trim()),
        actHrefs: [...lmCard.querySelectorAll('.lm-acts a')].map((e) => e.getAttribute('href')),
        tourButtons: lmCard.querySelectorAll('[data-tour]').length,
        tags: [...lmCard.querySelectorAll('.lm-tags li')].map((e) => e.textContent.trim()),
        overlay: !!lmCard.querySelector('.lm-shot > .tour-play[data-tour]'),
        overlayText: ((lmCard.querySelector('.lm-shot > .tour-play .tour-label') || {}).textContent || '') + ' | ' + ((lmCard.querySelector('.lm-shot > .tour-play .tour-pill') || {}).textContent || ''),
        noVideo: !document.querySelector('video, audio, source, track'),
        points: lmCard.querySelectorAll('.lm-points li').length,
        text: lmCard.textContent,
      },
      layer7: [...document.querySelectorAll('.stack-layers li')][6]?.querySelector('a')?.getAttribute('href') || null,
      meters: names('.meters .meter b'), meterHrefs: [...document.querySelectorAll('.meters .meter')].map((a) => a.getAttribute('href')),
      ledgerCommercial: ledgerJson && ledgerJson.commercialProducts,
      ledger, footProof: !!document.querySelector('.foot a.foot-proof[href="proof.json"]'),
      console: names('.snav button[data-sys]'), groups: names('.snav .snav-group'), tools: names('.tool h3 > span'), shipped: names('.shipped .n'),
      howIWork: !!document.getElementById('how'),
      pdf: pdf && { href: pdf.getAttribute('href'), status: res.status, type: res.headers.get('content-type'), inNav: !!document.querySelector('.nav a[href$=".pdf"]') },
      rigImage: img.naturalWidth, portrait: portrait && { w: portrait.naturalWidth, alt: portrait.alt, loading: portrait.loading, shown: Math.round(portrait.parentElement.getBoundingClientRect().width) }, rigLinks: names('.trace-tools a'), traceOpen: !!document.querySelector('a[href="/lab/build-trace/"]'), traceText: (document.querySelector('.trace') || {}).textContent || '', nav: names('.nav a'),
      navHrefs: [...document.querySelectorAll('.nav a')].map((a) => a.getAttribute('href')),
      order: [...document.querySelectorAll('main > section[id]')].map((s) => s.id),
      proofLink: (() => { const a = document.querySelector('.cta-row a.hero-proof-link'); return a && { href: a.getAttribute('href'), text: a.textContent.trim(), h: Math.round(a.getBoundingClientRect().height) }; })(),
      notes: (() => { const s = document.getElementById('notes'); return s && {
        cards: [...s.querySelectorAll('.note-card')].map((c) => ({ fig: c.querySelector('.note-fig b').textContent, title: c.querySelector('h3').textContent, acts: [...c.querySelectorAll('.note-acts a')].map((a) => `${a.textContent.trim()} ${a.getAttribute('href')}`), h: Math.round(c.getBoundingClientRect().height) })),
        trace: (s.querySelector('.notes-lead a') || {}).getAttribute?.('href'), imgs: s.querySelectorAll('img, video').length,
        tools: [...s.querySelectorAll('.notes-tools a')].map((a) => `${a.textContent.trim()} ${a.getAttribute('href')}`) }; })(),
      spins: [...document.querySelectorAll('#work .spinouts .spin')].map((c) => ({ name: c.querySelector('h4').textContent, links: [...c.querySelectorAll('.spin-acts a')].map((a) => `${a.textContent.trim()} ${a.getAttribute('href')}`), imgs: c.querySelectorAll('img').length })),
    };
  });
  out.content = c;
  const rig = ['agent-crew', 'agent-memory'];
  if (rig.some((r) => [...c.console, ...c.tools, ...c.shipped].includes(r))) issues.push(`rig evidence leaked into the shipped roster: ${JSON.stringify(c)}`);
  if (!rig.every((r) => c.rigLinks.includes(r))) issues.push('rig trace is missing agent-crew or agent-memory');
  if (!c.traceOpen) issues.push('home page is missing link to /lab/build-trace/');
  if (/synthetic/i.test(c.traceText)) issues.push('.trace text must not contain "synthetic"');
  delete c.traceText;
  // B1 faceplate: the hero carries three stat meters in place of the old shipped-systems count and hero list.
  if (!/^48\.7% fail\|17,921 runs\|[\d,]+\+$/.test(c.meters.join('|')) || c.meterHrefs.join(' ') !== '/notes/cross-provider-review/ /notes/crew-run-length/ #concord2') issues.push(`hero stat meters wrong: ${JSON.stringify({ meters: c.meters, hrefs: c.meterHrefs })}`);
  // Proof first: the field notes band sits right after the self-check, then work, the rig, About, History, Contact; the nav follows that order.
  if (c.order.join(' ') !== 'self-check notes work lab about builds contact') issues.push(`section order wrong: ${c.order.join(' ')}`);
  if (c.navHrefs.join(' ') !== '#notes #work #lab #about #builds #contact' || c.nav[0] !== 'Field notes') issues.push(`nav wrong: ${JSON.stringify({ nav: c.nav, hrefs: c.navHrefs })}`);
  if (!c.proofLink || c.proofLink.href !== '/notes/cross-provider-review/' || c.proofLink.text !== 'Read the 48.7% review note' || c.proofLink.h < 44) issues.push(`hero proof link wrong: ${JSON.stringify(c.proofLink)}`);
  const wantCards = [['48.7%', 'cross-provider-review'], ['17,921', 'crew-run-length']];
  if (!c.notes || c.notes.imgs || c.notes.trace !== '/lab/build-trace/' || c.notes.cards.length !== 2 || Math.abs(c.notes.cards[0].h - c.notes.cards[1].h) > 1
    || !wantCards.every(([fig, slug], i) => c.notes.cards[i].fig === fig && c.notes.cards[i].acts.join(' | ') === `Read field note /notes/${slug}/ | Markdown /notes/${slug}.md`)
    || c.notes.tools.join(' | ') !== 'agent-crew https://github.com/jordnlvr/agent-crew | agent-memory https://github.com/jordnlvr/agent-memory | pr-proof-gate /work/merge-gates/ | ui-gate /work/merge-gates/') issues.push(`#notes band wrong: ${JSON.stringify(c.notes)}`);
  if (JSON.stringify(c.spins) !== JSON.stringify([{ name: 'Lathe', links: ['Case study /work/lathe/', 'Live showcase /kits/lathe/'], imgs: 0 }, { name: 'Lintel', links: ['Case study /work/lintel/'], imgs: 0 }])) issues.push(`spinouts row wrong: ${JSON.stringify(c.spins)}`);
  if (c.howIWork) issues.push('How I work section is back');
  // v3.1 commercial spotlight: LeagueManage sits right under Concord2 everywhere, links only to its public guide, and counts as a shipped system.
  if (c.console[1] !== 'LeagueManage' || c.console.length !== 8) issues.push(`LeagueManage not second in the console, or not 8 console systems: ${JSON.stringify({ console: c.console })}`);
  if (JSON.stringify(c.groups) !== JSON.stringify(['Mendix (Siemens)', 'Commercial product', 'Personal open source', 'Personal lab'])) issues.push(`console groups wrong: ${JSON.stringify(c.groups)}`);
  if (!c.lm || c.lm.label !== 'Commercial product Live in production' || c.lm.after !== 'card concord' || c.lm.points !== 3 || !c.lm.guide) issues.push(`LeagueManage spotlight wrong: ${JSON.stringify(c.lm && { ...c.lm, text: undefined })}`);
  if (!c.lm?.img || !c.lm.img.w || c.lm.img.loading !== 'eager' || c.lm.img.alt < 30 || c.lm.img.href !== GUIDE) issues.push(`LeagueManage image wrong: ${JSON.stringify(c.lm?.img)}`);
  // v3.3: the overlay on the hero image is the single tour trigger; no repeated "Live" or "43s". B2: the action row leads with the case study, then the two public links.
  if (c.lm && (!c.lm.overlay || !c.lm.noVideo || c.lm.tourButtons !== 1 || c.lm.acts.join(' | ') !== 'Case study | Live Club Hub | Visual Field Guide' || c.lm.actHrefs.join(' ') !== ['/work/leaguemanage/', HUB, GUIDE].join(' ') || c.lm.overlayText !== 'Watch 43s tour | Audio + CC'))
    issues.push(`LeagueManage spotlight actions wrong: ${JSON.stringify({ acts: c.lm.acts, actHrefs: c.lm.actHrefs, overlay: c.lm.overlay, overlayText: c.lm.overlayText, tourButtons: c.lm.tourButtons, noVideo: c.lm.noVideo })}`);
  if (c.lm && JSON.stringify(c.lm.tags) !== '["Private repo"]') issues.push(`LeagueManage header pill should read only Private repo: ${JSON.stringify(c.lm.tags)}`);
  if (c.lm && /\u2014|\b(Canvas|OneSource|MarketHub|MoneyManager|LifeManager)\b|book a demo|pricing/i.test(c.lm.text)) issues.push('LeagueManage copy has an em dash, a private codename, or sales language');
  if (c.layer7 !== '#league-manage') issues.push(`Stack layer 07 should link to #league-manage, got ${c.layer7}`);
  if (!Array.isArray(c.ledgerCommercial) || c.ledgerCommercial.length !== 1 || c.ledgerCommercial[0].id !== 'league-manage' || c.ledgerCommercial[0].visibility !== 'live-commercial-private-repo' || c.ledgerCommercial[0].guideUrl !== GUIDE || c.ledgerCommercial[0].clubHubUrl !== HUB) issues.push(`proof.json commercialProducts wrong: ${JSON.stringify(c.ledgerCommercial)}`);
  delete c.lm?.text;
  if (!c.pdf || c.pdf.status !== 200 || c.pdf.type !== 'application/pdf' || c.pdf.inNav) issues.push(`one-page brief link wrong: ${JSON.stringify(c.pdf)}`);
  if (!c.rigImage) issues.push('rig image did not load');
  if (c.proofs.length !== 2 || !c.proofs.every((p) => p.w && p.loading === 'eager' && p.alt >= 30 && p.repo.endsWith('/' + p.card))) issues.push(`proof screenshots wrong: ${JSON.stringify(c.proofs)}`);
  if (c.layers.length !== 8) issues.push(`Stack I own needs 8 layers, found ${c.layers.length}`);
  if (!/^KELLY SEALE · AI SYSTEMS$/.test(c.nameplate.trim())) issues.push(`bezel nameplate wrong: ${c.nameplate}`);
  if (!/^[\d,]+\+ Marketplace downloads \(Mendix, [A-Z][a-z]{2} \d{4}\)$/.test(c.adopt.trim())) issues.push(`hero adoption line wrong: ${c.adopt}`);
  if (!c.adoptAfterRerender) issues.push('hero adoption line is lost when the console re-renders Concord2');
  if (!c.ledger || c.ledger.status !== 200 || !c.ledger.ok || !c.footProof) issues.push(`proof.json ledger or footer link wrong: ${JSON.stringify(c.ledger)}`);
  if (!c.portrait || !c.portrait.w || c.portrait.alt !== 'Kelly Seale' || c.portrait.loading !== 'eager' || c.portrait.shown < 100 || c.portrait.shown > 120) issues.push(`About portrait wrong: ${JSON.stringify(c.portrait)}`);
  await ctx.close();
}

// ---------- 1d. header palette-collapse breakpoint (1100-1279px): six-link nav, dial button in place of the swatches ----------
// Between 1100 and 1279px the nav is shown and the five swatches collapse to the single palette button. Every palette and
// mode at both ends of that range: zero overflow, the full nav visible and clear of the right-hand controls, every
// control inside the viewport, the composited-contrast/tap/clip audit, and the palette button still cycles the palette.
{
  const HB = out.headerBreakpoint = { views: 0 };
  for (const [w, h] of [[1100, 800], [1279, 800]]) for (const theme of ['dark', 'light']) for (const pal of PALS) {
    const { ctx, page, errors } = await open(w, h, `?palette=${pal}&theme=${theme}`);
    const a = await page.evaluate(AUDIT, 24);
    const k = await page.evaluate(() => {
      const r = (el) => el && el.getBoundingClientRect(), shown = (el) => !!el && getComputedStyle(el).display !== 'none' && r(el).width > 0;
      const nav = document.querySelector('.nav'), right = document.querySelector('.top-right');
      const links = [...document.querySelectorAll('.nav a')].filter(shown);
      const ctrls = [...document.querySelectorAll('.top a, .top button')].filter(shown);
      return { links: links.map((x) => x.getAttribute('href')).join(' '), swatches: shown(document.querySelector('.pill.swatches')), dial: shown(document.querySelector('.top .m-cycle[data-act="palette"]')),
        gap: Math.round(r(right).left - r(nav).right), outside: ctrls.filter((c) => r(c).right > innerWidth + 0.5 || r(c).left < -0.5).map((c) => c.getAttribute('aria-label') || c.textContent.trim()),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    });
    const bad = [];
    if (errors.length) bad.push(`console: ${errors.join(' | ')}`);
    if (k.overflow > 0 || a.overflow > 0) bad.push(`overflow ${Math.max(k.overflow, a.overflow)}px`);
    if (k.links !== '#notes #work #lab #about #builds #contact') bad.push(`nav links ${k.links}`);
    if (k.swatches || !k.dial) bad.push(`palette controls: swatches ${k.swatches}, dial button ${k.dial}`);
    if (k.gap < 8 || k.outside.length) bad.push(`header crowded: gap ${k.gap}px, outside ${JSON.stringify(k.outside)}`);
    if (a.fails.length || a.small.length || a.clipped.length || a.tiny.length) bad.push(JSON.stringify({ contrast: a.fails.slice(0, 4), taps: a.small, clipped: a.clipped, tiny: a.tiny.slice(0, 4) }));
    if (pal === 'champagne' && theme === 'dark') {
      await page.click('.top .m-cycle[data-act="palette"]');
      const next = await page.evaluate(() => document.documentElement.dataset.palette);
      if (next !== 'ember') bad.push(`palette button went to ${next}, expected ember`);
      HB[`gap-${w}`] = k.gap;
    }
    if (bad.length) issues.push(`header ${w}x${h} ${theme} ${pal}: ${bad.join('; ')}`);
    HB.views++;
    await ctx.close();
  }
}

// ---------- 2. era view (fader) ----------
for (const [w, h] of [[1440, 900], [1024, 768], [390, 844]]) {
  for (const theme of ['dark', 'light']) {
    const { ctx, page, errors } = await open(w, h, `?palette=mint&theme=${theme}`);
    for (const y of [1994, 2000, 2012, 2017, 2026]) {
      await page.$eval('#era', (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, y);
      const a = await page.evaluate(AUDIT, w <= 768 ? 44 : 24);
      const txt = await page.$eval('#panel', (el) => el.innerText.replace(/\s+/g, ' ').slice(0, 90));
      if (a.fails.length || a.overflow || a.clipped.length || errors.length) issues.push(`era ${w} ${theme} ${y}: ${JSON.stringify({ fails: a.fails, overflow: a.overflow, clipped: a.clipped, errors })}`);
      if (w === 1440 && theme === 'dark') out.era.push(`${y}: ${txt}`);
    }
    await ctx.close();
  }
}

// ---------- 3. interactions ----------
let lastDeckIndex;
{
  const { ctx, page, errors } = await open(1440, 900, '', { motion: true });
  const I = out.interactions;
  const st = () => page.evaluate(() => window.ksDeck.state);
  // Default boot: champagne + dark.
  I.defaults = await page.evaluate(() => [document.documentElement.dataset.palette, document.documentElement.dataset.theme].join(' + '));
  // Dial: 6 clicks walk the 5 palettes and keep turning forward.
  const seen = [];
  for (let i = 0; i < 6; i++) { await page.click('#dial'); seen.push((await st()).palette); }
  I.dial = seen.join(' > ') + ` (knob ${(await st()).turns * 72}deg)`;
  if (seen.join() !== 'ember,safety,lime,mint,champagne,ember') issues.push(`dial order wrong: ${seen}`);
  await page.focus('#dial'); await page.keyboard.press('ArrowLeft'); I.dialKeyLeft = (await st()).palette;
  await page.keyboard.press('End'); I.dialEnd = (await st()).palette;
  await page.keyboard.press('Home'); I.dialHome = (await st()).palette;
  if (I.dialKeyLeft !== 'champagne' || I.dialEnd !== 'mint' || I.dialHome !== 'champagne') issues.push(`dial keys wrong: ${I.dialKeyLeft} ${I.dialEnd} ${I.dialHome}`);
  // The strip re-runs itself after a palette change.
  const before = await page.$eval('#gate-when', (e) => e.textContent);
  await page.click('.swatch[data-p="safety"]');
  await page.waitForTimeout(1500);
  const after = await page.$eval('#gate-when', (e) => e.textContent);
  I.stripAfterPalette = after;
  const auditPal = await page.evaluate(() => window.__ksAudit && window.__ksAudit.palette);
  if (auditPal !== 'safety' || !/All 5 passed/.test(after)) issues.push(`strip did not re-run on palette change: ${before} -> ${after} (${auditPal})`);
  // Theme toggle from the hardware button, strip re-runs in light mode.
  await page.click('.hw[data-act="theme"]'); await page.waitForTimeout(1500);
  I.themeButton = (await st()).theme;
  I.stripAfterTheme = await page.evaluate(() => `${window.__ksAudit.theme} ${window.__ksAudit.contrastMin}:1`);
  if (I.themeButton !== 'light' || !/^light/.test(I.stripAfterTheme)) issues.push(`theme toggle or strip re-run failed: ${I.themeButton} ${I.stripAfterTheme}`);
  // Re-run button.
  await page.click('#rerun'); await page.waitForTimeout(900);
  I.rerun = await page.$eval('#gate-when', (e) => e.textContent);
  // Persistence across reload.
  await page.reload({ waitUntil: 'networkidle' });
  I.persisted = await page.evaluate(() => [document.documentElement.dataset.palette, document.documentElement.dataset.theme].join(' + '));
  if (I.persisted !== 'safety + light') issues.push(`persistence failed: ${I.persisted}`);
  const preferences = () => page.evaluate(() => ({
    palette: window.ksDeck.state.palette,
    theme: window.ksDeck.state.theme,
    savedPalette: localStorage.getItem('ks-palette'),
    savedTheme: localStorage.getItem('ks-theme'),
  }));
  const checkPreferences = async (label, expected) => {
    const actual = await preferences();
    if (Object.entries(expected).some(([key, value]) => actual[key] !== value)) {
      issues.push(`${label}: ${JSON.stringify(actual)}`);
    }
  };
  await page.goto(BASE + '?palette=invalid&theme=dark');
  await checkPreferences('invalid palette query and valid theme query', { palette: 'safety', theme: 'dark', savedTheme: 'light' });
  await page.click('.swatch[data-p="mint"]');
  await checkPreferences('palette-only persistence', { savedPalette: 'mint', savedTheme: 'light' });
  await page.goto(BASE + '?palette=ember&theme=invalid');
  await checkPreferences('valid palette query and invalid theme query', { palette: 'ember', theme: 'light', savedPalette: 'mint' });
  await page.click('.mode button[data-t="dark"]');
  await checkPreferences('theme-only persistence', { savedPalette: 'mint', savedTheme: 'dark' });
  await page.goto(BASE);
  // Systems: arrow keys from the page, prev/next buttons, wraparound, hero list.
  const deckCount = await page.locator('#snav-list li:not(.snav-group)').count();
  lastDeckIndex = deckCount - 1;
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  I.arrowKeys = (await st()).sys;
  await page.click('.hw[data-act="prev"]'); await page.click('.hw[data-act="prev"]'); await page.click('.hw[data-act="prev"]');
  I.prevWrap = (await st()).sys;
  if (I.arrowKeys !== 2 % deckCount || I.prevWrap !== lastDeckIndex) issues.push(`system stepping wrong: ${deckCount} systems, keys ${I.arrowKeys}, wrap ${I.prevWrap}`);
  // LeagueManage screen: "Explore LeagueManage" scrolls to the on-page spotlight; the guide opens in a new tab.
  await page.click('.snav button[data-sys="1"]');
  I.lmScreen = await page.$eval('#panel', (p) => ({ title: p.querySelector('h2').textContent, poster: (p.querySelector('.p-frame.is-tour img') || {}).getAttribute?.('src'), play: (p.querySelector('.tour-play .tour-label') || {}).textContent, pill: (p.querySelector('.tour-pill') || {}).textContent, video: !!p.querySelector('video'), guide: (p.querySelector('a.p-btn.alt') || {}).target }));
  await page.click('#panel a.p-btn[href="#league-manage"]'); await page.waitForTimeout(2200);
  I.lmExplore = await page.evaluate(() => ({ hash: location.hash, top: Math.round(document.getElementById('league-manage').getBoundingClientRect().top) }));
  if (I.lmScreen.title !== 'LeagueManage' || I.lmScreen.poster !== 'assets/proof-leaguemanage.jpg' || I.lmScreen.play !== 'Watch 43s tour' || I.lmScreen.pill !== 'Audio + CC' || I.lmScreen.video || I.lmScreen.guide !== '_blank') issues.push(`LeagueManage console screen wrong: ${JSON.stringify(I.lmScreen)}`);
  if (I.lmExplore.hash !== '#league-manage' || Math.abs(I.lmExplore.top - 24) > 4) issues.push(`Explore LeagueManage did not land on the spotlight: ${JSON.stringify(I.lmExplore)}`);
  await page.evaluate(() => { history.replaceState(null, '', location.pathname); window.scrollTo(0, 0); });
  // Concord2 panel: agents strip and Marketplace button fill the bottom.
  await page.click('.snav button[data-sys="0"]');
  I.concordWell = await page.$eval('#panel', (p) => { const w = p.querySelector('.p-well'); const pr = p.getBoundingClientRect(), wr = w.getBoundingClientRect(); return { agents: w.querySelector('ul').innerText.replace(/\s+/g, ' '), buttons: [...w.querySelectorAll('.p-btn')].map((b) => b.firstChild && b.childNodes[1] ? b.childNodes[1].textContent.trim() : b.textContent.trim()), gapBelowPx: Math.round(pr.bottom - wr.bottom) }; });
  // Fader: keyboard Home/End and pointer.
  await page.focus('#era'); await page.keyboard.press('Home'); I.faderHome = (await st()).year;
  for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowRight');
  I.fader7 = (await st()).year;
  await page.keyboard.press('End'); I.faderEnd = (await st()).year;
  if (I.faderHome !== 1994 || I.fader7 !== 2001 || I.faderEnd !== 2026) issues.push(`fader wrong: ${I.faderHome} ${I.fader7} ${I.faderEnd}`);
  // Explore focuses the console.
  await page.click('#explore'); I.exploreFocus = await page.evaluate(() => !!document.activeElement.closest('#device'));
  // Copy.
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE.slice(0, -1) });
  await page.click('.cta-row .copy'); await page.waitForTimeout(150);
  I.copy = await page.$eval('#status', (e) => e.textContent);
  // Roles toggle.
  await page.click('#roles-btn'); I.rolesShown = await page.$$eval('#roles li', (l) => l.length);
  // Skip link and keyboard order.
  await page.goto(BASE, { waitUntil: 'networkidle' }); await page.keyboard.press('Tab');
  I.firstTab = await page.evaluate(() => document.activeElement.textContent.trim());
  if (errors.length) issues.push(`interaction console errors: ${errors.join(' | ')}`);
  await ctx.close();
}

// ---------- 3b. voiced tour: mounts only on click, streams MP4 + captions, pauses whenever its screen is left ----------
{
  // Bundled Chromium ships without H.264, so playback is proven in branded Chrome when it is installed; mount and network checks run either way.
  let tb = browser, engine = 'bundled Chromium';
  try { tb = await chromium.launch({ channel: 'chrome' }); engine = 'Chrome'; } catch { /* fall back to the bundled engine */ }
  const ctx = await tb.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const errors = [], media = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('request', (r) => { const u = r.url(); if (!u.startsWith(BASE) && !u.startsWith('data:')) thirdParty.add(u); });
  page.on('response', (r) => { const p = new URL(r.url()).pathname; if (/\.(mp4|vtt)$/.test(p)) media.push(`${p} ${r.status()}`); });
  await page.goto(BASE, { waitUntil: 'networkidle' });
  const T = out.tour = { engine };
  T.mediaBeforeClick = media.length;
  const state = (sel) => page.evaluate((q) => {
    const v = document.querySelector(q); if (!v) return null;
    const t = v.querySelector('track');
    return { src: v.getAttribute('src'), poster: v.getAttribute('poster'), preload: v.getAttribute('preload'), controls: v.controls, playsinline: v.hasAttribute('playsinline'),
      track: t && { kind: t.kind, src: t.getAttribute('src'), lang: t.srclang, label: t.label, def: t.default, mode: t.track.mode, cues: t.track.cues ? t.track.cues.length : 0 },
      playing: !v.paused, time: +v.currentTime.toFixed(2), h264: v.canPlayType('video/mp4; codecs="avc1.64001F, mp4a.40.2"'), error: v.error && v.error.code,
      ratio: +(v.getBoundingClientRect().width / v.getBoundingClientRect().height).toFixed(2), fit: getComputedStyle(v).objectFit };
  }, sel);
  const ready = (sel) => page.waitForFunction((q) => { const v = document.querySelector(q); const t = v && v.querySelector('track'); return v && (v.readyState >= 2 || v.error) && t && t.track.cues && t.track.cues.length; }, sel, { timeout: 15000 }).catch(() => {});
  const playLm = async () => { await page.click('.snav button[data-sys="1"]'); await page.click('#panel .tour-play'); await ready('#panel video'); await page.waitForTimeout(1200); };
  // Console screen: play, then leave by a tab, the next arrow and the era fader. Each must pause the tour.
  await playLm();
  T.console = await state('#panel video');
  const leaves = {};
  for (const [label, leave] of [['tab', () => page.click('.snav button[data-sys="0"]')], ['arrow', () => page.click('.hw[data-act="next"]')],
    ['fader', () => page.$eval('#era', (el) => { el.value = 2012; el.dispatchEvent(new Event('input', { bubbles: true })); })]]) {
    if (label !== 'tab') await playLm();
    const v = await page.$('#panel video');
    const wasPlaying = await v.evaluate((x) => !x.paused);
    await leave(); await page.waitForTimeout(250);
    leaves[label] = await v.evaluate((x, was) => ({ wasPlaying: was, paused: x.paused, detached: !x.isConnected }), wasPlaying);
  }
  T.leaves = leaves;
  // Spotlight: the labelled overlay on the hero image plays the tour in place of the composite, with the same captions.
  await page.click('#league-manage .lm-shot .tour-play');
  await ready('#league-manage .lm-shot video'); await page.waitForTimeout(1200);
  T.spotlight = await state('#league-manage .lm-shot video');
  // One tour at a time: starting the console tour pauses the spotlight one.
  await playLm();
  T.oneAtATime = await page.evaluate(() => ({ spotlightPaused: document.querySelector('#league-manage video').paused, consolePlaying: !document.querySelector('#panel video').paused }));
  T.media = [...new Set(media)];
  const canPlay = /probably|maybe/.test(T.console?.h264 || '');
  const expectTour = (v, where) => {
    if (!v || v.src !== 'assets/leaguemanage-tour.mp4' || v.poster !== 'assets/proof-leaguemanage.jpg' || v.preload !== 'none' || !v.controls || !v.playsinline) issues.push(`${where} tour video attributes wrong: ${JSON.stringify(v)}`);
    else if (!v.track || v.track.kind !== 'captions' || v.track.src !== 'assets/leaguemanage-tour.vtt' || v.track.lang !== 'en' || !v.track.def || v.track.mode !== 'showing' || v.track.cues !== 13) issues.push(`${where} tour captions wrong: ${JSON.stringify(v.track)}`);
    else if (where === 'spotlight' ? Math.abs(v.ratio - 1.78) > 0.03 : (v.ratio < 1.5 || v.ratio > 2.1 || v.fit !== 'contain')) issues.push(`${where} tour frame wrong: ratio ${v.ratio}, object-fit ${v.fit}`);
    else if (canPlay && (!v.playing || v.time <= 0 || v.error)) issues.push(`${where} tour did not play in ${engine}: ${JSON.stringify(v)}`);
  };
  if (T.mediaBeforeClick) issues.push(`tour media requested before any click: ${T.mediaBeforeClick}`);
  expectTour(T.console, 'console'); expectTour(T.spotlight, 'spotlight');
  if (!T.media.some((m) => /^\/assets\/leaguemanage-tour\.mp4 (200|206)$/.test(m)) || !T.media.includes('/assets/leaguemanage-tour.vtt 200')) issues.push(`tour media not served: ${JSON.stringify(T.media)}`);
  for (const [k, v] of Object.entries(leaves)) if (!v.paused || (canPlay && !v.wasPlaying)) issues.push(`leaving the LeagueManage screen by ${k} did not pause the tour: ${JSON.stringify(v)}`);
  if (canPlay && (!T.oneAtATime.spotlightPaused || !T.oneAtATime.consolePlaying)) issues.push(`two tours played at once: ${JSON.stringify(T.oneAtATime)}`);
  if (!canPlay) T.note = `${engine} cannot decode H.264; playback is unverified here (mount, captions and network were checked)`;
  if (errors.length) issues.push(`tour console errors: ${errors.join(' | ')}`);
  await ctx.close();
  if (tb !== browser) await tb.close();
}

// ---------- 3c. v3.6 Concord2 demo: hero console + Shipped Work card, mounted only on click, one video at a time ----------
{
  let tb = browser, engine = 'bundled Chromium';
  try { tb = await chromium.launch({ channel: 'chrome' }); engine = 'Chrome'; } catch { /* fall back to the bundled engine */ }
  const ctx = await tb.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const errors = [], media = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('request', (r) => { const u = r.url(); if (!u.startsWith(BASE) && !u.startsWith('data:')) thirdParty.add(u); });
  page.on('response', (r) => { const p = new URL(r.url()).pathname; if (/\.(mp4|vtt)$|^\/assets\/console-concord2/.test(p)) media.push(`${p} ${r.status()}`); });
  await page.goto(BASE + '?palette=champagne&theme=dark', { waitUntil: 'networkidle' });
  const C = out.concordDemo = { engine };
  // v3.7: the poster is the default console's visible stage, so it (and only it) loads with the page; the MP4 and VTT wait for Play.
  C.beforeClick = { media: media.filter((m) => !m.startsWith('/assets/console-concord2-poster.jpg ')).length, poster: media.includes('/assets/console-concord2-poster.jpg 200'),
    videos: await page.evaluate(() => document.querySelectorAll('video, source, track').length),
    buttons: await page.evaluate(() => [...document.querySelectorAll('[data-demo]')].map((b) => b.getAttribute('data-demo') + ':' + b.textContent.replace(/,.*$/, '').trim())),
    stage: await page.$eval('#panel', (p) => ({ poster: (p.querySelector('.p-frame.is-tour img') || {}).getAttribute?.('src'), loaded: !!(p.querySelector('.p-frame.is-tour img') || {}).naturalWidth,
      play: (p.querySelector('.tour-play .tour-label') || {}).textContent, pill: (p.querySelector('.tour-pill') || {}).textContent, tour: (p.querySelector('.tour-play') || {}).getAttribute?.('data-tour') })) };
  const state = (sel) => page.evaluate((q) => {
    const v = document.querySelector(q); if (!v) return null;
    const t = v.querySelector('track'), r = v.getBoundingClientRect();
    return { src: v.getAttribute('src'), poster: v.getAttribute('poster'), preload: v.getAttribute('preload'), controls: v.controls, playsinline: v.hasAttribute('playsinline'),
      track: t && { kind: t.kind, src: t.getAttribute('src'), lang: t.srclang, def: t.default, mode: t.track.mode, cues: t.track.cues ? t.track.cues.length : 0 },
      playing: !v.paused, time: +v.currentTime.toFixed(2), duration: Math.round(v.duration || 0), error: v.error && v.error.code,
      ratio: +(r.width / r.height).toFixed(2), fit: getComputedStyle(v).objectFit, w: Math.round(r.width) };
  }, sel);
  const ready = (sel) => page.waitForFunction((q) => { const v = document.querySelector(q); const t = v && v.querySelector('track'); return v && (v.readyState >= 2 || v.error) && t && t.track.cues && t.track.cues.length; }, sel, { timeout: 20000 }).catch(() => {});
  const canPlay = /probably|maybe/.test(await page.evaluate(() => document.createElement('video').canPlayType('video/mp4; codecs="avc1.64001F, mp4a.40.2"')));
  const openConsole = async () => { await page.click('.snav button[data-sys="0"]'); await page.click('#panel .tour-play'); await ready('#panel video'); await page.waitForTimeout(1200); };
  // Hero console: the play overlay swaps the poster in place for the player; the header and the single-action well stay.
  await openConsole();
  C.console = await state('#panel video');
  C.consoleScreen = await page.$eval('#panel', (p) => ({ market: (p.querySelector('.p-well a.p-btn') || {}).textContent, wellButtons: p.querySelectorAll('.p-well a, .p-well button').length, adopt: !!p.querySelector('.p-adopt'),
    poster: !!p.querySelector('.p-frame.is-tour img'), play: !!p.querySelector('.tour-play'), playing: p.querySelector('.tour-host').classList.contains('is-playing'), old: !!p.querySelector('[data-demo], [data-demo-back], .p-cards') }));
  // Leaving the Concord2 tab any way (another system, the arrow button, the era fader) pauses, detaches and restores the poster.
  C.leaves = {};
  for (const [label, leave] of [['tab', () => page.click('.snav button[data-sys="2"]')], ['arrow', () => page.click('.hw[data-act="next"]')],
    ['fader', () => page.$eval('#era', (el) => { el.value = 2012; el.dispatchEvent(new Event('input', { bubbles: true })); })]]) {
    await openConsole();
    const v = await page.$('#panel video');
    const wasPlaying = await v.evaluate((x) => !x.paused);
    await leave(); await page.waitForTimeout(250);
    C.leaves[label] = await v.evaluate((x, was) => ({ wasPlaying: was, paused: x.paused, detached: !x.isConnected }), wasPlaying);
  }
  await page.click('.snav button[data-sys="0"]');
  C.posterAfterLeave = await page.evaluate(() => (document.querySelector('#panel .p-frame.is-tour img') || {}).getAttribute?.('src') === 'assets/console-concord2-poster.jpg' && !!document.querySelector('#panel .tour-play') && !document.querySelector('#panel video'));
  // Shipped Work card: Watch 2m demo mounts the inline 16:9 player; the same button becomes Close demo.
  const cardBtn = '#work [data-demo="card"]';
  await page.click(cardBtn); await ready('#concord-demo video'); await page.waitForTimeout(1200);
  C.card = await state('#concord-demo video');
  C.cardOpen = await page.$eval(cardBtn, (b) => ({ expanded: b.getAttribute('aria-expanded'), label: b.querySelector('.demo-label').textContent, hostHidden: document.getElementById('concord-demo').hidden }));
  // One video at a time across all four placements.
  const paused = () => page.evaluate(() => Object.fromEntries([['concordCard', '#concord-demo video'], ['lmSpotlight', '#league-manage video'], ['panel', '#panel video']].map(([k, q]) => { const v = document.querySelector(q); return [k, v ? (v.paused ? 'paused' : 'playing') + (k === 'panel' ? ':' + v.getAttribute('src').replace(/^assets\//, '') : '') : 'none']; })));
  C.oneAtATime = {};
  await page.click('#league-manage .lm-shot .tour-play'); await ready('#league-manage .lm-shot video'); await page.waitForTimeout(1200);
  C.oneAtATime.lmSpotlightStarts = await paused();
  await openConsole();
  C.oneAtATime.concordConsoleStarts = await paused();
  await page.$eval('#concord-demo video', (v) => v.play()); await page.waitForTimeout(800);
  C.oneAtATime.concordCardStarts = await paused();
  await page.click('.snav button[data-sys="1"]'); await page.click('#panel .tour-play'); await ready('#panel video'); await page.waitForTimeout(1200);
  C.oneAtATime.lmConsoleStarts = await paused();
  await page.$eval('#concord-demo video', (v) => v.play()); await page.waitForTimeout(800);
  C.oneAtATime.concordCardAgain = await paused();
  // Close demo: pauses, detaches, hides the host, restores the label.
  const kv = await page.$('#concord-demo video');
  await page.click(cardBtn); await page.waitForTimeout(250);
  C.close = { ...(await kv.evaluate((x) => ({ paused: x.paused, detached: !x.isConnected }))), ...(await page.$eval(cardBtn, (b) => ({ expanded: b.getAttribute('aria-expanded'), label: b.querySelector('.demo-label').textContent, hostHidden: document.getElementById('concord-demo').hidden, empty: !document.getElementById('concord-demo').children.length }))) };
  C.media = [...new Set(media)];
  const sb = C.beforeClick.stage;
  if (C.beforeClick.media || !C.beforeClick.poster || C.beforeClick.videos || C.beforeClick.buttons.join(' | ') !== 'card:Watch 2m demo' ||
    sb.poster !== 'assets/console-concord2-poster.jpg' || !sb.loaded || sb.play !== 'Watch 2m demo' || sb.pill !== 'Audio + CC' || sb.tour !== 'assets/concord2-tour.mp4') issues.push(`Concord2 demo before click wrong: ${JSON.stringify(C.beforeClick)}`);
  const expectDemo = (v, where) => {
    if (!v || v.src !== 'assets/concord2-tour.mp4' || v.poster !== 'assets/console-concord2-poster.jpg' || v.preload !== 'none' || !v.controls || !v.playsinline) issues.push(`${where} Concord2 video attributes wrong: ${JSON.stringify(v)}`);
    else if (!v.track || v.track.kind !== 'captions' || v.track.src !== 'assets/concord2-tour.vtt' || v.track.lang !== 'en' || !v.track.def || v.track.mode !== 'showing' || v.track.cues !== 72) issues.push(`${where} Concord2 captions wrong: ${JSON.stringify(v.track)}`);
    else if (Math.abs(v.ratio - 1.78) > 0.03 || v.fit !== 'contain') issues.push(`${where} Concord2 frame wrong: ratio ${v.ratio}, object-fit ${v.fit}`);
    else if (canPlay && (!v.playing || v.time <= 0 || v.error || v.duration !== 131)) issues.push(`${where} Concord2 demo did not play in ${engine}: ${JSON.stringify(v)}`);
  };
  expectDemo(C.console, 'console'); expectDemo(C.card, 'card');
  const cs = C.consoleScreen;
  if (cs.market !== 'Mendix Marketplace' || cs.wellButtons !== 1 || !cs.adopt || cs.poster || cs.play || !cs.playing || cs.old) issues.push(`Concord2 playing screen wrong: ${JSON.stringify(cs)}`);
  for (const [k, v] of Object.entries(C.leaves)) if (!v.paused || !v.detached || (canPlay && !v.wasPlaying)) issues.push(`leaving the Concord2 demo by ${k} did not pause and detach: ${JSON.stringify(v)}`);
  if (!C.posterAfterLeave) issues.push('Concord2 poster stage not restored after leaving the demo');
  if (C.cardOpen.expanded !== 'true' || C.cardOpen.label !== 'Close demo' || C.cardOpen.hostHidden) issues.push(`Concord2 card demo did not open: ${JSON.stringify(C.cardOpen)}`);
  if (!C.close.paused || !C.close.detached || C.close.expanded !== 'false' || C.close.label !== 'Watch 2m demo' || !C.close.hostHidden || !C.close.empty) issues.push(`Close demo wrong: ${JSON.stringify(C.close)}`);
  if (canPlay) {
    const want = {
      lmSpotlightStarts: { concordCard: 'paused', lmSpotlight: 'playing', panel: 'none' },
      concordConsoleStarts: { concordCard: 'paused', lmSpotlight: 'paused', panel: 'playing:concord2-tour.mp4' },
      concordCardStarts: { concordCard: 'playing', lmSpotlight: 'paused', panel: 'paused:concord2-tour.mp4' },
      lmConsoleStarts: { concordCard: 'paused', lmSpotlight: 'paused', panel: 'playing:leaguemanage-tour.mp4' },
      concordCardAgain: { concordCard: 'playing', lmSpotlight: 'paused', panel: 'paused:leaguemanage-tour.mp4' },
    };
    for (const [k, v] of Object.entries(want)) if (JSON.stringify(C.oneAtATime[k]) !== JSON.stringify(v)) issues.push(`one video at a time broken at ${k}: ${JSON.stringify(C.oneAtATime[k])}`);
  } else C.note = `${engine} cannot decode H.264; playback and mutual pause are unverified here (mount, captions and network were checked)`;
  if (!C.media.some((m) => m === '/assets/concord2-tour.mp4 206') || !C.media.includes('/assets/concord2-tour.vtt 200') || !C.media.includes('/assets/console-concord2-poster.jpg 200')) issues.push(`Concord2 demo media not served (want MP4 206, VTT 200, poster 200): ${JSON.stringify(C.media)}`);
  if (errors.length) issues.push(`Concord2 demo console errors: ${errors.join(' | ')}`);
  // Review shot of the playing console (real Chrome decodes the frame), captured at the 65 s "One request, a whole feature." scene.
  // A fresh load first, so the era fader and LCD show the default 2026 state, not the fader leave test above.
  await page.goto(BASE + '?palette=champagne&theme=dark', { waitUntil: 'networkidle' });
  await openConsole();
  await page.$eval('#panel video', (v) => new Promise((r) => { v.addEventListener('seeked', r, { once: true }); v.currentTime = 66; }));
  await page.waitForTimeout(1500);
  await page.evaluate(() => { window.scrollTo(0, 0); document.activeElement && document.activeElement.blur(); });
  await page.screenshot({ path: path.join(OUT, 'hero-v37-concord-playing-1440.png') });
  await ctx.close();
  if (tb !== browser) await tb.close();
}

// ---------- 4. transfer size (first load, uncompressed bytes from the loopback server) ----------
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const sizes = [];
  page.on('response', async (r) => { try { const b = await r.body(); sizes.push([r.url().replace(BASE, '/'), b.length]); } catch { /* redirects */ } });
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(500);
  // Every response body counts. No filter, no exclusion.
  const total = sizes.reduce((n, s) => n + s[1], 0);
  out.transfer = { requests: sizes.length, bytes: total, kb: +(total / 1024).toFixed(1), budgetKb: COLD_LOAD_BUDGET_KB, rigCounted: sizes.some(([u]) => /^\/assets\/rig-/.test(u)), files: sizes.map(([u, b]) => `${u} ${(b / 1024).toFixed(1)}KB`) };
  if (total / 1024 > COLD_LOAD_BUDGET_KB) issues.push(`cold load ${out.transfer.kb} KB exceeds the ${COLD_LOAD_BUDGET_KB} KB budget`);
  // v3.2: the tours and console screenshots cost 0 bytes until clicked (network log and the page's own resource timing).
  // v3.7: the one exception is the Concord2 poster, the default console's visible stage, which must load (and count) on cold load.
  const perf = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name).filter((u) => /\.(mp4|vtt)(\?|$)|\/assets\/console-(?!concord2-poster\.jpg)/.test(u)));
  const early = sizes.filter(([u]) => /\.(mp4|vtt)$|^\/assets\/console-(?!concord2-poster\.jpg)/.test(u)).map(([u]) => u);
  out.transfer.onClickMediaOnLoad = early.length + perf.length;
  out.transfer.concordDemoBytesOnLoad = sizes.filter(([u]) => /concord2-tour/.test(u)).reduce((n, s) => n + s[1], 0);
  out.transfer.concordPosterBytesOnLoad = sizes.filter(([u]) => u === '/assets/console-concord2-poster.jpg').reduce((n, s) => n + s[1], 0);
  if (out.transfer.concordDemoBytesOnLoad) issues.push(`Concord2 demo video or captions loaded with the page: ${out.transfer.concordDemoBytesOnLoad} bytes`);
  if (!out.transfer.concordPosterBytesOnLoad) issues.push('the Concord2 poster (default console stage) was not fetched and counted on cold load');
  if (early.length || perf.length) issues.push(`on-click media loaded with the page: ${[...early, ...perf].join(', ')}`);
  await ctx.close();
}

// ---------- 4b. case study /work/merge-gates/ (and its Markdown view) ----------
// 7 widths x 2 modes x 5 palettes (70 views): 200, requested palette and theme applied, zero console/page errors,
// zero horizontal overflow, text contrast on the composited background, no clipped text, tap targets (44px at
// <= 768px, 24px above; inline prose links excepted), self-hosted fonts loaded, 6 sections + 6 contents links,
// both evidence screenshots decoded (naturalWidth > 0), 4 Copy buttons, zero layout shift after load.
// Then at 1440 dark and 390 light: the theme toggle persists ks-theme across a reload, and Copy (mouse and keyboard)
// puts the exact command on the clipboard and announces it in #cs-status.
{
  const CS = out.caseStudy = { views: 0, maxOverflow: 0, minContrast: 99, maxCls: 0, interactions: {} };
  const csSpec = validateSpec(JSON.parse(readFileSync(path.join(ROOT, 'src', 'work', 'merge-gates.json'), 'utf8')), { validAssets: new Set(['/assets/proof-pr-gate.jpg', '/assets/proof-ui-gate.jpg']) });
  const wantFaces = ['Newsreader 600 normal', 'Public Sans 400 normal', 'Public Sans 600 normal', 'JetBrains Mono 400 normal', 'JetBrains Mono 500 normal'];
  for (const [w, h] of WIDTHS) for (const theme of ['dark', 'light']) for (const pal of PALS) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 430, hasTouch: w <= 430, reducedMotion: 'reduce' });
    const page = await ctx.newPage(); const errs = []; const minTap = w <= 768 ? 44 : 24;
    page.on('console', (m) => m.type() === 'error' && errs.push(m.text())); page.on('pageerror', (e) => errs.push(e.message));
    page.on('request', (r) => { const u = r.url(); if (!u.startsWith(BASE) && !u.startsWith('data:')) thirdParty.add(u); });
    await page.addInitScript(() => { window.__cls = 0; window.__clsSrc = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) { window.__cls += e.value; window.__clsSrc.push(...e.sources.map((x) => `${x.node ? (x.node.className || x.node.nodeName) : '?'} y${Math.round(x.previousRect.y)}->${Math.round(x.currentRect.y)} h${Math.round(x.previousRect.height)}->${Math.round(x.currentRect.height)} @${Math.round(e.startTime)}ms`)); } }).observe({ type: 'layout-shift', buffered: true }); });
    const r = await page.goto(BASE + `work/merge-gates/?palette=${pal}&theme=${theme}`, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    const a = await page.evaluate(AUDIT, minTap);
    const k = await page.evaluate(async (minTap) => {
      const imgs = [...document.querySelectorAll('.cs-evidence img')];
      await Promise.all(imgs.map((i) => i.decode().catch(() => {})));
      const vis = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
      const ctrls = [...document.querySelectorAll('a[href], button, pre[tabindex]')].filter((el) => vis(el) && !el.matches('pre') && !el.closest('.skip, .cs-text p, .cs-text li, .cs-foot p, figcaption'));
      const small = ctrls.filter((el) => { const b = el.getBoundingClientRect(); return b.height < minTap - 0.5 || b.width < minTap - 0.5; }).map((el) => el.textContent.trim().slice(0, 30));
      const over = [...document.querySelectorAll('body *')].filter((el) => { const b = el.getBoundingClientRect(); return b.width && (b.right > innerWidth + 0.5 || b.left < -0.5) && !el.closest('pre, .sr-only, .skip'); }).map((el) => el.className || el.tagName).slice(0, 4);
      return { over: document.documentElement.scrollWidth - innerWidth, outside: over, sections: document.querySelectorAll('.cs-text section').length, toc: document.querySelectorAll('.cs-toc a').length,
        tocMin: Math.min(...[...document.querySelectorAll('.cs-toc a')].map((e) => e.getBoundingClientRect().height)), small,
        imgs: imgs.map((i) => ({ src: i.getAttribute('src'), w: i.naturalWidth })), copies: document.querySelectorAll('[data-cs-copy]').length,
        copyMin: Math.min(...[...document.querySelectorAll('.cs-copy')].map((e) => e.getBoundingClientRect().height)),
        preScroll: [...document.querySelectorAll('.cs-code pre')].map((p) => getComputedStyle(p).overflowX),
        md: document.querySelector('link[rel=alternate][type="text/markdown"]')?.getAttribute('href'), home: document.querySelector('.cs-home')?.getAttribute('href'),
        status: document.querySelector('#cs-status[role="status"]') ? 'ok' : 'missing', cls: +window.__cls.toFixed(4), clsSrc: window.__clsSrc.slice(0, 4),
        faces: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family.replace(/"/g, '')} ${f.weight} ${f.style}`),
        palette: document.documentElement.dataset.palette, theme: document.documentElement.dataset.theme };
    }, minTap);
    const bad = [];
    if (r.status() !== 200 || errs.length) bad.push(`status ${r.status()} errors ${JSON.stringify(errs)}`);
    if (k.over > 0 || a.overflow > 0 || k.outside.length) bad.push(`overflow ${Math.max(k.over, a.overflow)}px ${JSON.stringify(k.outside)}`);
    if (a.fails.length) bad.push(`contrast ${JSON.stringify(a.fails.slice(0, 4))}`);
    if (a.tiny.length) bad.push(`tiny or thin text ${JSON.stringify(a.tiny.slice(0, 4))}`);
    if (a.clipped.length) bad.push(`clipped text ${JSON.stringify(a.clipped.slice(0, 4))}`);
    if (k.small.length || k.tocMin < minTap - 0.5 || k.copyMin < minTap - 0.5) bad.push(`tap targets under ${minTap}px ${JSON.stringify({ small: k.small, tocMin: k.tocMin, copyMin: k.copyMin })}`);
    if (!wantFaces.every((f) => k.faces.includes(f))) bad.push(`self-hosted fonts not loaded: ${JSON.stringify(k.faces)}`);
    if (k.palette !== pal || k.theme !== theme) bad.push(`palette/theme not applied: wanted ${pal}/${theme}, got ${k.palette}/${k.theme}`);
    if (k.cls > 0) bad.push(`layout shift ${k.cls} ${JSON.stringify(k.clsSrc)}`);
    if (k.sections !== 6 || k.toc !== 6 || k.copies !== 4 || k.imgs.length !== 2 || !k.imgs.every((i) => i.w > 0) || !k.preScroll.every((o) => o === 'auto') || k.md !== '/work/merge-gates.md' || k.home !== '/#work' || k.status !== 'ok') bad.push(JSON.stringify({ ...k, faces: undefined }));
    if (bad.length) issues.push(`case study /work/merge-gates/ at ${w}x${h} ${theme} ${pal}: ${bad.join('; ')}`);
    CS.views++; CS.maxOverflow = Math.max(CS.maxOverflow, k.over); CS.minContrast = Math.min(CS.minContrast, a.min); CS.maxCls = Math.max(CS.maxCls, k.cls);
    await ctx.close();
  }
  for (const [w, h, theme] of [[1440, 900, 'dark'], [390, 844, 'light']]) {
    const where = `case study interactions ${w}x${h} ${theme}`;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 430, hasTouch: w <= 430 });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE.replace(/\/$/, '') });
    const page = await ctx.newPage(); const errs = [];
    page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
    await page.goto(BASE + `work/merge-gates/?palette=champagne&theme=${theme}`, { waitUntil: 'networkidle' });
    // Theme: the toggle flips data-theme, saves ks-theme, and the saved choice wins on a plain reload (no query).
    const other = theme === 'dark' ? 'light' : 'dark';
    await page.click('[data-mode]');
    const t1 = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, saved: localStorage.getItem('ks-theme'), label: document.querySelector('[data-mode]').textContent }));
    await page.goto(BASE + 'work/merge-gates/', { waitUntil: 'networkidle' });
    const t2 = await page.evaluate(() => document.documentElement.dataset.theme);
    if (t1.theme !== other || t1.saved !== other || t2 !== other || t1.label !== `Switch to ${theme}`) issues.push(`${where}: theme toggle did not persist ${JSON.stringify({ t1, t2 })}`);
    // Copy: mouse on the first block, keyboard (focus + Enter) on the last; clipboard must equal the code text exactly.
    const copies = [];
    for (const [i, how] of [[0, 'click'], [3, 'keyboard']]) {
      const btn = page.locator('[data-cs-copy]').nth(i);
      await btn.scrollIntoViewIfNeeded();
      if (how === 'click') await btn.click(); else { await btn.focus(); await page.keyboard.press('Enter'); }
      await page.waitForFunction((n) => document.querySelectorAll('[data-cs-copy]')[n].textContent !== 'Copy', i, { timeout: 3000 }).catch(() => {});
      const c = await page.evaluate(async (n) => {
        const b = document.querySelectorAll('[data-cs-copy]')[n], code = document.getElementById(b.getAttribute('data-cs-copy')).textContent;
        let clip = null; try { clip = (await navigator.clipboard.readText()).replace(/\r\n/g, '\n'); } catch (e) { clip = 'unreadable: ' + e.message; }
        return { button: b.textContent, status: document.getElementById('cs-status').textContent, same: clip === code, label: document.getElementById(b.getAttribute('aria-describedby')).textContent };
      }, i);
      copies.push({ how, ...c });
      if (c.button !== 'Copied' || !c.same || c.status !== `Copied: ${c.label}`) issues.push(`${where}: Copy (${how}) failed ${JSON.stringify(c)}`);
    }
    // Late clipboard refusal: hold writeText, let the reader move focus to the contents link, then reject. The fallback
    // must leave focus where the reader put it, not pull it back to the Copy button.
    const late = await page.evaluate(async () => {
      let reject; const clip = navigator.clipboard;
      clip.writeText = () => new Promise((_, r) => { reject = r; });
      const b = document.querySelectorAll('[data-cs-copy]')[1]; b.focus(); b.click();
      const target = document.querySelector('.cs-toc a'); target.focus({ preventScroll: true });
      reject(new Error('refused late'));
      await new Promise((r) => setTimeout(r, 50));
      delete clip.writeText;
      return { kept: document.activeElement === target, active: (document.activeElement?.textContent || '').trim().slice(0, 40), button: b.textContent };
    });
    if (!late.kept || late.button === 'Copy') issues.push(`${where}: a late clipboard refusal moved focus or never settled ${JSON.stringify(late)}`);
    const expected = csSpec.sections.find((s) => s.id === 'run-both').blocks.filter((b) => b.type === 'code').map((b) => b.code);
    const shown = await page.$$eval('.cs-code code', (els) => els.map((e) => e.textContent));
    if (JSON.stringify(shown) !== JSON.stringify(expected)) issues.push(`${where}: code blocks differ from the spec`);
    if (errs.length) issues.push(`${where}: errors ${JSON.stringify(errs)}`);
    CS.interactions[`${w}-${theme}`] = { theme: `${theme} -> ${t1.theme}, saved ${t1.saved}, after reload ${t2}`, copies: copies.map((c) => `${c.how}:${c.button}:${c.same ? 'exact' : 'MISMATCH'}`), lateRefusal: `${late.button}, focus ${late.kept ? 'kept on' : 'MOVED from'} the contents link` };
    await ctx.close();
  }
  {
    // Markdown view: 200, text/markdown UTF-8, zero HTML tags, byte-identical to dist/ and to a fresh render of the spec.
    const ctx = await browser.newContext(); const page = await ctx.newPage();
    const res = await page.request.get(BASE + 'work/merge-gates.md');
    const body = await res.text(), type = res.headers()['content-type'];
    const built = readFileSync(path.join(DIST, 'work', 'merge-gates.md'), 'utf8');
    const site = JSON.parse(readFileSync(path.join(ROOT, 'data', 'profile.public.json'), 'utf8')).site;
    const fresh = renderMarkdown(csSpec, { siteUrl: site.url });
    const tags = (body.match(/(?<!\\)<\/?[a-z][^>]*>/gi) || []).length;
    if (res.status() !== 200 || type !== 'text/markdown; charset=utf-8' || tags || body !== built || body !== fresh || /\r|\u2014/.test(body)) issues.push(`work/merge-gates.md wrong: ${JSON.stringify({ status: res.status(), type, tags, matchesBuilt: body === built, matchesSpec: body === fresh })}`);
    CS.md = { status: res.status(), type, tags, matchesBuilt: body === built, matchesSpec: body === fresh, bytes: Buffer.byteLength(body) };
    // Home page: the ui-gate and pr-proof-gate cards link to the case study and keep their proof link on the repo.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(BASE, { waitUntil: 'networkidle' });
    CS.homeLinks = await page.evaluate(() => [...document.querySelectorAll('.tool')].map((c) => ({ name: c.querySelector('h3 > span').textContent, link: c.querySelector('.tool-links a[href="/work/merge-gates/"]')?.textContent.trim() || null })).filter((c) => c.link));
    if (CS.homeLinks.map((c) => c.name).sort().join() !== 'pr-proof-gate,ui-gate' || !CS.homeLinks.every((c) => c.link === 'Case study')) issues.push(`home ui-gate/pr-proof-gate cards should link to /work/merge-gates/: ${JSON.stringify(CS.homeLinks)}`);
    await ctx.close();
  }
}

// ---------- 4g. field notes /notes/<slug>/ and their Markdown views (B4-notes) ----------
// 7 widths x 2 modes x 5 palettes per note (140 views): the same view checks as the case studies, plus every bar's
// fill width and printed value equal the spec, the home link goes to /#notes, and the Markdown view is byte-identical
// to dist/ and to a fresh render of the spec.
{
  const NT = out.notes = {};
  const site = JSON.parse(readFileSync(path.join(ROOT, 'data', 'profile.public.json'), 'utf8')).site;
  const wantFaces = ['Newsreader 600 normal', 'Public Sans 400 normal', 'Public Sans 600 normal', 'JetBrains Mono 400 normal'];
  for (const slug of ['crew-run-length', 'cross-provider-review']) {
    const spec = validateSpec(JSON.parse(readFileSync(path.join(ROOT, 'src', 'notes', `${slug}.json`), 'utf8')), { validAssets: new Set() });
    const wantBars = spec.sections.flatMap((s) => s.blocks).filter((b) => b.type === 'bars').flatMap((b) => b.rows.map((r) => ({ v: pctText(r.value), w: r.value })));
    const N = NT[slug] = { views: 0, maxOverflow: 0, minContrast: 99, maxCls: 0 };
    for (const [w, h] of WIDTHS) for (const theme of ['dark', 'light']) for (const pal of PALS) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 430, hasTouch: w <= 430, reducedMotion: 'reduce' });
      const page = await ctx.newPage(); const errs = []; const minTap = w <= 768 ? 44 : 24;
      page.on('console', (m) => m.type() === 'error' && errs.push(m.text())); page.on('pageerror', (e) => errs.push(e.message));
      page.on('request', (r) => { const u = r.url(); if (!u.startsWith(BASE) && !u.startsWith('data:')) thirdParty.add(u); });
      await page.addInitScript(() => { window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); });
      const r = await page.goto(BASE + `notes/${slug}/?palette=${pal}&theme=${theme}`, { waitUntil: 'networkidle' });
      await page.evaluate(() => document.fonts.ready);
      const a = await page.evaluate(AUDIT, minTap);
      const k = await page.evaluate((minTap) => {
        const vis = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
        const ctrls = [...document.querySelectorAll('a[href], button')].filter((el) => vis(el) && !el.closest('.skip, .cs-text p, .cs-text li, .cs-foot p, figcaption'));
        const small = ctrls.filter((el) => { const b = el.getBoundingClientRect(); return b.height < minTap - 0.5 || b.width < minTap - 0.5; }).map((el) => el.textContent.trim().slice(0, 30));
        const over = [...document.querySelectorAll('body *')].filter((el) => { const b = el.getBoundingClientRect(); return b.width && (b.right > innerWidth + 0.5 || b.left < -0.5) && !el.closest('pre, .sr-only, .skip'); }).map((el) => el.className || el.tagName).slice(0, 4);
        const bars = [...document.querySelectorAll('.cs-bars li')].map((li) => {
          const t = li.querySelector('.cs-bar-track').getBoundingClientRect(), f = li.querySelector('.cs-bar-fill').getBoundingClientRect();
          return { v: li.querySelector('.cs-bar-v').textContent, ratio: t.width ? (f.width / (t.width - 2)) * 100 : -1, track: t.width - 2 };
        });
        return { over: document.documentElement.scrollWidth - innerWidth, outside: over, small, sections: document.querySelectorAll('.cs-text section').length, toc: document.querySelectorAll('.cs-toc a').length,
          bars, md: document.querySelector('link[rel=alternate][type="text/markdown"]')?.getAttribute('href'), home: document.querySelector('.cs-home')?.getAttribute('href'),
          cls: +window.__cls.toFixed(4), faces: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family.replace(/"/g, '')} ${f.weight} ${f.style}`),
          palette: document.documentElement.dataset.palette, theme: document.documentElement.dataset.theme };
      }, minTap);
      const bad = [];
      if (r.status() !== 200 || errs.length) bad.push(`status ${r.status()} errors ${JSON.stringify(errs)}`);
      if (k.over > 0 || a.overflow > 0 || k.outside.length) bad.push(`overflow ${Math.max(k.over, a.overflow)}px ${JSON.stringify(k.outside)}`);
      if (a.fails.length) bad.push(`contrast ${JSON.stringify(a.fails.slice(0, 4))}`);
      if (a.tiny.length) bad.push(`tiny or thin text ${JSON.stringify(a.tiny.slice(0, 4))}`);
      if (a.clipped.length) bad.push(`clipped text ${JSON.stringify(a.clipped.slice(0, 4))}`);
      if (k.small.length) bad.push(`tap targets under ${minTap}px ${JSON.stringify(k.small)}`);
      if (!wantFaces.every((f) => k.faces.includes(f))) bad.push(`self-hosted fonts not loaded: ${JSON.stringify(k.faces)}`);
      if (k.palette !== pal || k.theme !== theme) bad.push(`palette/theme not applied: wanted ${pal}/${theme}, got ${k.palette}/${k.theme}`);
      if (k.cls > 0) bad.push(`layout shift ${k.cls}`);
      if (k.sections !== spec.sections.length || k.toc !== spec.sections.length || k.md !== `/notes/${slug}.md` || k.home !== '/#notes') bad.push(JSON.stringify({ sections: k.sections, toc: k.toc, md: k.md, home: k.home }));
      // Bar fill is a percentage of the track's inner width (track has a 1px border each side). Tolerance: half a point, or
      // one pixel of track on a narrow screen, whichever is larger. The printed value is checked exactly above.
      if (k.bars.length !== wantBars.length || k.bars.some((b, i) => b.v !== wantBars[i].v || Math.abs(b.ratio - wantBars[i].w) > Math.max(0.5, 100 / Math.max(1, b.track)))) bad.push(`bars differ from the spec ${JSON.stringify(k.bars)}`);
      if (bad.length) issues.push(`field note /notes/${slug}/ at ${w}x${h} ${theme} ${pal}: ${bad.join('; ')}`);
      N.views++; N.maxOverflow = Math.max(N.maxOverflow, k.over); N.minContrast = Math.min(N.minContrast, a.min); N.maxCls = Math.max(N.maxCls, k.cls);
      await ctx.close();
    }
    const ctx = await browser.newContext(); const page = await ctx.newPage();
    const res = await page.request.get(BASE + `notes/${slug}.md`);
    const body = await res.text(), type = res.headers()['content-type'];
    const built = readFileSync(path.join(DIST, 'notes', `${slug}.md`), 'utf8');
    const fresh = renderMarkdown(spec, { siteUrl: site.url, base: 'notes' });
    const tags = (body.match(/(?<!\\)<\/?[a-z][^>]*>/gi) || []).length;
    if (res.status() !== 200 || type !== 'text/markdown; charset=utf-8' || tags || body !== built || body !== fresh || /\r|\u2014/.test(body)) issues.push(`notes/${slug}.md wrong: ${JSON.stringify({ status: res.status(), type, tags, matchesBuilt: body === built, matchesSpec: body === fresh })}`);
    N.md = { status: res.status(), type, tags, matchesBuilt: body === built, matchesSpec: body === fresh, bytes: Buffer.byteLength(body) };
    await ctx.close();
  }
}

// ---------- 4c + 4d. click-to-play case studies: /work/concord2/ (build-time metric) and /work/leaguemanage/ (commercial tour) ----------
// Same 70-view sweep as 4b (status, palette/theme, errors, overflow, contrast, clipped text, tap targets, fonts, CLS),
// plus: 7 sections + 7 contents links, the poster decoded and fitted per case study (Concord2's 16:9 poster keeps the
// baseline object-fit: cover and fills the 16:9 frame exactly; LeagueManage's wider poster shows whole with object-fit:
// contain on #0E0E0D), zero MP4/VTT requests before Play, and the Concord2 metric sentence from profile.public.json in the
// lead and the result (zero times on LeagueManage). Then Play swaps in a <video> with the MP4 source and an English
// captions track, removes the button, focuses the video, plays past 0.25s, loads every cue in the shipped VTT and reports
// the profile's duration. The .md is byte-identical to dist/ and to a fresh render, and the home card links to the case study.
const PROFILE = JSON.parse(readFileSync(path.join(ROOT, 'data', 'profile.public.json'), 'utf8'));
const LM = PROFILE.commercial.find((c) => c.id === 'league-manage');
const vttCues = (rel) => (readFileSync(path.join(DIST, ...rel.split('/').filter(Boolean)), 'utf8').match(/-->/g) || []).length;
for (const cfg of [
  { key: 'concord2', slug: 'concord2', vars: { concordMetric: PROFILE.employerProduct.metric }, poster: '/' + PROFILE.employerProduct.video.poster,
    mp4: '/' + PROFILE.employerProduct.video.src, vtt: '/' + PROFILE.employerProduct.video.captions, seconds: PROFILE.employerProduct.video.seconds, metric: 2,
    fit: { fit: 'cover', bg: 'rgba(0, 0, 0, 0)' },
    home: '/#concord2', homeSel: '#concord2 .concord-acts a[href="/work/concord2/"]', homeName: 'Concord2 card',
    faces: ['Newsreader 600 normal', 'Public Sans 400 normal', 'Public Sans 600 normal'] },
  { key: 'leaguemanage', slug: 'leaguemanage', vars: {}, poster: '/' + LM.proof.src, mp4: '/' + LM.video.src, vtt: '/' + LM.video.captions, seconds: LM.video.seconds, metric: 0,
    fit: { fit: 'contain', bg: 'rgb(14, 14, 13)' },
    home: '/#league-manage', homeSel: '#league-manage .lm-links > a:first-child[href="/work/leaguemanage/"]', homeName: '#league-manage spotlight (first action)',
    faces: ['Newsreader 600 normal', 'Public Sans 400 normal', 'Public Sans 600 normal', 'JetBrains Mono 400 normal'] },
]) {
  const C2 = out[cfg.key] = { views: 0, maxOverflow: 0, minContrast: 99, maxCls: 0, interactions: {} };
  const c2Spec = validateSpec(parseSpec(readFileSync(path.join(ROOT, 'src', 'work', `${cfg.slug}.json`), 'utf8'), cfg.vars),
    { validAssets: new Set([cfg.poster]), validMedia: new Set([cfg.mp4, cfg.vtt]) });
  const vid = c2Spec.sections.flatMap((x) => x.blocks).find((b) => b.type === 'video');
  if (!vid || vid.poster !== cfg.poster || vid.src !== cfg.mp4 || vid.captions !== cfg.vtt || vid.seconds !== cfg.seconds) issues.push(`${cfg.slug} spec video block does not match the profile media: ${JSON.stringify(vid)}`);
  const wantCues = vttCues(cfg.vtt);
  if (cfg.slug === 'leaguemanage' && wantCues !== 13) issues.push(`leaguemanage-tour.vtt should ship 13 cues, has ${wantCues}`);
  const wantFaces = cfg.faces;
  for (const [w, h] of WIDTHS) for (const theme of ['dark', 'light']) for (const pal of PALS) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 430, hasTouch: w <= 430, reducedMotion: 'reduce' });
    const page = await ctx.newPage(); const errs = []; const media = []; const minTap = w <= 768 ? 44 : 24;
    page.on('console', (m) => m.type() === 'error' && errs.push(m.text())); page.on('pageerror', (e) => errs.push(e.message));
    page.on('request', (r) => { const u = r.url(); if (/\.(mp4|vtt)(\?|$)/.test(u)) media.push(u); if (!u.startsWith(BASE) && !u.startsWith('data:')) thirdParty.add(u); });
    await page.addInitScript(() => { window.__cls = 0; window.__clsSrc = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) { window.__cls += e.value; window.__clsSrc.push(...e.sources.map((x) => `${x.node ? (x.node.className || x.node.nodeName) : '?'} y${Math.round(x.previousRect.y)}->${Math.round(x.currentRect.y)} @${Math.round(e.startTime)}ms`)); } }).observe({ type: 'layout-shift', buffered: true }); });
    const r = await page.goto(BASE + `work/${cfg.slug}/?palette=${pal}&theme=${theme}`, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    const a = await page.evaluate(AUDIT, minTap);
    const k = await page.evaluate(async (minTap) => {
      const imgs = [...document.querySelectorAll('.cs-demo img')];
      await Promise.all(imgs.map((i) => i.decode().catch(() => {})));
      const vis = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
      const ctrls = [...document.querySelectorAll('a[href], button')].filter((el) => vis(el) && !el.closest('.skip, .cs-text p, .cs-text li, .cs-foot p, figcaption'));
      const small = ctrls.filter((el) => { const b = el.getBoundingClientRect(); return b.height < minTap - 0.5 || b.width < minTap - 0.5; }).map((el) => el.textContent.trim().slice(0, 30));
      const over = [...document.querySelectorAll('body *')].filter((el) => { const b = el.getBoundingClientRect(); return b.width && (b.right > innerWidth + 0.5 || b.left < -0.5) && !el.closest('.sr-only, .skip'); }).map((el) => el.className || el.tagName).slice(0, 4);
      const play = document.querySelector('[data-cs-play]');
      // Frame ratio from its content box (inside the 1px border), the box the poster is laid out in.
      const frame = document.querySelector('.cs-demo-frame');
      const fit = imgs[0] && frame && { fit: getComputedStyle(imgs[0]).objectFit, bg: getComputedStyle(imgs[0]).backgroundColor, natural: +(imgs[0].naturalWidth / imgs[0].naturalHeight).toFixed(4), frame: +(frame.clientWidth / frame.clientHeight).toFixed(4) };
      return { fit, over: document.documentElement.scrollWidth - innerWidth, outside: over, sections: document.querySelectorAll('.cs-text section').length, toc: document.querySelectorAll('.cs-toc a').length,
        tocMin: Math.min(...[...document.querySelectorAll('.cs-toc a')].map((e) => e.getBoundingClientRect().height)), small,
        imgs: imgs.map((i) => ({ src: i.getAttribute('src'), w: i.naturalWidth })), play: play ? Math.round(play.getBoundingClientRect().height) : 0, videos: document.querySelectorAll('video').length,
        metric: (document.body.innerText.match(/more than [\d,]+ Marketplace downloads as of [A-Z][a-z]+ \d{4}/g) || []).length,
        md: document.querySelector('link[rel=alternate][type="text/markdown"]')?.getAttribute('href'), home: document.querySelector('.cs-home')?.getAttribute('href'),
        cls: +window.__cls.toFixed(4), clsSrc: window.__clsSrc.slice(0, 4),
        faces: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family.replace(/"/g, '')} ${f.weight} ${f.style}`),
        palette: document.documentElement.dataset.palette, theme: document.documentElement.dataset.theme };
    }, minTap);
    const bad = [];
    if (r.status() !== 200 || errs.length) bad.push(`status ${r.status()} errors ${JSON.stringify(errs)}`);
    if (k.over > 0 || a.overflow > 0 || k.outside.length) bad.push(`overflow ${Math.max(k.over, a.overflow)}px ${JSON.stringify(k.outside)}`);
    if (a.fails.length) bad.push(`contrast ${JSON.stringify(a.fails.slice(0, 4))}`);
    if (a.tiny.length) bad.push(`tiny or thin text ${JSON.stringify(a.tiny.slice(0, 4))}`);
    if (a.clipped.length) bad.push(`clipped text ${JSON.stringify(a.clipped.slice(0, 4))}`);
    if (k.small.length || k.tocMin < minTap - 0.5 || k.play < minTap - 0.5) bad.push(`tap targets under ${minTap}px ${JSON.stringify({ small: k.small, tocMin: k.tocMin, play: k.play })}`);
    if (!wantFaces.every((f) => k.faces.includes(f))) bad.push(`self-hosted fonts not loaded: ${JSON.stringify(k.faces)}`);
    if (k.palette !== pal || k.theme !== theme) bad.push(`palette/theme not applied: wanted ${pal}/${theme}, got ${k.palette}/${k.theme}`);
    if (k.cls > 0) bad.push(`layout shift ${k.cls} ${JSON.stringify(k.clsSrc)}`);
    if (media.length || k.videos) bad.push(`video or captions loaded before Play: ${JSON.stringify(media)}`);
    if (k.sections !== 7 || k.toc !== 7 || k.imgs.length !== 1 || !k.imgs.every((i) => i.w > 0) || k.imgs[0].src !== cfg.poster || k.metric !== cfg.metric || k.md !== `/work/${cfg.slug}.md` || k.home !== cfg.home) bad.push(JSON.stringify({ ...k, faces: undefined }));
    // The poster shows whole on the media-black letterbox; a poster with the frame's own 16:9 ratio needs no letterbox at all.
    if (!k.fit || k.fit.fit !== cfg.fit.fit || k.fit.bg !== cfg.fit.bg || (Math.abs(k.fit.natural - 16 / 9) < 0.01 && Math.abs(k.fit.frame - k.fit.natural) > 0.02)) bad.push(`poster fit ${JSON.stringify(k.fit)}, wanted ${JSON.stringify(cfg.fit)}`);
    if (bad.length) issues.push(`case study /work/${cfg.slug}/ at ${w}x${h} ${theme} ${pal}: ${bad.join('; ')}`);
    C2.views++; C2.maxOverflow = Math.max(C2.maxOverflow, k.over); C2.minContrast = Math.min(C2.minContrast, a.min); C2.maxCls = Math.max(C2.maxCls, k.cls);
    await ctx.close();
  }
  for (const [w, h, theme] of [[1440, 900, 'dark'], [390, 844, 'light']]) {
    const where = `${cfg.slug} interactions ${w}x${h} ${theme}`;
    // Reduced motion turns off the page's smooth scrolling, so the sweep below really reaches every position.
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 430, hasTouch: w <= 430, reducedMotion: 'reduce' });
    const page = await ctx.newPage(); const errs = []; const media = [];
    page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
    page.on('request', (r) => { if (/\.(mp4|vtt)(\?|$)/.test(r.url())) media.push(new URL(r.url()).pathname); });
    await page.goto(BASE + `work/${cfg.slug}/?palette=champagne&theme=${theme}`, { waitUntil: 'networkidle' });
    // Scroll the whole page (top to bottom and back) and then to the button, and count media requests only after all of
    // that, immediately before Play, so lazy or scroll-triggered fetches cannot hide in the pre-Play window.
    const sweep = await page.evaluate(async () => {
      const go = (y) => { scrollTo({ top: y, behavior: 'instant' }); return new Promise((r) => requestAnimationFrame(() => setTimeout(r, 40))); };
      let maxY = 0;
      for (let y = 0; y <= document.documentElement.scrollHeight; y += innerHeight / 2) { await go(y); maxY = Math.max(maxY, scrollY); }
      await go(0);
      return { maxY, bottom: document.documentElement.scrollHeight - innerHeight };
    });
    if (sweep.maxY < sweep.bottom - 1) issues.push(`${where}: pre-Play sweep did not reach the bottom ${JSON.stringify(sweep)}`);
    const btn = page.locator('[data-cs-play]');
    await btn.evaluate((b) => b.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.waitForTimeout(500);
    await page.waitForLoadState('networkidle');
    const before = media.length;
    if (w <= 430) await btn.tap(); else await btn.click();
    await page.waitForSelector('.cs-demo-frame video', { timeout: 3000 }).catch(() => {});
    // Real playback, not just markup: media time must advance past 0.25s and the captions track must load its cues.
    await page.waitForFunction(() => { const vid = document.querySelector('.cs-demo-frame video'); return vid && vid.currentTime > 0.25 && vid.textTracks[0]?.cues?.length > 0; }, null, { timeout: 8000 }).catch(() => {});
    const v = await page.evaluate(() => {
      const vid = document.querySelector('.cs-demo-frame video');
      return vid ? { source: vid.querySelector('source')?.getAttribute('src'), track: vid.querySelector('track')?.getAttribute('src'), kind: vid.querySelector('track')?.kind, srclang: vid.querySelector('track')?.srclang,
        controls: vid.controls, focused: document.activeElement === vid, label: vid.getAttribute('aria-label'), button: !!document.querySelector('[data-cs-play]'),
        time: vid.currentTime, paused: vid.paused, error: vid.error ? vid.error.code : null, cues: vid.textTracks[0]?.cues?.length || 0, duration: Math.round(vid.duration) } : null;
    });
    await page.evaluate(() => document.querySelector('.cs-demo-frame video')?.pause());
    if (before || !v || v.source !== cfg.mp4 || v.track !== cfg.vtt || v.kind !== 'captions' || v.srclang !== 'en' || !v.controls || !v.focused || v.button || v.label !== `${vid.label}, with audio and English captions` || !(v.time > 0.25) || v.error !== null || v.cues !== wantCues || v.duration !== cfg.seconds
      || !media.includes(cfg.mp4) || !media.includes(cfg.vtt))
      issues.push(`${where}: click-to-play failed ${JSON.stringify({ before, v, media })}`);
    if (errs.filter((e) => !/play\(\)|NotAllowedError|AbortError/.test(e)).length) issues.push(`${where}: errors ${JSON.stringify(errs)}`);
    C2.interactions[`${w}-${theme}`] = { requestsBeforePlay: before, afterPlay: [...new Set(media)], video: v, wantCues };
    await ctx.close();
  }
  {
    const ctx = await browser.newContext(); const page = await ctx.newPage();
    const res = await page.request.get(BASE + `work/${cfg.slug}.md`);
    const body = await res.text(), type = res.headers()['content-type'];
    const built = readFileSync(path.join(DIST, 'work', `${cfg.slug}.md`), 'utf8');
    const site = JSON.parse(readFileSync(path.join(ROOT, 'data', 'profile.public.json'), 'utf8')).site;
    const fresh = renderMarkdown(c2Spec, { siteUrl: site.url });
    const tags = (body.match(/(?<!\\)<\/?[a-z][^>]*>/gi) || []).length;
    if (res.status() !== 200 || type !== 'text/markdown; charset=utf-8' || tags || body !== built || body !== fresh || /\r|\u2014/.test(body)) issues.push(`work/${cfg.slug}.md wrong: ${JSON.stringify({ status: res.status(), type, tags, matchesBuilt: body === built, matchesSpec: body === fresh })}`);
    C2.md = { status: res.status(), type, tags, matchesBuilt: body === built, matchesSpec: body === fresh, bytes: Buffer.byteLength(body) };
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(BASE, { waitUntil: 'networkidle' });
    C2.homeLink = await page.evaluate((sel) => document.querySelector(sel)?.textContent.trim() || null, cfg.homeSel);
    if (C2.homeLink !== 'Case study') issues.push(`home ${cfg.homeName} should link to /work/${cfg.slug}/: ${JSON.stringify(C2.homeLink)}`);
    await ctx.close();
  }
}

// ---------- 4e. /lab/build-trace/ ----------
{
  const bt = out.buildTrace = {};
  const HONESTY = 'These spans, statuses, commits, and findings are copied from the redacted build ledger. The layout is a visualization of that file. No agents are running on this page.';
  for (const [w, h, theme] of [[1440, 900, 'dark'], [390, 844, 'light']]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 430, hasTouch: w <= 430, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    const errs = [];
    let ledgerRes = null;
    page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    page.on('pageerror', (e) => errs.push(String(e)));
    page.on('request', (r) => { const u = r.url(); if (!u.startsWith(BASE) && !u.startsWith('data:')) thirdParty.add(u); });
    page.on('response', (r) => { if (new URL(r.url()).pathname === '/lab/build-trace.json') ledgerRes = { status: r.status(), type: r.headers()['content-type'] || '' }; });
    const res = await page.goto(BASE + `lab/build-trace/?palette=champagne&theme=${theme}`, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForSelector('#bt-list .bt-row', { timeout: 5000 }).catch(() => {});
    const honestyBox = await page.locator('.bt-honesty').boundingBox();
    const honestyText = await page.locator('.bt-honesty').textContent().catch(() => '');
    const errBtn = page.locator('#bt-list .bt-row', { hasText: 'error' }).first();
    const errVisible = await errBtn.isVisible().catch(() => false);
    if (errVisible && (await errBtn.getAttribute('aria-pressed')) !== 'true') await errBtn.click();
    const detailText = await page.locator('#bt-detail').textContent().catch(() => '');
    const hasCommitOrNone = /\b[0-9a-f]{12}\b/.test(detailText) || detailText.includes('No commit');
    const a = await page.evaluate(AUDIT, w <= 768 ? 44 : 24);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    const bad = [];
    if (!res || res.status() !== 200) bad.push(`status ${res && res.status()}`);
    if (!ledgerRes || ledgerRes.status !== 200 || !ledgerRes.type.includes('application/json')) bad.push(`ledger response ${JSON.stringify(ledgerRes)}`);
    if (honestyText.trim() !== HONESTY || !honestyBox || honestyBox.y + honestyBox.height > h) bad.push(`honesty sentence missing or below fold ${JSON.stringify(honestyBox)}`);
    if (!errVisible) bad.push('no visible error span row');
    if (!hasCommitOrNone) bad.push('detail well missing 12-hex commit or No commit');
    if (overflow > 0 || a.overflow > 0) bad.push(`overflow ${Math.max(overflow, a.overflow)}px`);
    if (a.fails.length) bad.push(`contrast ${JSON.stringify(a.fails.slice(0, 4))}`);
    if (a.tiny.length) bad.push(`tiny or thin text ${JSON.stringify(a.tiny.slice(0, 4))}`);
    if (a.small.length) bad.push(`tap targets ${a.small.join(', ')}`);
    if (errs.length) bad.push(`errors ${errs.join(' | ')}`);
    if (bad.length) issues.push(`build-trace ${w}x${h} ${theme}: ${bad.join('; ')}`);
    bt[`${w}-${theme}`] = { ledger: ledgerRes, errVisible, hasCommitOrNone, overflow: Math.max(overflow, a.overflow), minContrast: a.min };
    await ctx.close();
  }
}

// ---------- 4f. agent-native files, Ctrl K palette, and the contact block (B4) ----------
{
  const an = out.agentNative = {};
  const get = async (p) => { const r = await fetch(BASE + p.replace(/^\//, '')); return { status: r.status, type: r.headers.get('content-type') || '', body: await r.text() }; };
  const llms = await get('/llms.txt');
  if (llms.status !== 200 || !llms.type.startsWith('text/plain') || !/^# \S/.test(llms.body) || !/\n> \S/.test(llms.body)) issues.push(`llms.txt: ${llms.status} ${llms.type}`);
  // Every site link in llms.txt and every manifest URI must be on the site origin, then resolve locally.
  const ORIGIN = 'https://kellyseale.com';
  const llmsAll = [...llms.body.matchAll(/\]\(([^)]*)\)/g)].map((m) => m[1]);
  const llmsLinks = llmsAll.filter((u) => u.startsWith(ORIGIN + '/')).map((u) => new URL(u).pathname);
  const llmsForeign = llmsAll.filter((u) => !u.startsWith(ORIGIN + '/') && !/^https:\/\/(github\.com|www\.linkedin\.com)\//.test(u));
  if (llmsForeign.length) issues.push(`llms.txt links outside the site, GitHub, and LinkedIn: ${llmsForeign.join(', ')}`);
  const mcp = await get('/mcp.json');
  let manifest = null;
  try { manifest = JSON.parse(mcp.body); } catch { issues.push('mcp.json does not parse'); }
  const mcpUris = (manifest?.resources || []).map((r) => r.uri);
  const mcpForeign = mcpUris.filter((u) => typeof u !== 'string' || !u.startsWith(ORIGIN + '/'));
  if (mcpForeign.length) issues.push(`mcp.json resources off the site origin: ${mcpForeign.join(', ')}`);
  const mcpPaths = mcpUris.filter((u) => !mcpForeign.includes(u)).map((u) => new URL(u).pathname);
  if (mcp.status !== 200 || !mcp.type.includes('application/json') || !mcpPaths.length || !/No MCP server runs at this address/.test(manifest?.description || '')) issues.push(`mcp.json: ${mcp.status} ${mcp.type} ${mcpPaths.length} resources`);
  const deadLinks = [];
  for (const p of [...new Set([...llmsLinks, ...mcpPaths])]) { const r = await fetch(BASE + p.replace(/^\//, '')); if (r.status !== 200) deadLinks.push(`${p} ${r.status}`); }
  if (deadLinks.length) issues.push(`llms.txt or mcp.json links that do not resolve: ${deadLinks.join(', ')}`);
  an.files = { llms: llms.status, llmsLinks: llmsLinks.length, mcp: mcp.status, mcpResources: mcpPaths.length, deadLinks };

  for (const [w, h, theme, route] of [[1440, 900, 'dark', ''], [390, 844, 'light', ''], [1440, 900, 'light', 'work/concord2/'], [390, 844, 'dark', 'lab/build-trace/']]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 430, hasTouch: w <= 430, reducedMotion: 'reduce', permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await ctx.newPage();
    const errs = [], cmdkLoads = [];
    page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    page.on('pageerror', (e) => errs.push(String(e)));
    page.on('request', (r) => { const u = r.url(); if (!u.startsWith(BASE) && !u.startsWith('data:')) thirdParty.add(u); if (new URL(u).pathname === '/cmdk.js') cmdkLoads.push(u); });
    await page.goto(BASE + `${route}?palette=champagne&theme=${theme}`, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    const bad = [];
    if (cmdkLoads.length) bad.push('cmdk.js loaded before any press');
    // Open: keyboard on desktop, the visible button on the phone.
    const opener = page.locator('[data-cmdk]').first();
    if (!(await opener.isVisible())) bad.push('no visible Jump to button');
    if (w > 430) { await page.locator('body').click({ position: { x: 5, y: 300 } }).catch(() => {}); await page.keyboard.press('Control+k'); } else await opener.click();
    const dlg = page.locator('dialog.ks-cmdk');
    await dlg.waitFor({ state: 'visible', timeout: 4000 }).catch(() => bad.push('palette did not open'));
    const focusRole = await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('role'));
    if (focusRole !== 'combobox') bad.push(`focus is on ${focusRole}, not the combobox`);
    const total = await page.locator('dialog.ks-cmdk [role="option"]').count();
    await page.keyboard.type('build trace');
    const first = (await page.locator('dialog.ks-cmdk [role="option"][aria-selected="true"]').textContent().catch(() => '')) || '';
    if (!first.startsWith('Recorded build trace')) bad.push(`top match for "build trace" is "${first}"`);
    const active = await page.locator('dialog.ks-cmdk input').getAttribute('aria-activedescendant');
    if (!active) bad.push('no aria-activedescendant');
    const a = await page.evaluate(AUDIT, w <= 768 ? 44 : 24);
    if (a.fails.length) bad.push(`contrast with palette open ${JSON.stringify(a.fails.slice(0, 4))}`);
    const tag = `${route || 'home'}-${w}-${theme}`;
    await page.screenshot({ path: path.join(OUT, `cmdk-${tag.replace(/\//g, '')}.png`) });
    // Escape closes. Opened from the button, focus must come back to that button.
    await page.keyboard.press('Escape');
    if (await dlg.isVisible()) bad.push('Escape did not close');
    await opener.click();
    const reopened = await dlg.waitFor({ state: 'visible', timeout: 4000 }).then(() => true, () => false);
    if (!reopened) bad.push('palette did not reopen from the Jump to button');
    const focusInside = await page.evaluate(() => !!document.activeElement && !!document.activeElement.closest('dialog.ks-cmdk'));
    if (!focusInside) bad.push('focus was not inside the reopened palette');
    await page.keyboard.press('Escape');
    if (await dlg.isVisible()) bad.push('Escape did not close the reopened palette');
    const focusBack = await opener.evaluate((el) => el === document.activeElement);
    if (!(reopened && focusInside && focusBack)) bad.push('focus did not move into the palette and back to the clicked Jump to button');
    // An external command opens one new tab and leaves this tab where it is.
    const before = page.url();
    await opener.click();
    await page.keyboard.type('GitHub profile');
    const opened = [];
    const onPage = (pg) => opened.push(pg);
    ctx.on('page', onPage);
    await ctx.route(/^https:\/\/github\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'ok' }));
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1200);
    ctx.off('page', onPage);
    if (opened.length !== 1) bad.push(`external command opened ${opened.length} new tabs, expected exactly 1`);
    for (const pop of opened) {
      await pop.waitForLoadState('domcontentloaded').catch(() => {});
      const noOpener = await pop.evaluate(() => window.opener === null).then((v) => v === true, () => false);
      if (!noOpener) bad.push('new tab kept window.opener, or the opener check could not run');
      await pop.close();
    }
    if (page.url() !== before) { bad.push(`external command also navigated this tab to ${page.url()}`); await page.goto(before, { waitUntil: 'networkidle' }); }
    // Theme action through the palette flips data-theme.
    await opener.click();
    await page.keyboard.type('light or dark');
    await page.keyboard.press('Enter');
    const themeAfter = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    if (themeAfter === theme) bad.push('theme action did not switch mode');
    // Enter on a page command navigates.
    await opener.click();
    await page.keyboard.type('build trace');
    await Promise.all([page.waitForURL(/\/lab\/build-trace\/$/, { timeout: 5000 }).catch(() => bad.push('Enter did not open /lab/build-trace/')), page.keyboard.press('Enter')]);
    if (!route) {
      // Contact block on the home page: visible title, three topics, and a working copy button.
      await page.goto(BASE + `?palette=champagne&theme=${theme}`, { waitUntil: 'networkidle' });
      const title = await page.locator('#contact h2').textContent().catch(() => '');
      const topics = await page.locator('#contact .contact-topics li').count();
      await page.locator('#contact .copy-email').scrollIntoViewIfNeeded();
      await page.locator('#contact .copy-email').click();
      await page.waitForTimeout(150);
      const clip = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
      const mail = (await page.locator('#contact a.primary').getAttribute('href') || '').replace(/^mailto:/, '');
      if (!title.trim() || topics !== 3) bad.push(`contact title "${title}" with ${topics} topics`);
      if (!mail || clip !== mail) bad.push(`copy email put "${clip}" on the clipboard, expected the mailto address`);
      await page.locator('#contact').screenshot({ path: path.join(OUT, `contact-${w}-${theme}.png`) });
      an[`contact-${w}-${theme}`] = { title: title.trim(), topics, copied: clip === mail };
    }
    if (errs.length) bad.push(`errors ${errs.join(' | ')}`);
    if (bad.length) issues.push(`Ctrl K ${tag}: ${bad.join('; ')}`);
    an[tag] = { commands: total, topMatch: first.trim(), themeAfter, cmdkLoadedLazily: true };
    await ctx.close();
  }
}

// ---------- 4h. /work/lathe/ case study and the hosted Lathe kit showcase /kits/lathe/ (C1) ----------
// The case study: 7 widths x 2 modes x 5 palettes, the same view checks as the field notes, both proof images decoded,
// every outbound kit link resolves, and the Markdown view is byte-identical to dist/ and to a fresh render.
// The kit pages: landing and app demo at 7 widths x 2 modes x 2 worlds, served unmodified from src/kits/lathe/,
// with the kit's own fonts, zero console errors, zero overflow, composited text contrast, 12.5px minimum text, and taps.
{
  const L = out.lathe = { views: 0, kitViews: 0, maxOverflow: 0, minContrast: 99, kitMinContrast: 99, maxCls: 0 };
  const site = JSON.parse(readFileSync(path.join(ROOT, 'data', 'profile.public.json'), 'utf8')).site;
  const spec = validateSpec(JSON.parse(readFileSync(path.join(ROOT, 'src', 'work', 'lathe.json'), 'utf8')), { validAssets: new Set(['/assets/proof-lathe-console.jpg', '/assets/proof-lathe-worlds.jpg']) });
  const wantFaces = ['Newsreader 600 normal', 'Public Sans 400 normal', 'Public Sans 600 normal', 'JetBrains Mono 400 normal'];
  for (const [w, h] of WIDTHS) for (const theme of ['dark', 'light']) for (const pal of PALS) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 430, hasTouch: w <= 430, reducedMotion: 'reduce' });
    const page = await ctx.newPage(); const errs = []; const minTap = w <= 768 ? 44 : 24;
    page.on('console', (m) => m.type() === 'error' && errs.push(m.text())); page.on('pageerror', (e) => errs.push(e.message));
    page.on('request', (r) => { const u = r.url(); if (!u.startsWith(BASE) && !u.startsWith('data:')) thirdParty.add(u); });
    await page.addInitScript(() => { window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); });
    const r = await page.goto(BASE + `work/lathe/?palette=${pal}&theme=${theme}`, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(async () => { for (const i of document.images) { i.loading = 'eager'; try { await i.decode(); } catch {} } });
    const a = await page.evaluate(AUDIT, minTap);
    const k = await page.evaluate((minTap) => {
      const vis = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
      const ctrls = [...document.querySelectorAll('a[href], button')].filter((el) => vis(el) && !el.closest('.skip, .cs-text p, .cs-text li, .cs-foot p, figcaption'));
      const small = ctrls.filter((el) => { const b = el.getBoundingClientRect(); return b.height < minTap - 0.5 || b.width < minTap - 0.5; }).map((el) => el.textContent.trim().slice(0, 30));
      const over = [...document.querySelectorAll('body *')].filter((el) => { const b = el.getBoundingClientRect(); return b.width && (b.right > innerWidth + 0.5 || b.left < -0.5) && !el.closest('pre, .sr-only, .skip'); }).map((el) => el.className || el.tagName).slice(0, 4);
      return { over: document.documentElement.scrollWidth - innerWidth, outside: over, small, sections: document.querySelectorAll('.cs-text section').length, toc: document.querySelectorAll('.cs-toc a').length,
        imgs: [...document.querySelectorAll('.cs-text img')].map((i) => ({ src: i.getAttribute('src'), w: i.naturalWidth })),
        kitLinks: [...new Set([...document.querySelectorAll('a[href^="/kits/lathe/"]')].map((x) => x.getAttribute('href')))],
        md: document.querySelector('link[rel=alternate][type="text/markdown"]')?.getAttribute('href'), home: document.querySelector('.cs-home')?.getAttribute('href'),
        cls: +window.__cls.toFixed(4), faces: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family.replace(/"/g, '')} ${f.weight} ${f.style}`),
        palette: document.documentElement.dataset.palette, theme: document.documentElement.dataset.theme };
    }, minTap);
    const bad = [];
    if (r.status() !== 200 || errs.length) bad.push(`status ${r.status()} errors ${JSON.stringify(errs)}`);
    if (k.over > 0 || a.overflow > 0 || k.outside.length) bad.push(`overflow ${Math.max(k.over, a.overflow)}px ${JSON.stringify(k.outside)}`);
    if (a.fails.length) bad.push(`contrast ${JSON.stringify(a.fails.slice(0, 4))}`);
    if (a.tiny.length) bad.push(`tiny or thin text ${JSON.stringify(a.tiny.slice(0, 4))}`);
    if (a.clipped.length) bad.push(`clipped text ${JSON.stringify(a.clipped.slice(0, 4))}`);
    if (k.small.length) bad.push(`tap targets under ${minTap}px ${JSON.stringify(k.small)}`);
    if (!wantFaces.every((f) => k.faces.includes(f))) bad.push(`self-hosted fonts not loaded: ${JSON.stringify(k.faces)}`);
    if (k.palette !== pal || k.theme !== theme) bad.push(`palette/theme not applied: wanted ${pal}/${theme}, got ${k.palette}/${k.theme}`);
    if (k.cls > 0) bad.push(`layout shift ${k.cls}`);
    if (k.sections !== spec.sections.length || k.toc !== spec.sections.length || k.md !== '/work/lathe.md' || k.home !== '/#work') bad.push(JSON.stringify({ sections: k.sections, toc: k.toc, md: k.md, home: k.home }));
    if (k.imgs.length !== 2 || !k.imgs.every((i) => i.w === 720)) bad.push(`proof images ${JSON.stringify(k.imgs)}`);
    if (k.kitLinks.length < 3) bad.push(`kit links ${JSON.stringify(k.kitLinks)}`);
    if (bad.length) issues.push(`case study /work/lathe/ at ${w}x${h} ${theme} ${pal}: ${bad.join('; ')}`);
    L.views++; L.maxOverflow = Math.max(L.maxOverflow, k.over); L.minContrast = Math.min(L.minContrast, a.min); L.maxCls = Math.max(L.maxCls, k.cls);
    if (w === 1440 && theme === 'dark' && pal === 'champagne') L.kitLinks = k.kitLinks;
    await ctx.close();
  }
  for (const href of L.kitLinks || []) { const res = await fetch(BASE + href.replace(/^\//, '').split('?')[0]); if (res.status !== 200) issues.push(`/work/lathe/ links ${href}, which returns ${res.status}`); }
  {
    const ctx = await browser.newContext(); const page = await ctx.newPage();
    const res = await page.request.get(BASE + 'work/lathe.md');
    const body = await res.text(), type = res.headers()['content-type'];
    const built = readFileSync(path.join(DIST, 'work', 'lathe.md'), 'utf8');
    const fresh = renderMarkdown(spec, { siteUrl: site.url });
    // Raw HTML outside code fences only: the HTML quick-start is a fenced code sample, which Markdown shows verbatim.
    const prose = body.replace(/^(`{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, '');
    const tags = (prose.match(/(?<!\\)<\/?[a-z][^>]*>/gi) || []).length;
    if (res.status() !== 200 || type !== 'text/markdown; charset=utf-8' || tags || body !== built || body !== fresh || /\r|\u2014/.test(body)) issues.push(`work/lathe.md wrong: ${JSON.stringify({ status: res.status(), type, tags, matchesBuilt: body === built, matchesSpec: body === fresh })}`);
    L.md = { status: res.status(), type, tags, matchesBuilt: body === built, matchesSpec: body === fresh, bytes: Buffer.byteLength(body) };
    await ctx.close();
  }
  // Kit pages are served byte-for-byte from src/kits/lathe/.
  for (const rel of ['index.html', 'app.html', 'dist/lathe.css', 'dist/lathe.js', 'agents/AGENTS.md']) {
    const res = await fetch(BASE + 'kits/lathe/' + rel);
    const body = Buffer.from(await res.arrayBuffer());
    if (res.status !== 200 || !body.equals(readFileSync(path.join(ROOT, 'src', 'kits', 'lathe', ...rel.split('/'))))) issues.push(`kits/lathe/${rel} not served unmodified (${res.status})`);
  }
  for (const pagePath of ['kits/lathe/', 'kits/lathe/app.html']) for (const [w, h] of WIDTHS) for (const theme of ['dark', 'light']) for (const world of ['graphite', 'harbor']) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 430, hasTouch: w <= 430, reducedMotion: 'reduce' });
    const page = await ctx.newPage(); const errs = []; const minTap = w <= 430 ? 44 : 24;
    page.on('console', (m) => m.type() === 'error' && errs.push(m.text())); page.on('pageerror', (e) => errs.push(e.message));
    page.on('request', (r) => { const u = r.url(); if (!u.startsWith(BASE) && !u.startsWith('data:')) thirdParty.add(u); });
    const r = await page.goto(BASE + `${pagePath}?world=${world}&theme=${theme}`, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(150);
    const a = await page.evaluate(AUDIT, minTap);
    const k = await page.evaluate(() => ({ world: document.documentElement.dataset.world, theme: document.documentElement.dataset.theme,
      faces: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/"/g, '')) }));
    const bad = [];
    if (r.status() !== 200 || errs.length) bad.push(`status ${r.status()} errors ${JSON.stringify(errs)}`);
    if (a.overflow > 0) bad.push(`overflow ${a.overflow}px`);
    if (a.fails.length) bad.push(`contrast ${JSON.stringify(a.fails.slice(0, 4))}`);
    if (a.tiny.length) bad.push(`tiny or thin text ${JSON.stringify(a.tiny.slice(0, 4))}`);
    if (a.small.length) bad.push(`tap targets under ${minTap}px ${JSON.stringify(a.small.slice(0, 6))}`);
    if (k.world !== world || k.theme !== theme) bad.push(`world/theme not applied: ${k.world}/${k.theme}`);
    if (!k.faces.includes('Geist')) bad.push(`kit font not loaded: ${JSON.stringify(k.faces)}`);
    if (bad.length) issues.push(`kit /${pagePath} at ${w}x${h} ${theme} ${world}: ${bad.join('; ')}`);
    L.kitViews++; L.kitMinContrast = Math.min(L.kitMinContrast, a.min);
    await ctx.close();
  }
}

// ---------- 4i. /work/lintel/ case study (C2) ----------
// 7 widths x 2 modes x 5 palettes with the same view checks as 4h, all three proof images decoded, no video or captions
// fetched before Play; then a real click-to-play of the silent 60 fps demo (its label must not promise audio), and the
// Markdown view byte-identical to dist/ and to a fresh render.
{
  const LI = out.lintel = { views: 0, maxOverflow: 0, minContrast: 99, maxCls: 0 };
  const site = JSON.parse(readFileSync(path.join(ROOT, 'data', 'profile.public.json'), 'utf8')).site;
  const spec = validateSpec(JSON.parse(readFileSync(path.join(ROOT, 'src', 'work', 'lintel.json'), 'utf8')), {
    validAssets: new Set(['/assets/proof-lintel-native.jpg', '/assets/proof-lintel-states.jpg', '/assets/proof-lintel-poster.jpg']),
    validMedia: new Set(['/assets/lintel-demo.mp4', '/assets/lintel-demo.vtt']) });
  const vid = spec.sections.flatMap((x) => x.blocks).find((b) => b.type === 'video');
  const wantFaces = ['Newsreader 600 normal', 'Public Sans 400 normal', 'Public Sans 600 normal', 'JetBrains Mono 400 normal'];
  for (const [w, h] of WIDTHS) for (const theme of ['dark', 'light']) for (const pal of PALS) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 430, hasTouch: w <= 430, reducedMotion: 'reduce' });
    const page = await ctx.newPage(); const errs = []; const media = []; const minTap = w <= 768 ? 44 : 24;
    page.on('console', (m) => m.type() === 'error' && errs.push(m.text())); page.on('pageerror', (e) => errs.push(e.message));
    page.on('request', (r) => { const u = r.url(); if (!u.startsWith(BASE) && !u.startsWith('data:')) thirdParty.add(u); if (/\.(mp4|vtt)(\?|$)/.test(u)) media.push(new URL(u).pathname); });
    await page.addInitScript(() => { window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); });
    const r = await page.goto(BASE + `work/lintel/?palette=${pal}&theme=${theme}`, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(async () => { for (const i of document.images) { i.loading = 'eager'; try { await i.decode(); } catch {} } });
    const a = await page.evaluate(AUDIT, minTap);
    const k = await page.evaluate((minTap) => {
      const vis = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
      const ctrls = [...document.querySelectorAll('a[href], button')].filter((el) => vis(el) && !el.closest('.skip, .cs-text p, .cs-text li, .cs-foot p, figcaption'));
      const small = ctrls.filter((el) => { const b = el.getBoundingClientRect(); return b.height < minTap - 0.5 || b.width < minTap - 0.5; }).map((el) => el.textContent.trim().slice(0, 30));
      const over = [...document.querySelectorAll('body *')].filter((el) => { const b = el.getBoundingClientRect(); return b.width && (b.right > innerWidth + 0.5 || b.left < -0.5) && !el.closest('pre, .sr-only, .skip'); }).map((el) => el.className || el.tagName).slice(0, 4);
      return { over: document.documentElement.scrollWidth - innerWidth, outside: over, small, sections: document.querySelectorAll('.cs-text section').length, toc: document.querySelectorAll('.cs-toc a').length,
        imgs: [...document.querySelectorAll('.cs-text img')].map((i) => ({ src: i.getAttribute('src'), w: i.naturalWidth })), videos: document.querySelectorAll('video').length,
        md: document.querySelector('link[rel=alternate][type="text/markdown"]')?.getAttribute('href'), home: document.querySelector('.cs-home')?.getAttribute('href'),
        cls: +window.__cls.toFixed(4), faces: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family.replace(/"/g, '')} ${f.weight} ${f.style}`),
        palette: document.documentElement.dataset.palette, theme: document.documentElement.dataset.theme };
    }, minTap);
    const bad = [];
    if (r.status() !== 200 || errs.length) bad.push(`status ${r.status()} errors ${JSON.stringify(errs)}`);
    if (k.over > 0 || a.overflow > 0 || k.outside.length) bad.push(`overflow ${Math.max(k.over, a.overflow)}px ${JSON.stringify(k.outside)}`);
    if (a.fails.length) bad.push(`contrast ${JSON.stringify(a.fails.slice(0, 4))}`);
    if (a.tiny.length) bad.push(`tiny or thin text ${JSON.stringify(a.tiny.slice(0, 4))}`);
    if (a.clipped.length) bad.push(`clipped text ${JSON.stringify(a.clipped.slice(0, 4))}`);
    if (k.small.length) bad.push(`tap targets under ${minTap}px ${JSON.stringify(k.small)}`);
    if (!wantFaces.every((f) => k.faces.includes(f))) bad.push(`self-hosted fonts not loaded: ${JSON.stringify(k.faces)}`);
    if (k.palette !== pal || k.theme !== theme) bad.push(`palette/theme not applied: wanted ${pal}/${theme}, got ${k.palette}/${k.theme}`);
    if (k.cls > 0) bad.push(`layout shift ${k.cls}`);
    if (media.length || k.videos) bad.push(`video or captions loaded before Play: ${JSON.stringify(media)}`);
    if (k.sections !== spec.sections.length || k.toc !== spec.sections.length || k.md !== '/work/lintel.md' || k.home !== '/#work') bad.push(JSON.stringify({ sections: k.sections, toc: k.toc, md: k.md, home: k.home }));
    if (k.imgs.length !== 3 || !k.imgs.every((i) => i.w > 0)) bad.push(`proof images ${JSON.stringify(k.imgs)}`);
    if (bad.length) issues.push(`case study /work/lintel/ at ${w}x${h} ${theme} ${pal}: ${bad.join('; ')}`);
    LI.views++; LI.maxOverflow = Math.max(LI.maxOverflow, k.over); LI.minContrast = Math.min(LI.minContrast, a.min); LI.maxCls = Math.max(LI.maxCls, k.cls);
    await ctx.close();
  }
  for (const [w, h, theme] of [[1440, 900, 'dark'], [390, 844, 'light']]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: w <= 430, hasTouch: w <= 430, reducedMotion: 'reduce' });
    const page = await ctx.newPage(); const errs = []; const media = [];
    page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
    page.on('request', (r) => { if (/\.(mp4|vtt)(\?|$)/.test(r.url())) media.push(new URL(r.url()).pathname); });
    await page.goto(BASE + `work/lintel/?theme=${theme}`, { waitUntil: 'networkidle' });
    const btn = page.locator('[data-cs-play]');
    const pre = await btn.evaluate((b) => ({ silent: b.hasAttribute('data-silent'), sr: b.querySelector('.sr-only')?.textContent }));
    await btn.evaluate((b) => b.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const before = media.length;
    if (w <= 430) await btn.tap(); else await btn.click();
    await page.waitForSelector('.cs-demo-frame video', { timeout: 3000 }).catch(() => {});
    const canPlay = /probably|maybe/.test(await page.evaluate(() => document.createElement('video').canPlayType('video/mp4; codecs="avc1.64001F"')));
    if (canPlay) await page.waitForFunction(() => { const v = document.querySelector('.cs-demo-frame video'); return v && v.currentTime > 0.25 && v.textTracks[0]?.cues?.length > 0; }, null, { timeout: 8000 }).catch(() => {});
    const v = await page.evaluate(() => { const x = document.querySelector('.cs-demo-frame video'); return x ? { label: x.getAttribute('aria-label'), source: x.querySelector('source')?.getAttribute('src'), track: x.querySelector('track')?.getAttribute('src'),
      time: x.currentTime, cues: x.textTracks[0]?.cues?.length || 0, duration: Math.round(x.duration), error: x.error ? x.error.code : null } : null; });
    await page.evaluate(() => document.querySelector('.cs-demo-frame video')?.pause());
    const want = `${vid.label}, no audio, with English captions`;
    if (before || !v || !pre.silent || !/no audio/.test(pre.sr || '') || v.label !== want || v.source !== vid.src || v.track !== vid.captions || v.error !== null
      || (canPlay && (!(v.time > 0.25) || v.cues !== 7 || v.duration !== vid.seconds)) || !media.includes(vid.src) || !media.includes(vid.captions))
      issues.push(`lintel demo ${w}x${h} ${theme}: click-to-play failed ${JSON.stringify({ before, pre, v, media, canPlay })}`);
    if (errs.filter((e) => !/play\(\)|NotAllowedError|AbortError/.test(e)).length) issues.push(`lintel demo ${w}: errors ${JSON.stringify(errs)}`);
    LI[`play-${w}`] = { requestsBeforePlay: before, video: v, canPlay };
    await ctx.close();
  }
  {
    const ctx = await browser.newContext(); const page = await ctx.newPage();
    const res = await page.request.get(BASE + 'work/lintel.md');
    const body = await res.text(), type = res.headers()['content-type'];
    const built = readFileSync(path.join(DIST, 'work', 'lintel.md'), 'utf8');
    const fresh = renderMarkdown(spec, { siteUrl: site.url });
    const prose = body.replace(/^(`{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, '');
    const tags = (prose.match(/(?<!\\)<\/?[a-z][^>]*>/gi) || []).length;
    if (res.status() !== 200 || type !== 'text/markdown; charset=utf-8' || tags || body !== built || body !== fresh || /\r|\u2014/.test(body)) issues.push(`work/lintel.md wrong: ${JSON.stringify({ status: res.status(), type, tags, matchesBuilt: body === built, matchesSpec: body === fresh })}`);
    LI.md = { status: res.status(), type, tags, matchesBuilt: body === built, matchesSpec: body === fresh, bytes: Buffer.byteLength(body) };
    await ctx.close();
  }
}

// ---------- 4j. /work/tab-gate/ ----------
{
  const result = out.tabGate = { views: 0, maxOverflow: 0, minContrast: 99, maxCls: 0 };
  const proof = '/assets/proof-tab-gate-panel.jpg';
  const site = JSON.parse(readFileSync(path.join(ROOT, 'data', 'profile.public.json'), 'utf8')).site;
  const spec = validateSpec(JSON.parse(readFileSync(path.join(ROOT, 'src', 'work', 'tab-gate.json'), 'utf8')), {
    validAssets: new Set([proof]),
  });
  const wantFaces = ['Newsreader 600 normal', 'Public Sans 400 normal', 'Public Sans 600 normal', 'JetBrains Mono 400 normal'];

  for (const [width, height] of WIDTHS) for (const theme of ['dark', 'light']) for (const pal of PALS) {
    const touch = width <= 430;
    const ctx = await browser.newContext({ viewport: { width, height }, isMobile: touch, hasTouch: touch, reducedMotion: 'reduce' });
    try {
      const page = await ctx.newPage();
      const errors = [];
      const minTap = width <= 768 ? 44 : 24;
      page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
      page.on('pageerror', (err) => errors.push(err.message));
      page.on('request', (request) => {
        const url = request.url();
        if (!url.startsWith(BASE) && !url.startsWith('data:')) thirdParty.add(url);
      });
      await page.addInitScript(() => {
        window.__cls = 0;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__cls += entry.value;
        }).observe({ type: 'layout-shift', buffered: true });
      });
      const response = await page.goto(BASE + `work/tab-gate/?palette=${pal}&theme=${theme}`, { waitUntil: 'networkidle' });
      await page.evaluate(() => document.fonts.ready);
      const audit = await page.evaluate(AUDIT, minTap);
      const pageState = await page.evaluate(async ({ proof, minTap }) => {
        const image = document.querySelector(`.cs-text img[src="${proof}"]`);
        if (image) {
          image.loading = 'eager';
          await image.decode().catch(() => {});
        }
        const small = [...document.querySelectorAll('a[href], button')].filter((el) => {
          if (el.closest('.skip, .cs-text p, .cs-text li, .cs-foot p, figcaption')) return false;
          const box = el.getBoundingClientRect();
          return box.width > 0 && box.height > 0 && (box.width < minTap - 0.5 || box.height < minTap - 0.5);
        }).map((el) => el.textContent.trim());
        return {
          proofWidth: image?.naturalWidth || 0, proofHeight: image?.naturalHeight || 0,
          proofClipped: image ? image.height > image.parentElement.clientHeight + 1 : true,
          cls: window.__cls,
          theme: document.documentElement.dataset.theme, palette: document.documentElement.dataset.palette,
          faces: [...document.fonts].filter((face) => face.status === 'loaded')
            .map((face) => `${face.family.replace(/"/g, '')} ${face.weight} ${face.style}`),
          sections: document.querySelectorAll('.cs-text section').length,
          toc: document.querySelectorAll('.cs-toc a').length,
          md: document.querySelector('link[rel=alternate][type="text/markdown"]')?.getAttribute('href'),
          small,
        };
      }, { proof, minTap });
      const bad = [];
      if (response.status() !== 200 || errors.length) bad.push(`status ${response.status()} errors ${JSON.stringify(errors)}`);
      if (audit.overflow || audit.fails.length || audit.tiny.length || audit.clipped.length) {
        bad.push(JSON.stringify({ overflow: audit.overflow, contrast: audit.fails, tiny: audit.tiny, clipped: audit.clipped }));
      }
      if (pageState.small.length) bad.push(`tap targets: ${pageState.small.join(', ')}`);
      if (pageState.theme !== theme || pageState.palette !== pal) bad.push('wrong theme or palette');
      if (pageState.cls || pageState.proofWidth !== 420 || pageState.proofHeight !== 820 || pageState.proofClipped) {
        bad.push(`layout shift ${pageState.cls}, proof size ${pageState.proofWidth}x${pageState.proofHeight}, clipped ${pageState.proofClipped}`);
      }
      if (!wantFaces.every((face) => pageState.faces.includes(face))) bad.push('self-hosted fonts not loaded');
      if (pageState.sections !== spec.sections.length || pageState.toc !== spec.sections.length || pageState.md !== '/work/tab-gate.md') bad.push('case study navigation missing');
      if (bad.length) issues.push(`/work/tab-gate/ ${width}x${height} ${theme} ${pal}: ${bad.join('; ')}`);
      result.views++;
      result.maxOverflow = Math.max(result.maxOverflow, audit.overflow);
      result.minContrast = Math.min(result.minContrast, audit.min);
      result.maxCls = Math.max(result.maxCls, pageState.cls);
    } finally {
      await ctx.close();
    }
  }
  const mdResponse = await fetch(BASE + 'work/tab-gate.md');
  const md = await mdResponse.text();
  result.md = mdResponse.status === 200 && mdResponse.headers.get('content-type') === 'text/markdown; charset=utf-8'
    && md === readFileSync(path.join(DIST, 'work', 'tab-gate.md'), 'utf8')
    && md === renderMarkdown(spec, { siteUrl: site.url });
  if (!result.md) issues.push('/work/tab-gate.md did not match the rendered spec and build');
}

// ---------- 5. screenshots for review ----------
// A full-page capture never scrolls, so Chromium can rasterize far-below images before their async decode finishes
// (black boxes in the shot, never on screen). Scroll through once and decode every image before any capture.
async function settleImages(page) {
  await page.evaluate(async () => {
    const step = Math.max(200, Math.floor(innerHeight * 0.8));
    for (let y = 0; y < document.documentElement.scrollHeight; y += step) { scrollTo(0, y); await new Promise((r) => requestAnimationFrame(() => r())); }
    scrollTo(0, 0);
    await Promise.all([...document.images].map((i) => (i.complete && i.naturalWidth ? i.decode() : new Promise((r) => { i.onload = i.onerror = r; }).then(() => i.decode())).catch(() => {})));
  });
}
async function shot(name, w, h, q, opts = {}) {
  const { ctx, page } = await open(w, h, q, { dsf: opts.dsf || 1, motion: false });
  await settleImages(page);
  if (opts.era) { await page.$eval('#era', (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, opts.era); }
  if (opts.sys != null) {
    const i = typeof opts.sys === 'number' ? opts.sys : await page.evaluate((n) => [...document.querySelectorAll('.snav button[data-sys]')].findIndex((b) => b.textContent.trim() === n), opts.sys);
    await page.click(`.snav button[data-sys="${i}"]`);
    await page.waitForFunction(() => [...document.querySelectorAll('#panel img')].every((im) => im.complete && im.naturalWidth > 0), null, { timeout: 8000 }).catch(() => {});
  }
  await page.evaluate(() => window.ksRunAudit && window.ksRunAudit());
  await page.waitForTimeout(200);
  if (opts.el) { const el = await page.$(opts.el); await el.scrollIntoViewIfNeeded(); await page.waitForTimeout(150); await el.screenshot({ path: path.join(OUT, name) }); }
  else await page.screenshot({ path: path.join(OUT, name), fullPage: !!opts.full });
  await ctx.close();
}
// A phone-width case study is over 10,000 CSS px tall. One fullPage raster at dsf 2 passes Chromium's 8192px texture cap
// and tiles: the sticky bar repeats and the bottom clips. So capture viewport slices (each h x dsf px tall, far under the
// cap) and stitch them on a canvas. The sticky bar is pinned in flow first: at scroll 0 static and sticky draw the same box,
// so the stitched page shows the bar once, at the top, exactly as a reader sees it before scrolling.
async function stitchedShot(name, w, h, q, dsf) {
  const { ctx, page } = await open(w, h, q, { dsf, motion: false });
  await settleImages(page);
  await page.addStyleTag({ content: '.cs-bar { position: static !important; }' });
  const total = await page.evaluate(() => document.documentElement.scrollHeight);
  const slices = [];
  for (let y = 0; y < total; y += h) {
    const top = Math.min(y, total - h);
    const at = await page.evaluate(async (t) => { scrollTo({ top: t, behavior: 'instant' }); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return scrollY; }, top);
    if (at !== top) issues.push(`${name}: slice at ${y} scrolled to ${at}, expected ${top}`);
    slices.push({ y, top, png: (await page.screenshot()).toString('base64') });
  }
  if (await page.evaluate((t) => document.documentElement.scrollHeight !== t, total)) issues.push(`${name}: page height changed while slicing`);
  const canvasPage = await ctx.newPage();
  const b64 = await canvasPage.evaluate(async ({ slices, w, h, total, dsf }) => {
    const c = document.createElement('canvas'); c.width = w * dsf; c.height = total * dsf;
    const g = c.getContext('2d');
    for (const s of slices) {
      const img = new Image(); img.src = `data:image/png;base64,${s.png}`; await img.decode();
      const rows = (Math.min(s.y + h, total) - s.y) * dsf;
      g.drawImage(img, 0, (s.y - s.top) * dsf, w * dsf, rows, 0, s.y * dsf, w * dsf, rows);
    }
    return c.toDataURL('image/png').split(',')[1];
  }, { slices, w, h, total, dsf });
  writeFileSync(path.join(OUT, name), Buffer.from(b64, 'base64'));
  await ctx.close();
  (out.fullCaptures ||= {})[name] = { cssHeight: total, slices: slices.length, slicePx: h * dsf, png: [w * dsf, total * dsf] };
}
await shot('prod-champagne-dark-1440.png', 1440, 900, '?palette=champagne&theme=dark');
await shot('prod-champagne-light-1440.png', 1440, 900, '?palette=champagne&theme=light');
await shot('prod-safety-dark-1440.png', 1440, 900, '?palette=safety&theme=dark');
await shot('prod-mobile-390.png', 390, 844, '?palette=champagne&theme=dark', { dsf: 2 });
await shot('prod-dark-full.png', 1440, 900, '?palette=champagne&theme=dark', { full: true });
await shot('extra-light-full.png', 1440, 900, '?palette=ember&theme=light', { full: true });
await shot('work-merge-gates-dark-1440.png', 1440, 900, 'work/merge-gates/?palette=champagne&theme=dark');
await shot('work-merge-gates-dark-1440-full.png', 1440, 900, 'work/merge-gates/?palette=champagne&theme=dark', { full: true });
await shot('work-merge-gates-light-1440-full.png', 1440, 900, 'work/merge-gates/?palette=champagne&theme=light', { full: true });
await stitchedShot('work-merge-gates-mobile-dark-390-full.png', 390, 844, 'work/merge-gates/?palette=champagne&theme=dark', 2);
await stitchedShot('work-merge-gates-mobile-light-390-full.png', 390, 844, 'work/merge-gates/?palette=champagne&theme=light', 2);
await shot('work-concord2-dark-1440.png', 1440, 900, 'work/concord2/?palette=champagne&theme=dark');
await shot('work-concord2-dark-1440-full.png', 1440, 900, 'work/concord2/?palette=champagne&theme=dark', { full: true });
await shot('work-concord2-light-1440-full.png', 1440, 900, 'work/concord2/?palette=champagne&theme=light', { full: true });
await stitchedShot('work-concord2-mobile-dark-390-full.png', 390, 844, 'work/concord2/?palette=champagne&theme=dark', 2);
await stitchedShot('work-concord2-mobile-light-390-full.png', 390, 844, 'work/concord2/?palette=champagne&theme=light', 2);
await shot('work-concord2-mobile-light-390.png', 390, 844, 'work/concord2/?palette=champagne&theme=light', { dsf: 2 });
await shot('work-merge-gates-mobile-light-390.png', 390, 844, 'work/merge-gates/?palette=champagne&theme=light', { dsf: 2 });
await shot('work-leaguemanage-dark-1440.png', 1440, 900, 'work/leaguemanage/?palette=champagne&theme=dark');
await shot('work-leaguemanage-dark-1440-full.png', 1440, 900, 'work/leaguemanage/?palette=champagne&theme=dark', { full: true });
await shot('work-leaguemanage-light-1440-full.png', 1440, 900, 'work/leaguemanage/?palette=champagne&theme=light', { full: true });
await stitchedShot('work-leaguemanage-mobile-dark-390-full.png', 390, 844, 'work/leaguemanage/?palette=champagne&theme=dark', 2);
await stitchedShot('work-leaguemanage-mobile-light-390-full.png', 390, 844, 'work/leaguemanage/?palette=champagne&theme=light', 2);
await shot('work-leaguemanage-mobile-light-390.png', 390, 844, 'work/leaguemanage/?palette=champagne&theme=light', { dsf: 2 });
await shot('extra-1280.png', 1280, 800, '?palette=lime&theme=dark');
await shot('extra-1024.png', 1024, 768, '?palette=champagne&theme=dark', { full: true });
await shot('extra-768.png', 768, 1024, '?palette=mint&theme=light', { full: true });
await shot('extra-390-full.png', 390, 844, '?palette=champagne&theme=dark', { full: true });
await shot('extra-320.png', 320, 640, '?palette=safety&theme=light', { full: true });
await shot('extra-era-mint-1440.png', 1440, 900, '?palette=mint&theme=dark', { era: 2017 });
await shot('extra-lab-lime-light-1440.png', 1440, 900, '?palette=lime&theme=light', { sys: lastDeckIndex });
// v3.3 console screens (takeaway captions, chip rows, single tour trigger) and the spotlight in both modes.
await shot('console-v33-leaguemanage-dark-1440.png', 1440, 900, '?palette=champagne&theme=dark', { sys: 'LeagueManage' });
await shot('console-v33-uigate-dark-1440.png', 1440, 900, '?palette=champagne&theme=dark', { sys: 'ui-gate' });
await shot('console-v33-prgate-dark-1440.png', 1440, 900, '?palette=champagne&theme=dark', { sys: 'pr-proof-gate' });
await shot('console-v33-plugins-dark-1440.png', 1440, 900, '?palette=champagne&theme=dark', { sys: 'cloudroom-plugins' });
await shot('console-v33-aiquota-dark-1440.png', 1440, 900, '?palette=champagne&theme=dark', { sys: 'ai-quota' });
await shot('console-v33-ship-dark-1440.png', 1440, 900, '?palette=champagne&theme=dark', { sys: 'ship-or-theater' });
await shot('console-v33-rig-dark-1440.png', 1440, 900, '?palette=champagne&theme=dark', { sys: lastDeckIndex });
await shot('spotlight-v33-lm-dark-1440.png', 1440, 900, '?palette=champagne&theme=dark', { el: '#league-manage' });
await shot('spotlight-v33-lm-light-1440.png', 1440, 900, '?palette=champagne&theme=light', { el: '#league-manage' });
await shot('console-v33-mobile-lm-390.png', 390, 844, '?palette=champagne&theme=dark', { sys: 'LeagueManage', el: '#device', dsf: 2 });
await shot('spotlight-v33-lm-mobile-390.png', 390, 844, '?palette=champagne&theme=dark', { el: '#league-manage', dsf: 2 });
// v3.7 Concord2: the visual-first default console (poster + play overlay), light mode, the Shipped Work card and the 390px phone.
await shot('hero-v37-concord-dark-1440.png', 1440, 900, '?palette=champagne&theme=dark');
await shot('hero-v37-concord-light-1440.png', 1440, 900, '?palette=champagne&theme=light');
await shot('card-v37-concord-dark-1440.png', 1440, 900, '?palette=champagne&theme=dark', { el: '#work .card.concord' });
await shot('mobile-v37-concord-390.png', 390, 844, '?palette=champagne&theme=dark', { el: '#device', dsf: 2 });
// CEO upgrade: the #notes band, the spinouts row, and the phone hero.
await shot('notes-ceo-dark-1440.png', 1440, 900, '?palette=champagne&theme=dark', { el: '#notes' });
await shot('notes-ceo-light-1440.png', 1440, 900, '?palette=champagne&theme=light', { el: '#notes' });
await shot('spinouts-ceo-dark-1440.png', 1440, 900, '?palette=champagne&theme=dark', { el: '#work .spinouts' });
await shot('notes-ceo-mobile-390.png', 390, 844, '?palette=champagne&theme=dark', { el: '#notes', dsf: 2 });
await shot('spinouts-ceo-mobile-light-390.png', 390, 844, '?palette=champagne&theme=light', { el: '#work .spinouts', dsf: 2 });

await browser.close();
server.close();

out.thirdPartyRequests = [...thirdParty];
out.issues = issues;
writeFileSync(path.join(OUT, 'verify-result.json'), JSON.stringify(out, null, 1));
console.log(`verify-prod: ${out.combos} combos (7 widths x 2 modes x 5 palettes), ${out.failing} failing`);
console.log(`  console errors ${out.consoleErrors} · max overflow ${out.maxOverflow}px · lowest text contrast ${out.minContrast}:1 (${out.minWhere})`);
console.log(`  tap targets ${Object.entries(out.taps).map(([w, t]) => `${w}:${t}`).join(' ')}`);
console.log(`  third-party requests ${out.thirdPartyRequests.length} · cold load ${out.transfer.kb} KB (${out.transfer.bytes} bytes, 0 exclusions, rig photo ${out.transfer.rigCounted ? 'counted' : 'not requested'}) in ${out.transfer.requests} requests, budget ${COLD_LOAD_BUDGET_KB} KB · on-click media on load ${out.transfer.onClickMediaOnLoad}`);
console.log(`  fonts loaded: ${(out.fontsLoaded || []).join(', ')}`);
console.log(`  interactions ${JSON.stringify(out.interactions)}`);
console.log(`  live strip ${out.strip.join(' | ')}`);
console.log(`  console screens ${Object.entries(out.panels).map(([w, t]) => `${w}: ${t}`).join(' · ')}`);
console.log(`  concord poster frame ${Object.entries(out.concordStage || {}).map(([w, s]) => `${w}: ${s}`).join(' · ')}`);
console.log(`  content ${JSON.stringify(out.content)}`);
console.log(`  tour ${JSON.stringify(out.tour)}`);
console.log(`  concord demo ${JSON.stringify(out.concordDemo)}`);
console.log(`  takeaways ${JSON.stringify(out.captions)}`);
console.log(`  header 1100-1279 ${JSON.stringify(out.headerBreakpoint)}`);
console.log(`  case study ${JSON.stringify(out.caseStudy)}`);
console.log(`  field notes ${JSON.stringify(out.notes)}`);
console.log(`  concord2 ${JSON.stringify(out.concord2)}`);
console.log(`  leaguemanage ${JSON.stringify(out.leaguemanage)}`);
console.log(`  tab gate ${JSON.stringify(out.tabGate)}`);
console.log(`  stitched full captures ${JSON.stringify(out.fullCaptures)}`);
if (issues.length || out.thirdPartyRequests.length) {
  console.error(`verify-prod: FAIL (${issues.length} issues, ${out.thirdPartyRequests.length} third-party)\n- ${[...issues, ...out.thirdPartyRequests].join('\n- ')}`);
  process.exit(1);
}
console.log('verify-prod: PASS');
