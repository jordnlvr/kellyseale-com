#!/usr/bin/env node
// build: data/profile.public.json + src/ -> dist/ (static, pre-rendered, zero third-party requests).
//
//   node scripts/build.mjs
//
// Deterministic: same input, same bytes. Ends with the Policy & Confidentiality Gate and a transfer
// budget check over everything in dist/. Any hit exits 1, so CI never deploys a bad artifact.
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, statSync, copyFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanText, formatHits } from './policy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
const BUDGET_KB = 320; // first-load bytes (HTML, CSS, JS, favicon, fonts), uncompressed
const read = (p) => readFileSync(path.join(SRC, p), 'utf8');

// ---------- data ----------
const data = JSON.parse(readFileSync(path.join(ROOT, 'data', 'profile.public.json'), 'utf8'));
const { site, person, employerProduct: ep, projects, lab, principles, milestones, roles, eras, writing } = data;
for (const k of ['site', 'person', 'employerProduct', 'projects', 'lab', 'principles', 'milestones', 'roles', 'eras', 'writing']) {
  if (data[k] == null) { console.error(`build: profile.public.json is missing "${k}". Run scripts/sync-facts.mjs.`); process.exit(1); }
}

// Shared renderer (the browser runs the same file).
const renderSrc = read('render.js');
const KSR = new Function(`${renderSrc}\nreturn KSR;`)();
const { esc } = KSR;

const PALETTES = [
  { id: 'champagne', name: 'Champagne', hex: '#F3D66B' },
  { id: 'ember', name: 'Ember', hex: '#FF7A45' },
  { id: 'safety', name: 'Safety Orange', hex: '#FF5F00' },
  { id: 'lime', name: 'Electric Lime', hex: '#D4F54A' },
  { id: 'mint', name: 'Fresh Mint', hex: '#1FDC8A' },
];
const fromYear = eras[0].from;
const toYear = eras[eras.length - 1].to;

// Deck systems: the employer product, every public MIT project (adding one to the data adds it here and to the grid), then the lab.
const systems = [
  { kind: 'employer', name: ep.name, meta: `${ep.affiliation} · co-built with ${ep.coBuilder}`, sum: ep.summary, flow: ep.flow, checks: ep.checks, agents: ep.agents, link: { label: ep.published, url: ep.url } },
  ...projects.map((p) => ({ kind: 'mit', name: p.name, meta: `Personal · ${p.license} · ${p.registry}`, sum: p.summary, flow: p.flow, checks: p.checks, cmd: p.install, link: p.link, repo: p.repo, registry: p.registry })),
  { kind: 'lab', name: lab.title, meta: 'Personal AI lab', sum: lab.deckSummary, flow: lab.flow, checks: lab.checks, spec: [lab.chip, lab.platform, 'Self-built'], note: lab.privacyNote },
];

// ---------- HTML pieces ----------
const GROUPS = { 1: 'Personal open source', [systems.length - 1]: 'Lab' };
const snavList = systems.map((s, i) =>
  (GROUPS[i] && i > 0 ? `<li class="snav-group">${GROUPS[i]}</li>` : '') +
  `<li><button type="button" data-sys="${i}" aria-current="${i === 0 ? 'true' : 'false'}">${KSR.ico(s.kind === 'lab' ? 'i-chip' : 'i-sq')}<span translate="no">${esc(s.name)}</span></button></li>`).join('');
const sysList = systems.slice(0, -1).map((s, i) => `<li><button type="button" data-sys="${i}" aria-current="${i === 0 ? 'true' : 'false'}" translate="no">${esc(s.name)}</button></li>`).join('');
const swatches = PALETTES.map((p, i) => `<button class="swatch" type="button" data-p="${p.id}" style="--c: var(--sw-${p.id})" aria-pressed="${i === 0}" aria-label="${p.name} palette" title="${p.name}"><i></i></button>`).join('');
const dialDots = PALETTES.map((p, i) => `<i class="${i === 0 ? 'on' : ''}" style="--c: var(--sw-${p.id}); --a: ${i * 72}deg"></i>`).join('');
const faderTicks = milestones.map((m) => `<i style="left:${(((m.start - fromYear) / (toYear - fromYear)) * 100).toFixed(3)}%"></i>`).join('');
const principlesHtml = principles.map((p, i) => `<article class="card principle"><div class="num" aria-hidden="true">${i + 1}</div><h3>${esc(p.title)}</h3><p>${esc(p.body)}</p></article>`).join('');
const WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const fmtDate = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
const writingHtml = writing.length ? `
<section class="band" id="writing" aria-labelledby="writing-title">
  <div class="wrap">
    <div class="sec-head"><h2 class="sec" id="writing-title">Writing</h2></div>
    <div class="card"><ol class="posts">${writing.map((w) => `<li><time datetime="${esc(w.date)}">${esc(fmtDate(w.date))}</time><div><a href="${esc(w.url)}">${esc(w.title)}</a>${w.summary ? `<p>${esc(w.summary)}</p>` : ''}</div></li>`).join('')}</ol></div>
  </div>
</section>
` : '';

