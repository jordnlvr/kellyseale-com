#!/usr/bin/env node
// build: data/profile.public.json + src/ -> dist/ (static, pre-rendered, zero third-party requests).
//
//   node scripts/build.mjs
//
// Deterministic: same input, same bytes. Ends with the Policy & Confidentiality Gate and a cold-load
// budget check. Any hit exits 1, so CI never deploys a bad artifact.
//
// CSS and JS ship byte-for-byte as written in src/ (no minifier, no regex stripping): dist/app.js is render.js,
// one newline, then app.js; themes.css and site.css are copied unchanged. `node --check` then runs on dist/app.js.
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, statSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLocalPolicy, scanText, formatHits, unlistedPdfFiles } from './policy.mjs';
import { verifyApprovedPdf } from './lib/approved-pdf.mjs';
import { resolveAsset, resolveApprovedPdf, resolveMedia } from './lib/asset-paths.mjs';
import { verifyReceipt } from './lib/prepublish-receipt.mjs';
import { concordAdoption, concordFigure, countFigure, figureProblems, FIGURE_LIMITS } from './lib/metric.mjs';
import { parseSpec, renderCaseStudy } from './lib/case-study.mjs';
import { deriveClaims, fillClaims } from './lib/claims.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
// The only PDF the site may ever publish. Anything else in the snapshot fails before dist/ is touched.
const APPROVED_PDF_PATHS = ['/assets/resume/Kelly-Seale-Startup-Brief-1Page.pdf'];
// Cold load: 100% of the bytes Chrome fetches at 1440x900 before any interaction, uncompressed, zero exclusions
// (HTML, CSS, JS, favicon, every font, every eager image including the rig photo). verify-prod.mjs enforces the same
// number against real browser responses. v3.7: the Concord2 demo poster is the default console's visible stage, so it counts.
// The tour MP4s/VTTs and the other console-*.jpg screenshots must stay at 0 bytes until clicked.
const BUDGET_KB = 550;
const CASE_PROOFS = ['assets/proof-lathe-console.jpg', 'assets/proof-lathe-worlds.jpg', 'assets/proof-lintel-native.jpg', 'assets/proof-lintel-states.jpg', 'assets/proof-lintel-poster.jpg'];
// Case-study-only click-to-play media (not on the home page, so never in the cold load): explicit allowlist.
const CASE_MEDIA = ['assets/lintel-demo.mp4', 'assets/lintel-demo.vtt'];
const KIT_FONTS = ['kits/lathe/fonts/Geist-Variable.woff2', 'kits/lathe/fonts/GeistMono-Variable.woff2', 'kits/lathe/fonts/InstrumentSerif-Italic.woff2'];
const walkRel = (dir, pre = '') => readdirSync(dir).sort().flatMap((f) => statSync(path.join(dir, f)).isDirectory() ? walkRel(path.join(dir, f), `${pre}${f}/`) : [`${pre}${f}`]);
const read = (p) => readFileSync(path.join(SRC, p), 'utf8');
loadLocalPolicy();

// ---------- data ----------
const data = JSON.parse(readFileSync(path.join(ROOT, 'data', 'profile.public.json'), 'utf8'));
const { site, person, employerProduct: ep, commercial = [], projects, lab, about, aboutPortrait, resumePdf, milestones, roles, eras, writing } = data;
for (const k of ['site', 'person', 'employerProduct', 'projects', 'lab', 'about', 'milestones', 'roles', 'eras', 'writing']) {
  if (data[k] == null) { console.error(`build: profile.public.json is missing "${k}". Run scripts/sync-facts.mjs.`); process.exit(1); }
}

// ---------- prepublish receipt + asset paths: every check runs before any directory or file write ----------
// CI never sees the private resume or policy. The committed receipt proves the workstation ran them with zero hits
// against these exact profile and PDF bytes, so a hand edit to either fails closed here.
let assets, receipt, adoption;
try {
  // Size-cap and signature-check the source PDF BEFORE verifyReceipt hashes it, so an oversized PDF is never read into memory.
  const pdf = resumePdf ? resolveApprovedPdf(resumePdf.path, { srcDir: SRC, distDir: DIST, allowedSitePaths: APPROVED_PDF_PATHS }) : null;
  receipt = verifyReceipt(ROOT, { pdfBytes: pdf?.bytes });
  adoption = concordAdoption(ep.metric); // short console line; throws without a figure and a Month YYYY date
  assets = {
    rig: resolveAsset(lab.image?.src, { srcDir: SRC, distDir: DIST, prefix: 'assets/', extensions: ['.jpg', '.jpeg', '.png', '.webp'] }),
    portrait: aboutPortrait ? resolveAsset(aboutPortrait.src, { srcDir: SRC, distDir: DIST, prefix: 'assets/', extensions: ['.jpg', '.jpeg', '.png', '.webp'] }) : null,
    // Proof screenshots on tool cards: same pre-write containment checks, and only under assets/proof-*.
    proofs: [...commercial, ...projects].filter((p) => p.proof).map((p) => resolveAsset(p.proof.src, { srcDir: SRC, distDir: DIST, prefix: 'assets/proof-', extensions: ['.jpg', '.jpeg', '.png', '.webp'] })),
    // Console media (screenshots, the voiced tours and captions, the Concord2 poster): allowlisted, contained, size-capped, sniffed.
    // Only the Concord2 poster loads with the page (it is the default console's stage); everything else waits for a click.
    media: [
      ...[...projects.filter((p) => p.consoleShot).map((p) => p.consoleShot.src), ...commercial.filter((c) => c.video).flatMap((c) => [c.video.src, c.video.captions]),
        ...(ep.video ? [ep.video.src, ep.video.captions] : [])]
        .map((rel) => resolveMedia(rel, { srcDir: SRC, distDir: DIST })),
      ...(ep.video ? [resolveAsset(ep.video.poster, { srcDir: SRC, distDir: DIST, prefix: 'assets/', extensions: ['.jpg'], allowlist: ['assets/console-concord2-poster.jpg'] })] : []),
    ],
    pdf,
    // Self-hosted fonts and their licenses, and the social card: same containment, pre-read cap and signature checks.
    fonts: readdirSync(path.join(SRC, 'assets', 'fonts')).sort().map((f) => resolveAsset(`assets/fonts/${f}`, { srcDir: SRC, distDir: DIST, prefix: 'assets/fonts/', extensions: ['.woff2', '.txt'] })),
    // Case-study-only proof screenshots (not on the home page, so not in the cold load): explicit allowlist.
    caseProofs: CASE_PROOFS.map((rel) => resolveAsset(rel, { srcDir: SRC, distDir: DIST, prefix: 'assets/proof-', extensions: ['.jpg'], allowlist: CASE_PROOFS })),
    caseMedia: CASE_MEDIA.map((rel) => resolveAsset(rel, { srcDir: SRC, distDir: DIST, prefix: 'assets/', extensions: ['.mp4', '.vtt'], allowlist: CASE_MEDIA })),
    // Hosted kit showcase (/kits/lathe/): the built site of the MIT Lathe kit, every file contained, capped and sniffed.
    // Its three OFL variable fonts are allowlisted at a 96 KB cap; everything else is UTF-8 text under 128 KB.
    kit: walkRel(path.join(SRC, 'kits', 'lathe')).map((r) => `kits/lathe/${r}`).map((rel) => KIT_FONTS.includes(rel)
      ? resolveAsset(rel, { srcDir: SRC, distDir: DIST, prefix: 'kits/lathe/fonts/', extensions: ['.woff2'], allowlist: KIT_FONTS, maxBytes: 96 * 1024 })
      : resolveAsset(rel, { srcDir: SRC, distDir: DIST, prefix: 'kits/lathe/', extensions: ['.html', '.css', '.js', '.json', '.md', '.svg', '.txt'] })),
    og: existsSync(path.join(SRC, 'assets', 'og-card.png'))
      ? resolveAsset('assets/og-card.png', { srcDir: SRC, distDir: DIST, prefix: 'assets/', extensions: ['.png'], allowlist: ['assets/og-card.png'] })
      : (() => { throw new Error('src/assets/og-card.png is missing. Run node scripts/render-og.mjs.'); })(),
  };
  // Full approved-PDF inspection on the exact size-checked source buffer before dist/ exists: byte cap, %PDF- signature,
  // SHA-256 against the approval, page count and anchors, links, metadata, and both extractors (pypdf + PyMuPDF). Re-run on dist/ below.
  if (assets.pdf) {
    verifyApprovedPdf(assets.pdf.src, resumePdf, { bytes: assets.pdf.bytes });
  }
} catch (e) {
  console.error(`build: ${e.message}`);
  console.error('build: stopped before writing anything.');
  process.exit(1);
}

