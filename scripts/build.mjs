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
import { loadLocalPolicy, scanText, formatHits, unlistedPdfFiles } from './policy.mjs';
import { verifyApprovedPdf } from './lib/approved-pdf.mjs';
import { resolveAsset, resolveApprovedPdf } from './lib/asset-paths.mjs';
import { verifyReceipt } from './lib/prepublish-receipt.mjs';
import { concordAdoption, concordFigure, countFigure, figureProblems } from './lib/metric.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
// The only PDF the site may ever publish. Anything else in the snapshot fails before dist/ is touched.
const APPROVED_PDF_PATHS = ['/assets/resume/Kelly-Seale-Startup-Brief-1Page.pdf'];
const BUDGET_KB = 450; // first-load bytes (HTML, CSS, JS, favicon, fonts, eager images), uncompressed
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
  receipt = verifyReceipt(ROOT);
  adoption = concordAdoption(ep.metric);
  assets = {
    rig: resolveAsset(lab.image?.src, { srcDir: SRC, distDir: DIST, prefix: 'assets/', extensions: ['.jpg', '.jpeg', '.png', '.webp'] }),
    portrait: aboutPortrait ? resolveAsset(aboutPortrait.src, { srcDir: SRC, distDir: DIST, prefix: 'assets/', extensions: ['.jpg', '.jpeg', '.png', '.webp'] }) : null,
    // Proof screenshots on tool cards: same pre-write containment checks, and only under assets/proof-*.
    proofs: [...commercial, ...projects].filter((p) => p.proof).map((p) => resolveAsset(p.proof.src, { srcDir: SRC, distDir: DIST, prefix: 'assets/proof-', extensions: ['.jpg', '.jpeg', '.png', '.webp'] })),
    pdf: resumePdf ? resolveApprovedPdf(resumePdf.path, { srcDir: SRC, distDir: DIST, allowedSitePaths: APPROVED_PDF_PATHS }) : null,
  };
} catch (e) {
  console.error(`build: ${e.message}`);
  console.error('build: stopped before writing anything.');
  process.exit(1);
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

// Deck systems: the employer product, live commercial products, every public MIT project (adding one to the data adds it here and to the grid), then the lab.
const systems = [
  { kind: 'employer', name: ep.name, meta: `${ep.affiliation} · co-built with ${ep.coBuilder}`, sum: ep.summary, flow: ep.flow, checks: ep.checks, agents: ep.agents, link: { label: ep.published, url: ep.url } },
  ...commercial.map((c) => ({ kind: 'commercial', id: c.id, name: c.name, meta: c.deckMeta, sum: c.summary, highlight: c.highlight, tags: c.tags, link: c.link,
    cards: [{ title: 'For players', items: c.forPlayers }, { title: 'For club directors', items: c.forDirectors }] })),
  ...projects.map((p) => ({ kind: 'mit', name: p.name, meta: `Personal · ${p.license} · ${p.registry}`, sum: p.summary, flow: p.flow, checks: p.checks, cmd: p.install, repo: p.repo, live: p.link.label !== 'GitHub' ? p.link : null, registry: p.registry, plugins: p.plugins || null, proof: p.proof || null })),
  { kind: 'lab', name: lab.title, meta: lab.label, sum: lab.deckSummary, flow: lab.flow, checks: lab.checks, spec: [lab.device, `${lab.memory} unified memory`, lab.platform], note: lab.privacyNote },
];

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
// Commercial spotlight: a full-width card under the employer product. Private source, so the only outbound link is the live public guide.
const commercialHtml = commercial.map((c) => `
    <p class="split-label">Commercial product <span>Live in production</span></p>
    <article class="card lm" id="${esc(c.id)}">
      <header class="lm-head">
        <div><h3 translate="no">${esc(c.name)}</h3><p class="lm-prov">${esc(c.provenance)}</p></div>
        <ul class="lm-tags" aria-label="About this product">${c.tags.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
      </header>
      <a class="lm-shot" href="${esc(c.link.url)}" target="_blank" rel="noopener"><img src="${esc(c.proof.src)}" width="${c.proof.width}" height="${c.proof.height}" alt="${esc(c.proof.alt)}" loading="eager" decoding="async"><span class="sr-only"> (opens the ${esc(c.name)} ${esc(c.link.label)})</span></a>
      <div class="lm-body">
        <div class="lm-copy">
          <p>${esc(c.intro)}</p>
          <p class="lm-note">${esc(c.builderNote)}</p>
          <a class="btn-line" href="${esc(c.link.url)}" target="_blank" rel="noopener">${esc(c.link.label)} ${KSR.ico('i-ext')}</a>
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

const appData = { from: fromYear, to: toYear, palettes: PALETTES, systems, milestones, eras };

const values = {
  title: esc(site.title), description: esc(site.description), siteUrl: esc(site.url),
  ogAlt: esc(`kellyseale.com: ${site.heroLine1} ${site.heroLine2}`),
  name: esc(person.name), headline: esc(person.headline), employer: esc(person.affiliation.replace(/^At /, '')), location: esc(person.location),
  sinceYear: person.sinceYear, fromYear, toYear, github: esc(person.github), linkedin: esc(person.linkedin), email: esc(person.email),
  // Keep the last two words of the second hero line together, so it never ends on an orphan word.
  heroLine1: esc(site.heroLine1), heroLine2: esc(site.heroLine2).replace(/^(.*)\s+(\S+\s+\S+)$/, '$1 <span class="nw">$2</span>'), workNote: esc(site.workNote), contactLine: esc(site.contactLine),
  commercial: commercialHtml, productName: esc(ep.name), productIntro: esc(ep.intro), productMetric: esc(ep.metric), productUrl: esc(ep.url),
  coBuilder: esc(ep.coBuilder), worksWith: esc(ep.worksWith), published: esc(ep.published), agents: ep.agents.map(esc).join(' · '),
  portrait: aboutPortrait ? `<span class="about-portrait"><img src="${esc(aboutPortrait.src)}" width="${aboutPortrait.width}" height="${aboutPortrait.height}" alt="${esc(aboutPortrait.alt)}" loading="eager" decoding="async"></span>` : '',
  labScaleOut: esc(lab.scaleOut),
  labMemory: esc(lab.memory), labPlatform: esc(lab.platform), labChip: esc(lab.chip), labRuntime: esc(lab.runtime),
  shippedCount: systems.length - 1, systemCount: systems.length, toolCountWord: WORDS[projects.length] || projects.length,
  roleCount: roles.length, currentEra: esc(KSR.eraFor(appData, toYear).company),
  lede: esc(site.lede), stackTitle: esc(site.stack.title), stackNote: esc(site.stack.note), stackLayers, nameplate: esc(`${person.name.toUpperCase()} · AI SYSTEMS`), footNote: esc(site.footNote), selfCheckNote: esc(site.selfCheckNote), about: aboutHtml, shipped: shippedHtml,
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
// Public claims ledger: every number and release on the page, with the digests the workstation check signed off.
// verifiedAt is the newest verified fact date (benchmark run or release), so the same input always builds the same bytes.
const claims = {
  site: site.url,
  verifiedAt: [lab.benchmark.measuredOn, ...projects.map((p) => p.releasedOn)].sort().at(-1),
  prepublishReceipt: { profileSha256: receipt.profileSha256, pdfSha256: receipt.pdfSha256, policyHits: receipt.policyChecks.hits },
  ciWorkflow: `${person.github.replace(/\/$/, '')}/kellyseale-com/actions/workflows/deploy.yml`,
  employerProduct: { name: ep.name, affiliation: ep.affiliation, coBuilder: ep.coBuilder, metric: ep.metric, marketplaceUrl: ep.url },
  commercialProducts: commercial.map((c) => ({ id: c.id, name: c.name, client: c.client, visibility: 'live-commercial-private-repo', guideUrl: c.liveUrl })),
  flagships: projects.map((p) => ({ name: p.name, repo: p.repo, releaseRef: p.releaseRef, releasedOn: p.releasedOn, registry: p.registry, package: p.package, license: p.license })),
  rigBenchmark: {
    hardware: `${lab.device}, ${lab.chip} (${lab.platform}), ${lab.memory} unified memory`, runtime: lab.benchmark.runtime, measuredOn: lab.benchmark.measuredOn,
    quant: lab.benchmark.quant, numCtx: lab.benchmark.numCtx, temperature: lab.benchmark.temperature,
    runs: lab.benchmark.models.filter((m) => m.genTps !== undefined).map((m) => ({ model: m.label, tag: m.tag, generateTps: m.genTps, promptTps: m.promptTps })),
  },
  ...(resumePdf && { approvedBriefPdf: { publicPath: resumePdf.path, sha256: resumePdf.sha256, pages: resumePdf.pages } }),
};
write('proof.json', JSON.stringify(claims, null, 2) + '\n');
for (const f of readdirSync(path.join(SRC, 'assets', 'fonts'))) copyFileSync(path.join(SRC, 'assets', 'fonts', f), path.join(DIST, 'assets', 'fonts', f));
const og = path.join(SRC, 'assets', 'og-card.png');
if (!existsSync(og)) { console.error('build: src/assets/og-card.png is missing. Run node scripts/render-og.mjs.'); process.exit(1); }
copyFileSync(og, path.join(DIST, 'assets', 'og-card.png'));
mkdirSync(path.dirname(assets.rig.dest), { recursive: true });
copyFileSync(assets.rig.src, assets.rig.dest);
if (assets.portrait) copyFileSync(assets.portrait.src, assets.portrait.dest);
for (const p of assets.proofs) copyFileSync(p.src, p.dest);
// The one approved PDF: copied by exact path, then re-verified in dist/ (digest, pages, both extractors, links, metadata).
const allowedPdfPaths = resumePdf ? [resumePdf.path] : [];
const pdfProblems = [];
if (assets.pdf) {
  const out = assets.pdf.dest;
  mkdirSync(path.dirname(out), { recursive: true });
  copyFileSync(assets.pdf.src, out);
  try { verifyApprovedPdf(out, resumePdf); } catch (e) { pdfProblems.push(`approved PDF failed verification: ${e.message}`); }
}

// ---------- Policy & Confidentiality Gate ----------
const problems = [...pdfProblems];
const walk = (d) => readdirSync(d).flatMap((f) => { const p = path.join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = walk(DIST);
for (const rel of unlistedPdfFiles(DIST, files, { allowedPdfPaths })) problems.push(`unlisted PDF artifact: ${rel}`);
const TEXT = /\.(html|css|js|json|svg|txt|xml)$|CNAME$/;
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

// ---------- transfer budget ----------
// The About portrait and the proof screenshots (tool cards and commercial spotlight) load eagerly, so they count against the first-load budget.
const firstLoad = ['index.html', 'themes.css', 'site.css', 'app.js', 'favicon.svg', ...(assets.portrait ? [assets.portrait.rel] : []), ...assets.proofs.map((p) => p.rel), ...readdirSync(path.join(DIST, 'assets', 'fonts')).filter((f) => f.endsWith('.woff2')).map((f) => `assets/fonts/${f}`)];
let raw = 0, wire = 0;
for (const f of firstLoad) {
  const buf = readFileSync(path.join(DIST, f));
  raw += buf.length;
  wire += /\.(woff2|jpe?g|png|webp)$/.test(f) ? buf.length : gzipSync(buf, { level: 9 }).length;
}
if (raw / 1024 > BUDGET_KB) problems.push(`first-load bytes ${(raw / 1024).toFixed(1)} KB exceed the ${BUDGET_KB} KB budget`);

if (problems.length) {
  console.error(`build: Policy & Confidentiality Gate FAILED (${problems.length})\n${problems.join('\n')}`);
  rmSync(DIST, { recursive: true, force: true });
  console.error('build: dist/ removed so a blocked artifact cannot be published.');
  process.exit(1);
}
console.log(`build: dist/ ready · ${files.length} files · ${systems.length} deck systems · ${commercial.length} commercial · ${projects.length} MIT tools`);
console.log('build: prepublish receipt PASS · profile and PDF SHA-256 match the workstation zero-hit check');
console.log(`build: policy gate PASS (0 hits) · Concord2 figure ${figure} in the hero console and Shipped Work only (max 2 in HTML) · zero third-party URLs`);
console.log(`build: proof.json PASS · parses, 0 policy hits · ${commercial.length} commercial · ${projects.length} flagships · verifiedAt ${claims.verifiedAt}`);
if (resumePdf) console.log(`build: approved PDF PASS · ${resumePdf.path} · sha256 ${resumePdf.sha256} · ${resumePdf.pages} page · both extractors · 0 unlisted PDFs`);
console.log(`build: first load ${(raw / 1024).toFixed(1)} KB raw, about ${(wire / 1024).toFixed(1)} KB over the wire (gzip text; fonts and images as-is), budget ${BUDGET_KB} KB`);