// ---------- JSON-LD (Person + WebSite + each MIT project) ----------
const personId = `${site.url}#person`;
const jsonld = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Person', '@id': personId, name: person.name, url: site.url, jobTitle: person.headline,
      worksFor: { '@type': 'Organization', name: 'Mendix' },
      address: { '@type': 'PostalAddress', addressLocality: person.location.split(',')[0].trim(), addressRegion: person.location.split(',')[1].trim(), addressCountry: 'US' },
      email: `mailto:${person.email}`, sameAs: [person.github, person.linkedin],
      knowsAbout: ['AI agent systems', 'Model Context Protocol', 'Agent harnesses', 'Verification gates', 'Local inference'],
    },
    { '@type': 'WebSite', '@id': `${site.url}#website`, url: site.url, name: 'kellyseale.com', author: { '@id': personId } },
    ...projects.map((p) => ({ '@type': 'SoftwareSourceCode', name: p.name, description: p.summary, codeRepository: p.repo, license: 'https://opensource.org/licenses/MIT', programmingLanguage: p.stack.split(',')[0].trim(), author: { '@id': personId } })),
  ],
};
const safeJson = (o) => JSON.stringify(o).replace(/</g, '\\u003c');

const appData = { from: fromYear, to: toYear, palettes: PALETTES, systems, milestones, eras };

const values = {
  title: esc(site.title), description: esc(site.description), siteUrl: esc(site.url),
  ogAlt: esc(`kellyseale.com: ${site.heroLine1} ${site.heroLine2}`),
  name: esc(person.name), headline: esc(person.headline), employer: esc(person.affiliation.replace(/^At /, '')), location: esc(person.location),
  sinceYear: person.sinceYear, fromYear, toYear, github: esc(person.github), linkedin: esc(person.linkedin), email: esc(person.email),
  heroLine1: esc(site.heroLine1), heroLine2: esc(site.heroLine2), workNote: esc(site.workNote), contactLine: esc(site.contactLine),
  productName: esc(ep.name), productIntro: esc(ep.intro), productMetric: esc(ep.metric), productUrl: esc(ep.url),
  coBuilder: esc(ep.coBuilder), worksWith: esc(ep.worksWith), published: esc(ep.published), agents: ep.agents.map(esc).join(' · '),
  labMemory: esc(lab.memory), labPlatform: esc(lab.platform), labChip: esc(lab.chip), labRuntime: esc(lab.runtime), labEvaluates: esc(lab.evaluates), labSummary: esc(lab.summary),
  shippedCount: systems.length - 1, systemCount: systems.length, toolCountWord: WORDS[projects.length] || projects.length,
  roleCount: roles.length, currentEra: esc(KSR.eraFor(appData, toYear).company),
  sysList, snavList, swatches, dialDots, faderTicks, panel: KSR.panelSystem(systems[0]),
  tools: systems.filter((s) => s.kind === 'mit').map((s) => KSR.toolCard(s)).join(''),
  principles: principlesHtml, milestones: milestones.map(KSR.milestoneRow).join(''), roles: roles.map(KSR.roleRow).join(''),
  writing: writingHtml, writingNav: writing.length ? '\n      <a href="#writing">Writing</a>' : '',
  jsonld: safeJson(jsonld), data: safeJson(appData),
};
let html = read('index.html').replace(/\{\{(\w+)\}\}/g, (m, k) => {
  if (!(k in values)) { console.error(`build: template placeholder ${m} has no value`); process.exit(1); }
  return String(values[k]);
});