// Shared renderer: build.mjs pre-renders with the exact render.js bytes the browser runs.
const renderSrc = read('render.js');
const appSrc = read('app.js');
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

// ---------- claims gate: every measured figure in the hero, #notes, spinouts, contact and commercial copy ----------
// Copy carries {ns.key} placeholders; scripts/lib/claims.mjs derives each phrase (number, unit, denominator) from the
// field-note specs, the build ledger and the case-study specs, cross-checked against itself. A typed number, a swapped
// ratio or an unknown key stops the build here, before dist/ is touched.
try {
  const spec = (p) => JSON.parse(read(p));
  const claims = deriveClaims({ crossProviderReview: spec('notes/cross-provider-review.json'), crewRunLength: spec('notes/crew-run-length.json'), buildTrace: spec('lab/build-trace.json'),
    lathe: spec('work/lathe.json'), lintel: spec('work/lintel.json'), leaguemanage: spec('work/leaguemanage.json'), sinceYear: person.sinceYear, toYear });
  const fillIn = (o, keys, where) => { for (const k of keys) if (o[k] !== undefined) o[k] = fillClaims(o[k], claims, `${where}.${k}`); };
  site.stats.forEach((st, i) => fillIn(st, ['value', 'label', 'note'], `site.stats[${i}]`));
  if (site.heroProofLink) fillIn(site.heroProofLink, ['label'], 'site.heroProofLink');
  fillIn(site.bio, ['short', 'full', 'aside'], 'site.bio');
  fillIn(site.notes, ['title', 'note', 'toolsLabel'], 'site.notes');
  fillIn(site.notes.trace, ['label'], 'site.notes.trace');
  site.notes.cards.forEach((c, i) => fillIn(c, ['figure', 'figureNote', 'summary'], `site.notes.cards[${i}]`));
  fillIn(site.spinouts, ['title'], 'site.spinouts');
  site.spinouts.items.forEach((s, i) => { fillIn(s, ['name', 'body'], `site.spinouts.items[${i}]`); s.tags = s.tags.map((tg, j) => fillClaims(tg, claims, `site.spinouts.items[${i}].tags[${j}]`)); });
  fillIn(site.contact, ['lead'], 'site.contact');
  site.contact.topics.forEach((tp, i) => fillIn(tp, ['title', 'body'], `site.contact.topics[${i}]`));
  commercial.forEach((c) => fillIn(c, ['summary', 'intro'], `commercial.${c.id}`));
} catch (e) { console.error(`build: ${e.message}`); console.error('build: stopped before writing anything.'); process.exit(1); }