// ---------- write dist ----------
rmSync(DIST, { recursive: true, force: true });
mkdirSync(path.join(DIST, 'assets', 'fonts'), { recursive: true });
const write = (p, s) => writeFileSync(path.join(DIST, p), s);
write('index.html', html);
write('themes.css', read('themes.css'));
write('site.css', read('site.css'));
write('app.js', `${renderSrc}\n${read('app.js')}`);
write('favicon.svg', read('favicon.svg'));
write('CNAME', 'kellyseale.com\n');
write('.nojekyll', '');
write('robots.txt', `User-agent: *\nAllow: /\nSitemap: ${site.url}sitemap.xml\n`);
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${site.url}</loc></url>\n</urlset>\n`);
for (const f of readdirSync(path.join(SRC, 'assets', 'fonts'))) copyFileSync(path.join(SRC, 'assets', 'fonts', f), path.join(DIST, 'assets', 'fonts', f));
const og = path.join(SRC, 'assets', 'og-card.png');
if (!existsSync(og)) { console.error('build: src/assets/og-card.png is missing. Run node scripts/render-og.mjs.'); process.exit(1); }
copyFileSync(og, path.join(DIST, 'assets', 'og-card.png'));

// ---------- Policy & Confidentiality Gate ----------
const problems = [];
const walk = (d) => readdirSync(d).flatMap((f) => { const p = path.join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = walk(DIST);
const TEXT = /\.(html|css|js|json|svg|txt|xml)$|CNAME$/;
for (const f of files.filter((f) => TEXT.test(f) && !/LICENSE-/.test(f))) {
  const rel = path.relative(DIST, f).replace(/\\/g, '/');
  const text = readFileSync(f, 'utf8');
  const hits = scanText(text);
  if (hits.length) problems.push(`policy hits in ${rel}:\n${formatHits(rel, hits)}`);
  const lines = text.split('\n');
  const flag = (re, why) => lines.forEach((l, i) => { if (re.test(l)) problems.push(`${rel}:${i + 1}  ${why}  ->  ${l.trim().slice(0, 100)}`); });
  if (/\.css$/.test(rel)) {
    flag(/font-weight\s*:\s*[1-3]00\b|font\s*:\s*[1-3]00\s/, 'thin weight (under 400)');
    flag(/text-transform\s*:\s*uppercase/, 'uppercase kicker');
    flag(/url\(\s*["']?(https?:)?\/\//, 'third-party URL in CSS');
    flag(/@import/, '@import (extra request)');
  }
  if (/\.html$/.test(rel)) {
    flag(/<(script|img|iframe|video|audio|source)[^>]+src=["']?(https?:)?\/\//i, 'third-party resource');
    flag(/<link(?![^>]*rel=["']?canonical)[^>]+href=["']?(https?:)?\/\//i, 'third-party stylesheet or preload');
    flag(/fonts\.(googleapis|gstatic)\.com/, 'Google Fonts call');
  }
}
const metricHits = files.filter((f) => TEXT.test(f)).reduce((n, f) => n + (readFileSync(f, 'utf8').match(/6,300/g) || []).length, 0);
if (metricHits !== 1) problems.push(`the Concord2 download figure appears ${metricHits} times across dist/; it must appear exactly once`);
const leftover = html.match(/\{\{\w+\}\}/g);
if (leftover) problems.push(`unfilled placeholders: ${leftover.join(', ')}`);

// ---------- transfer budget ----------
const firstLoad = ['index.html', 'themes.css', 'site.css', 'app.js', 'favicon.svg', ...readdirSync(path.join(DIST, 'assets', 'fonts')).filter((f) => f.endsWith('.woff2')).map((f) => `assets/fonts/${f}`)];
let raw = 0, wire = 0;
for (const f of firstLoad) {
  const buf = readFileSync(path.join(DIST, f));
  raw += buf.length;
  wire += f.endsWith('.woff2') ? buf.length : gzipSync(buf, { level: 9 }).length;
}
if (raw / 1024 > BUDGET_KB) problems.push(`first-load bytes ${(raw / 1024).toFixed(1)} KB exceed the ${BUDGET_KB} KB budget`);

if (problems.length) {
  console.error(`build: Policy & Confidentiality Gate FAILED (${problems.length})\n${problems.join('\n')}`);
  rmSync(DIST, { recursive: true, force: true });
  console.error('build: dist/ removed so a blocked artifact cannot be published.');
  process.exit(1);
}
console.log(`build: dist/ ready · ${files.length} files · ${systems.length} deck systems · ${projects.length} MIT tools`);
console.log(`build: policy gate PASS (0 hits) · Concord2 figure once · zero third-party URLs`);
console.log(`build: first load ${(raw / 1024).toFixed(1)} KB raw, about ${(wire / 1024).toFixed(1)} KB over the wire (gzip text + woff2), budget ${BUDGET_KB} KB`);