// The voiced tour (if any): played in place on click, with the spotlight image as its poster. Nothing loads before the click.
function tourOf(c) {
  if (!c.video) return null;
  return { src: c.video.src, vtt: c.video.captions, poster: c.proof.src, w: c.proof.width, h: c.proof.height, alt: c.proof.alt,
    label: `Watch ${c.video.seconds}s tour`, pill: 'Audio + CC', title: `${c.name} product tour, ${c.video.seconds} seconds, with narration and English captions` };
}
// Width and height of a baseline or progressive JPEG (the first SOFn marker), so the poster reserves its exact box.
function jpegSize(buf) {
  for (let i = 2; i + 9 < buf.length;) {
    if (buf[i] !== 0xFF) break;
    const m = buf[i + 1], len = buf.readUInt16BE(i + 2);
    if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
    i += 2 + len;
  }
  throw new Error('JPEG size not found');
}
// The Concord2 demo (if any): the hero console's default stage is its 16:9 poster with the same play overlay as LeagueManage,
// and the Shipped Work card has a collapsed player. The MP4 and captions are only button data until someone presses Play.
function demoOf(p) {
  if (!p.video) return null;
  const poster = assets.media.find((m) => m.rel === p.video.poster);
  return { src: p.video.src, vtt: p.video.captions, poster: p.video.poster, ...jpegSize(poster.bytes), alt: `Opening frame of the ${p.name} demo: one request, a whole feature (data model, pages, logic, security).`,
    seconds: p.video.seconds, label: p.video.label, pill: 'Audio + CC', title: `${p.name} demo, ${p.video.seconds} seconds, with narration and English captions` };
}
// The rig's spec strip: every figure comes from the verified lab facts (fastest measured generation run).
function labStrip() {
  const top = lab.benchmark.models.filter((m) => m.genTps !== undefined).sort((a, b) => b.genTps - a.genTps)[0];
  return [lab.device, `${lab.memory} unified`, ...(top ? [`${Number(top.genTps).toFixed(1)} tok/s ${top.label.split(' ')[0]}`] : []), lab.deckScaleOut || lab.scaleOut];
}
// Deck systems: the employer product, live commercial products, every public MIT project (adding one to the data adds it here and to the grid), then the lab.
const systems = [
  { kind: 'employer', name: ep.name, badge: 'Production', meta: ep.affiliation, credit: `Co-built with ${ep.coBuilder}.`, agents: ep.agents, link: { label: ep.published, url: ep.url }, video: demoOf(ep), ...(!ep.video && { sum: ep.summary }) },
  ...commercial.map((c) => ({ kind: 'commercial', id: c.id, name: c.name, badge: 'Production', meta: c.deckMeta, link: c.link, video: tourOf(c) })),
  ...projects.map((p) => ({ kind: 'mit', name: p.name, badge: 'Open Source', meta: `Personal open source · ${p.registry}`, sum: p.summary, line: p.deckLine || p.summary, shot: p.consoleShot || p.proof || null, takeaway: p.takeaway || null, flow: p.flow, checks: p.checks, cmd: p.install, repo: p.repo, live: p.link.label !== 'GitHub' ? p.link : null, registry: p.registry, plugins: p.plugins || null, proof: p.proof || null })),
  { kind: 'lab', name: lab.title, badge: 'Lab', meta: lab.deckMeta || lab.label, image: lab.image, strip: labStrip(), note: lab.privacyNote },
];
// The browser only needs what panelSystem draws for each kind (smaller inline JSON, same first-load budget).
const DECK_KEYS = { employer: ['credit', 'agents', 'link', 'video', 'sum'], commercial: ['id', 'link', 'video'], mit: ['line', 'shot', 'takeaway', 'cmd', 'repo', 'live', 'plugins', 'checks'], lab: ['image', 'strip', 'note'] };
const deckView = (s) => Object.fromEntries(['kind', 'name', 'badge', 'meta', ...DECK_KEYS[s.kind]].filter((k) => s[k] != null && !(s.kind === 'mit' && k === 'checks' && !s.plugins)).map((k) => [k, s[k]]));

// ---------- HTML pieces ----------
const GROUPS = { ...(commercial.length && { 1: commercial.length > 1 ? 'Commercial products' : 'Commercial product' }), [1 + commercial.length]: 'Personal open source', [systems.length - 1]: 'Personal lab' };
const snavList = systems.map((s, i) =>
  (GROUPS[i] && i > 0 ? `<li class="snav-group">${GROUPS[i]}</li>` : '') +
  `<li><button type="button" data-sys="${i}" aria-current="${i === 0 ? 'true' : 'false'}">${KSR.ico(s.kind === 'lab' ? 'i-chip' : 'i-sq')}<span translate="no">${esc(s.name)}</span></button></li>`).join('');
const sysList = systems.slice(0, -1).map((s, i) => `<li><button type="button" data-sys="${i}" aria-current="${i === 0 ? 'true' : 'false'}" translate="no">${esc(s.name)}</button></li>`).join('');
const swatches = PALETTES.map((p, i) => `<button class="swatch" type="button" data-p="${p.id}" style="--c: var(--sw-${p.id})" aria-pressed="${i === 0}" aria-label="${p.name} palette" title="${p.name}"><i></i></button>`).join('');
const dialDots = PALETTES.map((p, i) => `<i class="${i === 0 ? 'on' : ''}" style="--c: var(--sw-${p.id}); --a: ${i * 72}deg"></i>`).join('');
const faderTicks = milestones.map((m) => `<i style="left:${(((m.start - fromYear) / (toYear - fromYear)) * 100).toFixed(3)}%"></i>`).join('');
const WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const fmtDate = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
// Recently shipped: verified release refs and dates from the manifest, newest first. No unreleased promises.
const shippedHtml = [...projects].sort((a, b) => b.releasedOn.localeCompare(a.releasedOn)).map((p) =>
  `<li><time datetime="${esc(p.releasedOn)}">${esc(fmtDate(p.releasedOn))}</time><span class="n" translate="no">${esc(p.name)}</span><code translate="no">${esc(p.releaseRef)}</code></li>`).join('');
const aboutHtml = about.map((p, i) => `<p${i === about.length - 1 ? ' class="own"' : ''}>${esc(p)}</p>`).join('');
const fmtTps = (n) => Number(n).toFixed(1);
const benchRows = lab.benchmark.models.map((m) => `<tr><th scope="row"><b>${esc(m.label)}</b><code translate="no">${esc(m.tag)}</code></th><td data-k="Type">${esc(m.arch)}</td>` +
  (m.genTps === undefined ? `<td colspan="2" class="use" data-k="Use">${esc(m.use)}</td>` : `<td data-k="Generate"><b>${fmtTps(m.genTps)}</b> tok/s</td><td data-k="Prompt">${fmtTps(m.promptTps)} tok/s</td>`) + '</tr>').join('');
const traceHtml = lab.trace.steps.map((st, i) => `<li><span class="n" aria-hidden="true">${i + 1}</span><h4>${esc(st.title)}</h4><p>${esc(st.body)}</p>` +
  (st.tools.length ? `<div class="trace-tools">${st.tools.map((t) => `<a href="${esc(t.url)}" target="_blank" rel="noopener" translate="no">${KSR.ico('i-gh')}${esc(t.name)}</a>`).join('')}</div>` : '') + '</li>').join('');
// "Stack I own": eight static machined layers, links to on-page sections or public facts, or a quiet tag.
const stackLayers = site.stack.layers.map((l, i) => {
  const links = (l.links || []).map((k) => k.url.startsWith('#')
    ? `<a class="ly-link" href="${esc(k.url)}">${esc(k.label)}</a>`
    : `<a class="ly-link" href="${esc(k.url)}" target="_blank" rel="noopener" translate="no">${esc(k.label)}${KSR.ico('i-ext')}</a>`).join('');
  return `<li><span class="ly-n" aria-hidden="true">${String(i + 1).padStart(2, '0')}</span><div class="ly-t"><h4>${esc(l.title)}</h4><p>${esc(l.body)}</p></div>` +
    `<div class="ly-x">${links || `<span class="ly-tag">${esc(l.tag)}</span>`}</div></li>`;
}).join('');
// Commercial spotlight: a full-width card under the employer product. Private source, so the outbound links are the live public hub and guide.
// The play overlay on the hero image is the single tour trigger; the action row holds the case study first, then the two public links.
// A commercial product with a published case study links to it first in its action row (the build checks the slug exists in CASES below).
const CASE_STUDY_FOR = { 'league-manage': '/work/leaguemanage/' };
const commercialHtml = commercial.map((c) => `
    <p class="split-label">Commercial product <span>Live in production</span></p>
    <article class="card lm" id="${esc(c.id)}">
      <header class="lm-head">
        <div><div class="h-row"><h3 translate="no">${esc(c.name)}</h3>${KSR.badge('Production')}</div><p class="lm-prov">${esc(c.provenance)}</p></div>
        <ul class="lm-tags" aria-label="About this product">${c.tags.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
      </header>
      <div class="lm-shot tour-host">
        <a class="lm-shot-link" href="${esc(c.link.url)}" target="_blank" rel="noopener"><img src="${esc(c.proof.src)}" width="${c.proof.width}" height="${c.proof.height}" alt="${esc(c.proof.alt)}" loading="eager" decoding="async"><span class="sr-only"> (opens the ${esc(c.name)} ${esc(c.link.label)})</span></a>${c.video ? KSR.tourButton(tourOf(c), 'tour-play', null, true) : ''}
      </div>
      <div class="lm-body">
        <div class="lm-copy">
          <p>${esc(c.intro)}</p>
          <p class="lm-note">${esc(c.builderNote)}</p>
          <div class="lm-acts"><span class="lm-links">${CASE_STUDY_FOR[c.id] ? `<a class="btn-line" href="${CASE_STUDY_FOR[c.id]}">Case study</a>` : ''}${c.clubHub ? `<a class="btn-line" href="${esc(c.clubHub.url)}" target="_blank" rel="noopener">${esc(c.clubHub.label)} ${KSR.ico('i-ext')}</a>` : ''}<a class="btn-line" href="${esc(c.link.url)}" target="_blank" rel="noopener">${esc(c.link.label)} ${KSR.ico('i-ext')}</a></span></div>
        </div>
        <ol class="lm-points">${c.highlights.map((h, i) => `<li><span class="n" aria-hidden="true">${i + 1}</span><div><h4>${esc(h.title)}</h4><p>${esc(h.body)}</p></div></li>`).join('')}</ol>
      </div>
    </article>
`).join('');
const pdfHref = resumePdf ? resumePdf.path.slice(1) : '';
const writingHtml = writing.length ? `
<section class="band" id="writing" aria-labelledby="writing-title">
  <div class="wrap">
    <div class="sec-head"><h2 class="sec" id="writing-title">Writing</h2></div>
    <div class="card"><ol class="posts">${writing.map((w) => `<li><time datetime="${esc(w.date)}">${esc(fmtDate(w.date))}</time><div><a href="${esc(w.url)}">${esc(w.title)}</a>${w.summary ? `<p>${esc(w.summary)}</p>` : ''}</div></li>`).join('')}</ol></div>
  </div>
</section>
` : '';

// The hero headline and OG alt text share the thesis's first sentence.
const firstSentence = (t) => (/^[^.]*\./.exec(String(t)) || [String(t)])[0].trim();
const thesis = site.thesis.trim();
const heroLead = firstSentence(thesis);
const leadSplit = heroLead.indexOf(', and ');
const heroLeadA = leadSplit < 0 ? heroLead : heroLead.slice(0, leadSplit + 1);
const heroLeadB = leadSplit < 0 ? '' : heroLead.slice(leadSplit + 2);
const heroRest = thesis.slice(heroLead.length).trim();

// The download stat reuses the resume metric (figure and month), so bumping the resume moves the meter too.
const metricDate = /as of ([A-Z][a-z]+) (\d{4})/.exec(ep.metric);
if (!metricDate) throw new Error('Concord2 metric has no "as of Month YYYY" date for the hero download stat');
const meterMonth = `${metricDate[1].slice(0, 3)} ${metricDate[2]}`;
const fill = (s) => String(s).replace('{figure}', () => concordFigure(ep.metric)).replace('{monthYear}', () => meterMonth);
const statsHtml = site.stats.map((st) => `<li><a class="meter" href="${esc(st.href)}"><b>${esc(fill(st.value))}</b><span class="m-lbl">${esc(st.label)}</span>${st.note ? `<span class="m-note">${esc(fill(st.note))}</span>` : ''}</a></li>`).join('');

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
    ...commercial.map((c) => ({ '@type': 'SoftwareApplication', name: c.name, description: c.summary, applicationCategory: 'SportsApplication', operatingSystem: 'Web', url: c.liveUrl, author: { '@id': personId } })),
    ...projects.map((p) => ({ '@type': 'SoftwareSourceCode', name: p.name, description: p.summary, codeRepository: p.repo, license: 'https://opensource.org/licenses/MIT', programmingLanguage: p.stack.split(',')[0].trim(), author: { '@id': personId } })),
  ],
};
const safeJson = (o) => JSON.stringify(o).replace(/</g, '\\u003c');

const appData = { from: fromYear, to: toYear, palettes: PALETTES, systems: systems.map(deckView), milestones, eras };

// ---------- case studies (/work/<slug>/ + /work/<slug>.md) ----------
// One strictly validated JSON spec renders both the page and its Markdown view (no Markdown parser), so they cannot drift.
// Images must be proof screenshots or the Concord2 poster, and video/captions the Concord2 or commercial tours, all of which already
// passed resolveAsset/resolveMedia above and ship to dist/. Build-time facts (the Concord2 adoption metric) are filled
// into {{placeholders}} before validation, so the case study and the home page always quote the same sentence.
// Each spec's slug must name the paths written below, and work.css is read here, so a wrong slug or a missing or
// unreadable stylesheet stops the build before the existing dist/ is removed.
const caseAssets = new Set([...[...commercial, ...projects].filter((p) => p.proof).map((p) => `/${p.proof.src}`), ...(ep.video ? [`/${ep.video.poster}`] : []), ...CASE_PROOFS.map((r) => `/${r}`)]);
const caseMedia = new Set([...(ep.video ? [`/${ep.video.src}`, `/${ep.video.captions}`] : []), ...commercial.filter((c) => c.video).flatMap((c) => ['/' + c.video.src, '/' + c.video.captions]), ...CASE_MEDIA.map((r) => `/${r}`)]);
const CASES = [{ slug: 'merge-gates', vars: {} }, { slug: 'concord2', vars: { concordMetric: ep.metric } }, { slug: 'leaguemanage', vars: {} }, { slug: 'lathe', vars: {} }, { slug: 'lintel', vars: {} }];
for (const href of Object.values(CASE_STUDY_FOR)) if (!CASES.some((c) => href === `/work/${c.slug}/`)) { console.error(`build: ${href} is linked from the home page but is not a case study`); process.exit(1); }
// Field notes (/notes/<slug>/ + .md) use the same validated spec, template and stylesheet as the case studies.
const NOTES = ['crew-run-length', 'cross-provider-review'];
let caseStudies, fieldNotes, workCss, labTrace;
try {
  caseStudies = CASES.map(({ slug, vars }) => {
    const spec = parseSpec(read(`work/${slug}.json`), vars);
    const cs = renderCaseStudy(spec, { template: read('work/case-study.html'), siteUrl: site.url, author: person.name, validAssets: caseAssets, validMedia: caseMedia });
    if (cs.mdHref !== `/work/${slug}.md`) throw new Error(`case study slug must be "${slug}" to match its dist/ paths (got ${JSON.stringify(cs.mdHref)})`);
    // Figure caps for this page and its Markdown, checked here so an over-cap spec stops before dist/ is removed.
    // The full-dist/ cap check below still runs on every written file.
    const fig = concordFigure(ep.metric);
    for (const [rel, body] of [[`work/${slug}/index.html`, cs.html], [`work/${slug}.md`, cs.md]]) {
      const n = countFigure(body, fig), { min = 0, max = 0 } = FIGURE_LIMITS[rel] || {};
      if (n > max || n < min) throw new Error(`the Concord2 download figure ${fig} appears ${n} times in ${rel}; allowed ${min} to ${max}`);
    }
    return { slug, title: spec.title, description: spec.description, ...cs };
  });
  fieldNotes = NOTES.map((slug) => {
    const spec = parseSpec(read(`notes/${slug}.json`));
    const n = renderCaseStudy(spec, { template: read('work/case-study.html'), siteUrl: site.url, author: person.name, validAssets: caseAssets, validMedia: caseMedia, base: 'notes' });
    if (n.mdHref !== `/notes/${slug}.md`) throw new Error(`field note slug must be "${slug}" to match its dist/ paths (got ${JSON.stringify(n.mdHref)})`);
    return { slug, title: spec.title, description: spec.description, ...n };
  });
  try { workCss = read('work/work.css'); } catch (e) { throw new Error(`src/work/work.css is missing or unreadable (${e.code || e.message})`); }
  try {
    labTrace = {
      html: read('lab/build-trace.html'),
      css: read('lab/build-trace.css'),
      js: read('lab/build-trace.js'),
      json: readFileSync(path.join(SRC, 'lab', 'build-trace.json')),
    };
  } catch (e) { throw new Error(`src/lab/build-trace.* is missing or unreadable (${e.code || e.message})`); }
} catch (e) { console.error(`build: ${e.message}`); console.error('build: stopped before writing anything.'); process.exit(1); }

// ---------- #notes band, spinouts row, hero proof link ----------
const noteBySlug = Object.fromEntries(fieldNotes.map((n) => [n.slug, n]));
const N = site.notes;
const outLink = (k, cls) => /^https?:/.test(k.url)
  ? `<a class="${cls}" href="${esc(k.url)}" target="_blank" rel="noopener" translate="no">${esc(k.label)}${KSR.ico('i-ext')}</a>`
  : `<a class="${cls}" href="${esc(k.url)}" translate="no">${esc(k.label)}</a>`;
const notesCards = N.cards.map((c) => {
  const n = noteBySlug[c.slug];
  return `<article class="card note-card"><p class="note-fig"><b>${esc(c.figure)}</b><span>${esc(c.figureNote)}</span></p>` +
    `<h3>${esc(n.title)}</h3><p class="note-sum">${esc(c.summary)}</p>` +
    `<div class="note-acts"><a class="btn-line" href="/notes/${esc(c.slug)}/">Read field note</a><a class="btn-line" href="${esc(n.mdHref)}" type="text/markdown">Markdown</a></div></article>`;
}).join('');
const notesTools = N.tools.map((k) => `<li>${outLink(k, 'ly-link')}</li>`).join('');
const spinoutsHtml = site.spinouts.items.map((s) => `<article class="card spin"><div class="spin-head"><h4 translate="no">${esc(s.name)}</h4><ul class="spin-tags">${s.tags.map((tg) => `<li>${esc(tg)}</li>`).join('')}</ul></div>` +
  `<p>${esc(s.body)}</p><div class="spin-acts">${s.links.map((k) => `<a class="btn-line" href="${esc(k.url)}">${esc(k.label)}</a>`).join('')}</div></article>`).join('');

const values = {
  title: esc(site.title), description: esc(site.description), siteUrl: esc(site.url),
  ogAlt: esc(`kellyseale.com: ${heroLead}`),
  name: esc(person.name), headline: esc(person.headline), employer: esc(person.affiliation.replace(/^At /, '')), location: esc(person.location),
  sinceYear: person.sinceYear, fromYear, toYear, github: esc(person.github), linkedin: esc(person.linkedin), email: esc(person.email),
  heroLeadA: esc(heroLeadA), heroLeadB: esc(heroLeadB), heroRest: esc(heroRest), stats: statsHtml,
  badgeProduction: KSR.badge('Production'), badgeLab: KSR.badge('Lab'), bioShort: esc(site.bio.short), bioFull: esc(site.bio.full), bioAside: esc(site.bio.aside), workTitle: esc(site.workTitle), workNote: esc(site.workNote), contactTitle: esc(site.contact.title), contactLead: esc(site.contact.lead), contactTopics: site.contact.topics.map((t) => `<li><strong>${esc(t.title)}</strong><span>${esc(t.body)}</span></li>`).join(''),
  commercial: commercialHtml, productName: esc(ep.name), productIntro: esc(ep.intro), productMetric: esc(ep.metric), productUrl: esc(ep.url),
  productDemo: ep.video ? `<button type="button" class="btn-line is-tour" data-demo="card" aria-expanded="false" aria-controls="concord-demo">${KSR.ico('i-play', 'i-play')}<span class="demo-label">${esc(ep.video.label)}</span><span class="sr-only">, ${ep.video.seconds} seconds, with audio and captions</span></button>` : '',
  productDemoHost: ep.video ? '<div class="concord-demo tour-host" id="concord-demo" hidden></div>' : '',
  coBuilder: esc(ep.coBuilder), worksWith: esc(ep.worksWith), published: esc(ep.published), agents: ep.agents.map(esc).join(' · '),
  portrait: aboutPortrait ? `<span class="about-portrait"><img src="${esc(aboutPortrait.src)}" width="${aboutPortrait.width}" height="${aboutPortrait.height}" alt="${esc(aboutPortrait.alt)}" loading="eager" decoding="async"></span>` : '',
  labScaleOut: esc(lab.scaleOut),
  labMemory: esc(lab.memory), labPlatform: esc(lab.platform), labChip: esc(lab.chip), labRuntime: esc(lab.runtime),
  shippedCount: systems.length - 1, systemCount: systems.length, toolCountWord: WORDS[projects.length] || projects.length,
  roleCount: roles.length, currentEra: esc(KSR.eraFor(appData, toYear).company),
  stackTitle: esc(site.stack.title), stackNote: esc(site.stack.note), stackLayers, nameplate: esc(`${person.name.toUpperCase()} · AI SYSTEMS`), footNote: esc(site.footNote), selfCheckNote: esc(site.selfCheckNote), about: aboutHtml, shipped: shippedHtml,
  labTitle: esc(lab.title), labLabel: esc(lab.label), labNote: esc(lab.sectionNote).replace('on-demand', '<span class="nw">on-demand</span>'), labDevice: esc(lab.device),
  labImg: esc(lab.image.src), labImgW: lab.image.width, labImgH: lab.image.height, labImgAlt: esc(lab.image.alt), labImgCaption: esc(lab.image.caption),
  benchDate: esc(fmtDate(lab.benchmark.measuredOn)), benchIso: esc(lab.benchmark.measuredOn), benchRuntime: esc(lab.benchmark.runtime), benchQuant: esc(lab.benchmark.quant), benchCtx: lab.benchmark.numCtx,
  benchRows, pairedWith: lab.pairedWith.map(esc).join(', '), traceTitle: esc(lab.trace.title), traceNote: esc(lab.trace.note), trace: traceHtml,
  pdfLink: resumePdf ? `\n      <a class="quiet" href="${esc(pdfHref)}" type="application/pdf">${KSR.ico('i-doc')}${esc(resumePdf.label)}</a>` : '',
  sysList, snavList, swatches, dialDots, faderTicks, panel: KSR.panelSystem({ ...systems[0], adoption }),
  // Grid order keeps manifest rank, except proof-screenshot cards lead (one wide row) and a plugin collection (long install, plugin chips) takes a wide slot in the last row.
  tools: systems.filter((s) => s.kind === 'mit').sort((a, b) => (!!b.proof - !!a.proof) || (!!a.plugins - !!b.plugins)).map((s) => KSR.toolCard(s)).join(''),
  milestones: milestones.map(KSR.milestoneRow).join(''), roles: roles.map(KSR.roleRow).join(''),
  writing: writingHtml, writingNav: writing.length ? '\n      <a href="#writing">Writing</a>' : '',
  jsonld: safeJson(jsonld), data: safeJson(appData),
  heroProof: site.heroProofLink ? `<a class="hero-proof-link" href="${esc(site.heroProofLink.href)}">${esc(site.heroProofLink.label)}${KSR.ico('i-right')}</a>` : '',
  notesTitle: esc(N.title), notesNote: esc(N.note), notesTraceHref: esc(N.trace.href), notesTraceLabel: esc(N.trace.label), notesCards, notesToolsLabel: esc(N.toolsLabel), notesTools,
  spinoutsTitle: esc(site.spinouts.title), spinouts: spinoutsHtml,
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
write('app.js', `${renderSrc}\n${appSrc}`);
write('favicon.svg', read('favicon.svg'));
for (const cs of caseStudies) {
  mkdirSync(path.join(DIST, 'work', cs.slug), { recursive: true });
  write(`work/${cs.slug}/index.html`, cs.html);
  write(`work/${cs.slug}.md`, cs.md);
}
write('work/work.css', workCss);
for (const n of fieldNotes) {
  mkdirSync(path.join(DIST, 'notes', n.slug), { recursive: true });
  write(`notes/${n.slug}/index.html`, n.html);
  write(`notes/${n.slug}.md`, n.md);
}
mkdirSync(path.join(DIST, 'lab', 'build-trace'), { recursive: true });
write('lab/build-trace/index.html', labTrace.html);
write('lab/build-trace.css', labTrace.css);
write('lab/build-trace.js', labTrace.js);
write('lab/build-trace.json', labTrace.json);
// ---------- agent-native files (B4): /llms.txt, /mcp.json, and the Ctrl K command list ----------
// All three are generated from the same data as the pages, so a new case study or tool shows up everywhere at once.
const abs = (p) => new URL(p.replace(/^\//, ''), site.url).href;
const caseList = caseStudies.map((cs) => ({ title: cs.title, description: cs.description, page: cs.url, md: abs(cs.mdHref) }));
const noteList = fieldNotes.map((n) => ({ title: n.title, description: n.description, page: n.url, md: abs(n.mdHref) }));
const llms = [
  `# ${person.name}`, '',
  `> ${person.headline}. ${site.thesis}`, '',
  `${site.workNote} The site files below are Markdown or JSON, so an agent can read them without a browser. Each case study Markdown view is generated from the same spec as its page.`, '',
  '## Case studies', '',
  ...caseList.map((c) => `- [${c.title}](${c.md}): ${c.description}`), '',
  '## Field notes', '',
  ...noteList.map((c) => `- [${c.title}](${c.md}): ${c.description}`), '',
  '## Lab', '',
  `- [Recorded build trace](${abs('/lab/build-trace.json')}): redacted ledger behind ${abs('/lab/build-trace/')}. Spans, findings, and fixing commits from one build phase. No prompts or hosts.`,
  `- [Claims ledger](${abs('/proof.json')}): the figures and releases the home page quotes, with the SHA-256 hashes the prepublish check recorded.`, '',
  '## Open source', '',
  ...projects.map((p) => `- [${p.name}](${p.repo}): ${p.summary}`), '',
  '## Optional', '',
  `- [Resource manifest](${abs('/mcp.json')}): this index, the case-study and field-note Markdown, the build ledger, and the claims ledger in the shape of an MCP resources list. Static and read-only; no server runs there.`,
  `- [Home page](${site.url}): the full site, with a Ctrl K command palette.`,
  `- [GitHub](${person.github})`,
  `- [LinkedIn](${person.linkedin})`, '',
].join('\n');
const mcpManifest = {
  name: 'kellyseale.com',
  title: `${person.name}: public site resources`,
  version: [lab.benchmark.measuredOn, ...projects.map((p) => p.releasedOn)].sort().at(-1),
  description: 'Read-only resources for agents. This is a static file. No MCP server runs at this address. Each entry is a plain HTTPS URL in the shape of an MCP resources/list result, so a client with any fetch tool can read it.',
  transport: 'none (static file)',
  resources: [
    { uri: abs('/llms.txt'), name: 'llms.txt', title: 'Site index for language models', mimeType: 'text/plain', description: 'Short index of everything below.' },
    ...[...caseList, ...noteList].map((c) => ({ uri: c.md, name: c.md.split('/').pop(), title: c.title, mimeType: 'text/markdown', description: c.description })),
    { uri: abs('/lab/build-trace.json'), name: 'build-trace.json', title: 'Recorded build trace', mimeType: 'application/json', description: 'Redacted build ledger: spans, findings, fixing commits.' },
    { uri: abs('/proof.json'), name: 'proof.json', title: 'Claims ledger', mimeType: 'application/json', description: 'Figures and releases the home page quotes, with the SHA-256 hashes the prepublish check recorded.' },
  ],
};
const cmds = [
  ...[['Field notes', '/#notes', 'data measured evidence review runs'], ['About', '/#about', 'bio history'], [site.workTitle, '/#work', 'projects shipped'], ['Concord2 Terminal', '/#concord2', 'mendix'], ...commercial.map((c) => [c.name, '/#' + c.id, 'pickleball league']), ['AI rig', '/#lab', 'hardware benchmark local inference'], ['History', '/#builds', 'career timeline'], ['Contact', '/#contact', 'email reach']]
    .map(([label, href, keys]) => ({ label, kind: 'Section', href, keys })),
  ...caseList.map((c) => ({ label: c.title, kind: 'Case study', href: new URL(c.page).pathname, keys: 'work' })),
  ...caseList.map((c) => ({ label: `${c.title} as Markdown`, kind: 'File', href: new URL(c.md).pathname, keys: 'md text agent' })),
  ...noteList.map((c) => ({ label: c.title, kind: 'Field note', href: new URL(c.page).pathname, keys: 'notes data measured' })),
  ...noteList.map((c) => ({ label: `${c.title} as Markdown`, kind: 'File', href: new URL(c.md).pathname, keys: 'notes md text agent' })),
  { label: 'Recorded build trace', kind: 'Lab', href: '/lab/build-trace/', keys: 'ledger spans findings' },
  { label: 'Build ledger JSON', kind: 'File', href: '/lab/build-trace.json', keys: 'trace data agent' },
  { label: 'llms.txt', kind: 'File', href: '/llms.txt', keys: 'agent ai index' },
  { label: 'Resource manifest (mcp.json)', kind: 'File', href: '/mcp.json', keys: 'agent mcp' },
  { label: 'Claims ledger (proof.json)', kind: 'File', href: '/proof.json', keys: 'proof verify' },
  { label: 'Copy email address', kind: 'Action', act: 'copy', text: person.email, done: 'Email copied', keys: 'contact mail' },
  { label: 'Switch light or dark mode', kind: 'Action', act: 'theme', keys: 'theme dark light' },
  ...[...projects, ...(data.rigEvidence || [])].map((p) => ({ label: `${p.name} on GitHub`, kind: 'Repo', href: p.repo, keys: 'open source code' })),
  { label: 'GitHub profile', kind: 'Link', href: person.github, keys: 'code' },
  { label: 'LinkedIn', kind: 'Link', href: person.linkedin, keys: 'profile' },
];
write('llms.txt', llms);
write('mcp.json', JSON.stringify(mcpManifest, null, 2) + '\n');
write('cmdk.js', `var KS_CMDS = ${JSON.stringify(cmds)};\n${read('cmdk.js')}`);
write('cmdk-boot.js', read('cmdk-boot.js'));
write('CNAME', 'kellyseale.com\n');
write('.nojekyll', '');
write('robots.txt', `User-agent: *\nAllow: /\nSitemap: ${site.url}sitemap.xml\n`);
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.w3.org/2000/svg">\n`.replace('http://www.w3.org/2000/svg', 'http://www.sitemaps.org/schemas/sitemap/0.9') + `  <url><loc>${site.url}</loc></url>\n${[...caseStudies, ...fieldNotes].map((cs) => `  <url><loc>${cs.url}</loc></url>\n`).join('')}  <url><loc>${site.url}lab/build-trace/</loc></url>\n  <url><loc>${site.url}lab/build-trace.json</loc></url>\n</urlset>\n`);
// Public claims ledger: every number and release on the page, with the digests the workstation check signed off.
// verifiedAt is the newest verified fact date (benchmark run or release), so the same input always builds the same bytes.
const claims = {
  site: site.url,
  verifiedAt: [lab.benchmark.measuredOn, ...projects.map((p) => p.releasedOn)].sort().at(-1),
  prepublishReceipt: { profileSha256: receipt.profileSha256, pdfSha256: receipt.pdfSha256, policyHits: receipt.policyChecks.hits },
  ciWorkflow: `${person.github.replace(/\/$/, '')}/kellyseale-com/actions/workflows/deploy.yml`,
  employerProduct: { name: ep.name, affiliation: ep.affiliation, coBuilder: ep.coBuilder, metric: ep.metric, marketplaceUrl: ep.url, ...(ep.video && { tour: { video: `/${ep.video.src}`, captions: `/${ep.video.captions}`, seconds: ep.video.seconds } }) },
  commercialProducts: commercial.map((c) => ({ id: c.id, name: c.name, client: c.client, visibility: 'live-commercial-private-repo', guideUrl: c.liveUrl, ...(c.clubHub && { clubHubUrl: c.clubHub.url }), ...(c.video && { tour: { video: `/${c.video.src}`, captions: `/${c.video.captions}`, seconds: c.video.seconds } }) })),
  flagships: projects.map((p) => ({ name: p.name, repo: p.repo, releaseRef: p.releaseRef, releasedOn: p.releasedOn, registry: p.registry, package: p.package, license: p.license })),
  rigBenchmark: {
    hardware: `${lab.device}, ${lab.chip} (${lab.platform}), ${lab.memory} unified memory`, runtime: lab.benchmark.runtime, measuredOn: lab.benchmark.measuredOn,
    quant: lab.benchmark.quant, numCtx: lab.benchmark.numCtx, temperature: lab.benchmark.temperature,
    runs: lab.benchmark.models.filter((m) => m.genTps !== undefined).map((m) => ({ model: m.label, tag: m.tag, generateTps: m.genTps, promptTps: m.promptTps })),
  },
  ...(resumePdf && { approvedBriefPdf: { publicPath: resumePdf.path, sha256: resumePdf.sha256, pages: resumePdf.pages } }),
};
write('proof.json', JSON.stringify(claims, null, 2) + '\n');
// Every binary is written from the exact bytes the pre-write checks validated (never re-read from src/).
const put = (a) => { mkdirSync(path.dirname(a.dest), { recursive: true }); writeFileSync(a.dest, a.bytes); };
[...assets.fonts, assets.og, assets.rig, ...(assets.portrait ? [assets.portrait] : []), ...assets.proofs, ...assets.media, ...assets.caseProofs, ...assets.caseMedia, ...assets.kit].forEach(put);
// The one approved PDF: written by exact path, then re-verified in dist/ as defense in depth (digest, pages, both extractors, links, metadata).
const allowedPdfPaths = resumePdf ? [resumePdf.path] : [];
const pdfProblems = [];
if (assets.pdf) {
  put(assets.pdf);
  try { verifyApprovedPdf(assets.pdf.dest, resumePdf); } catch (e) { pdfProblems.push(`approved PDF failed verification in dist/: ${e.message}`); }
}
// Shipped JS sanity check: the exact dist/app.js and dist/lab/build-trace.js bytes must parse.
for (const jsRel of ['app.js', path.join('lab', 'build-trace.js'), 'cmdk.js', 'cmdk-boot.js']) {
  const syntax = spawnSync(process.execPath, ['--check', path.join(DIST, jsRel)], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  if (syntax.status !== 0) pdfProblems.push(`dist/${jsRel.replace(/\\/g, '/')} fails node --check: ${(syntax.stderr || syntax.error || '').toString().trim().split('\n')[0]}`);
}

// ---------- Policy & Confidentiality Gate ----------
const problems = [...pdfProblems];
const walk = (d) => readdirSync(d).flatMap((f) => { const p = path.join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = walk(DIST);
for (const rel of unlistedPdfFiles(DIST, files, { allowedPdfPaths })) problems.push(`unlisted PDF artifact: ${rel}`);
const TEXT = /\.(html|css|js|json|md|svg|txt|xml|vtt)$|CNAME$/;
for (const f of files.filter((f) => TEXT.test(f) && !/LICENSE-/.test(f))) {
  const rel = path.relative(DIST, f).replace(/\\/g, '/');
  const text = readFileSync(f, 'utf8');
  const hits = scanText(text, { allowedPdfPaths });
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
let figure = null;
try { figure = concordFigure(ep.metric); } catch (e) { problems.push(e.message); }
if (figure) {
  const counts = Object.fromEntries(files.filter((f) => TEXT.test(f)).map((f) => [path.relative(DIST, f).replace(/\\/g, '/'), countFigure(readFileSync(f, 'utf8'), figure)]));
  problems.push(...figureProblems(figure, counts));
}
// proof.json must parse back to the same ledger (the policy loop above already scanned it with zero hits).
try {
  const back = JSON.parse(readFileSync(path.join(DIST, 'proof.json'), 'utf8'));
  if (back.prepublishReceipt?.policyHits !== 0 || back.flagships?.length !== projects.length || back.commercialProducts?.length !== commercial.length) problems.push('proof.json does not match the verified snapshot');
} catch (e) { problems.push(`proof.json does not parse: ${e.message}`); }
const leftover = html.match(/\{\{\w+\}\}/g);
if (leftover) problems.push(`unfilled placeholders: ${leftover.join(', ')}`);

// ---------- cold-load budget ----------
// Everything the page fetches before interaction: no exclusions. The rig photo, About portrait, every proof
// screenshot (tool cards and commercial spotlight) and the Concord2 demo poster (the default console stage) are in the
// HTML as plain <img>, so Chrome fetches them on load.
const firstLoad = ['index.html', 'themes.css', 'site.css', 'app.js', 'cmdk-boot.js', 'favicon.svg', assets.rig.rel, ...(assets.portrait ? [assets.portrait.rel] : []), ...assets.proofs.map((p) => p.rel),
  ...(ep.video ? [ep.video.poster] : []), ...assets.fonts.filter((f) => f.rel.endsWith('.woff2')).map((f) => f.rel)];
let raw = 0, wire = 0;
for (const f of firstLoad) {
  const buf = readFileSync(path.join(DIST, f));
  raw += buf.length;
  wire += /\.(woff2|jpe?g|png|webp)$/.test(f) ? buf.length : gzipSync(buf, { level: 9 }).length;
}
if (raw / 1024 > BUDGET_KB) problems.push(`cold-load bytes ${(raw / 1024).toFixed(1)} KB exceed the ${BUDGET_KB} KB budget`);

if (problems.length) {
  console.error(`build: Policy & Confidentiality Gate FAILED (${problems.length})\n${problems.join('\n')}`);
  rmSync(DIST, { recursive: true, force: true });
  console.error('build: dist/ removed so a blocked artifact cannot be published.');
  process.exit(1);
}
console.log(`build: dist/ ready · ${files.length} files · ${systems.length} deck systems · ${commercial.length} commercial · ${projects.length} MIT tools`);
console.log('build: prepublish receipt PASS · profile and PDF SHA-256 match the workstation zero-hit check');
console.log(`build: policy gate PASS (0 hits) · Concord2 figure ${figure} in the hero meter, the hero console and the work card only (max 3 in HTML) · Concord2 case study page and .md (max 2 each) · zero third-party URLs`);
for (const n of fieldNotes) console.log(`build: field note PASS · /notes/${n.slug}/ (${n.words} words) + ${n.mdHref} from one validated spec`);
for (const cs of caseStudies) console.log(`build: case study PASS · ${cs.mdHref.replace(/\.md$/, '/')} (${cs.words} words) + ${cs.mdHref} from one validated spec`);
console.log(`build: proof.json PASS · parses, 0 policy hits · ${commercial.length} commercial · ${projects.length} flagships · verifiedAt ${claims.verifiedAt}`);
if (resumePdf) console.log(`build: approved PDF PASS · ${resumePdf.path} · sha256 ${resumePdf.sha256} · ${resumePdf.pages} page · both extractors · 0 unlisted PDFs`);
console.log(`build: assets PASS · ${[...assets.fonts, assets.og, assets.rig, ...(assets.portrait ? [assets.portrait] : []), ...assets.proofs, ...assets.media, ...(assets.pdf ? [assets.pdf] : [])].length} files size-capped before read and signature-checked before dist/ · CSS/JS shipped unmodified · node --check PASS`);
console.log(`build: cold load ${(raw / 1024).toFixed(1)} KB raw (${firstLoad.length} files, 0 exclusions), about ${(wire / 1024).toFixed(1)} KB over the wire (gzip text; fonts and images as-is), budget ${BUDGET_KB} KB`);
