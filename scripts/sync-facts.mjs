#!/usr/bin/env node
// sync-facts: private resume JSON + approved site copy -> data/profile.public.json
//
//   node scripts/sync-facts.mjs [--resume <path>] [--manifest <path>] [--benchmark <path>] [--snapshot-year <YYYY>] [--offline] [--check]
//
// Runs on Kelly's workstation only. CI never sees the private resume; it builds from the committed
// data/profile.public.json. Strict allowlist: every public field is named below. Anything else stays private.
// Fails closed (exit 1) on a missing fact, a mismatch between copy and resume, an unverified install
// command, or any forbidden term in the generated JSON. On success it also writes data/prepublish-receipt.json
// (public SHA-256 digests of the snapshot and approved PDF), which build.mjs requires before it builds.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLocalPolicy, normalizeText, scanText, formatHits } from './policy.mjs';
import { validatePortfolioManifest } from './lib/portfolio-manifest.mjs';
import { verifyApprovedPdf } from './lib/approved-pdf.mjs';
import { buildReceipt, RECEIPT_FILE } from './lib/prepublish-receipt.mjs';
import { concordAdoption, concordFigure, countFigure } from './lib/metric.mjs';
import { projectHeroCopy } from './lib/site-copy.mjs';
export { verifyApprovedPdf };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(`sync-facts: ${error.message}`);
    process.exitCode = 1;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const argVal = (key) => {
    const i = args.indexOf(key);
    if (i < 0) return null;
    if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`${key} requires a value.`);
    return args[i + 1];
  };
  const RESUME = argVal('--resume') || process.env.KS_RESUME_JSON || '';
  if (!RESUME) {
    console.error('sync-facts: pass --resume <path> or set KS_RESUME_JSON. CI builds from the committed data/profile.public.json instead.');
    process.exit(1);
  }
  const OFFLINE = args.includes('--offline');
  const CHECK_ONLY = args.includes('--check');
  const OUT = path.join(ROOT, 'data', 'profile.public.json');
  const snapshotYearArg = argVal('--snapshot-year');
  if (snapshotYearArg !== null && !/^[1-9]\d{3}$/.test(snapshotYearArg)) throw new Error('--snapshot-year must be a four-digit year.');
  const snapshotYear = snapshotYearArg === null ? new Date().getFullYear() : Number(snapshotYearArg);
  const manifestPath = argVal('--manifest') ?? process.env.KS_MANIFEST_JSON;
  const localPolicy = loadLocalPolicy();
  if (!manifestPath) throw new Error('pass --manifest <path> or set KS_MANIFEST_JSON. The portfolio manifest owns the project roster.');
  let roster;
  {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch {
      throw new Error('Cannot read or parse the configured portfolio manifest.');
    }
    roster = validatePortfolioManifest(manifest);
  }

  const errors = [];
  const fail = (msg) => errors.push(msg);
  const need = (cond, msg) => { if (!cond) fail(msg); return cond; };

  if (!existsSync(RESUME)) {
    console.error(`sync-facts: resume not found at ${RESUME}. This script runs on the workstation that holds the private resume.`);
    console.error('CI builds from the committed data/profile.public.json instead.');
    process.exit(1);
  }
  const resume = JSON.parse(readFileSync(RESUME, 'utf8'));
  const copy = JSON.parse(readFileSync(path.join(ROOT, 'data', 'site-copy.json'), 'utf8'));
  const master = resume?.variants?.master?.sections || [];
  const stripMd = (s) => String(s).replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*/g, '');
  const allBullets = master.filter((s) => s.type === 'experience').flatMap((s) => s.groups.flatMap((g) => g.roles.flatMap((r) => r.bullets || [])));

  // ---------- person ----------
  const p = resume.person || {};
  const contact = (re) => (p.contacts || []).find((c) => re.test(c.url))?.url;
  const email = (contact(/^mailto:/) || '').replace(/^mailto:/, '');
  const person = {
    name: p.name,
    headline: p.headline,
    location: p.location,
    email,
    github: contact(/github\.com\//),
    linkedin: contact(/linkedin\.com\/in\//),
    site: copy.site.url,
    affiliation: copy.site.affiliation,
    sinceYear: null,
  };
  need(person.name === 'Kelly Seale', 'person.name missing or changed');
  need(person.headline, 'person.headline missing');
  need(person.location === 'Destin, FL', `person.location must be the approved city only, got "${person.location}"`);
  need(email === 'kelly@kellyseale.com', `person.email must be the public site address, got "${email}"`);
  need(/^https:\/\/github\.com\/jordnlvr\/?$/.test(person.github || ''), 'person.github missing');
  need(/^https:\/\/www\.linkedin\.com\/in\/kellyseale\/?$/.test(person.linkedin || ''), 'person.linkedin missing');

  // ---------- roles (all verified roles, verbatim titles) ----------
  const MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
  function parseDates(s) {
    const clean = String(s).replace(/\(.*?\)/g, '').trim();
    const [a, b] = clean.split(/\s+-\s+/);
    const one = (x) => {
      if (!x) return null;
      if (/present/i.test(x)) return 'present';
      const m = /^(?:([A-Z][a-z]{2})\s+)?(\d{4})$/.exec(x.trim());
      if (!m) return undefined;
      return { year: +m[2], month: m[1] ? MONTHS[m[1]] : null };
    };
    return { start: one(a), end: one(b), concurrent: /concurrent/i.test(s) };
  }
  const ym = (d) => (d.month ? `${d.year}-${String(d.month).padStart(2, '0')}` : String(d.year));
  const roles = [];
  for (const sec of master.filter((s) => s.type === 'experience')) {
    for (const g of sec.groups) {
      const company = copy.companyDisplay[g.company] || g.company;
      for (const r of g.roles) {
        const d = parseDates(r.dates);
        if (!need(d.start && d.end, `role "${r.title}" has unparseable dates "${r.dates}"`)) continue;
        roles.push({
          title: r.title,
          company,
          start: ym(d.start),
          end: d.end === 'present' ? null : ym(d.end),
          startYear: d.start.year,
          endYear: d.end === 'present' ? null : d.end.year,
          current: d.end === 'present',
          concurrent: d.concurrent,
        });
      }
    }
  }
  need(roles.length >= 10, `expected at least 10 verified roles, found ${roles.length}`);
  person.sinceYear = Math.min(...roles.map((r) => r.startYear));
  need(person.sinceYear === 1994, `sinceYear should be 1994, derived ${person.sinceYear}`);
  const latestRoleYear = Math.max(...roles.map((r) => r.endYear ?? r.startYear));
  if (snapshotYearArg !== null && snapshotYear < latestRoleYear) throw new Error('--snapshot-year precedes verified career facts.');
  const thisYear = Math.max(latestRoleYear, roles.some((r) => r.current) ? snapshotYear : 0);

  // ---------- employer product (Concord2) ----------
  const ep = copy.employerProduct;
  const concordBullet = allBullets.find((b) => b.includes(ep.name));
  let employerProduct = null;
  if (need(concordBullet, `${ep.name} not found in resume`)) {
    const url = /\]\((https:\/\/marketplace\.mendix\.com\/link\/component\/\d+)\)/.exec(concordBullet)?.[1];
    const metric = /Mendix reported more than [\d,]+ Marketplace downloads as of [A-Z][a-z]+ \d{4}\./.exec(stripMd(concordBullet) + (stripMd(concordBullet).endsWith('.') ? '' : '.'))?.[0];
    const agentsRaw = /connecting (.+?) to live Mendix/.exec(stripMd(concordBullet))?.[1] || '';
    const agents = agentsRaw.split(/,\s*(?:and\s+)?|\s+and\s+/).map((s) => s.trim()).filter(Boolean);
    need(url, 'Concord2 Marketplace URL missing from resume');
    need(url === roster.employer.liveUrl && ep.coBuilder === roster.employer.coBuilder, 'Concord2 manifest attribution or Marketplace URL disagrees with the resume and approved copy');
    need(metric, 'Concord2 metric sentence missing from resume');
    if (metric) { try { concordAdoption(metric); } catch (e) { fail(e.message); } }
    need(stripMd(concordBullet).includes(ep.coBuilder), `co-builder ${ep.coBuilder} not in resume bullet`);
    need(JSON.stringify(agents) === JSON.stringify(ep.expectedAgents), `Concord2 agents changed in resume: ${agents.join(', ')}`);
    // Optional on-click demo: the exact allowlisted Concord2 MP4, WebVTT, and poster. The label's minutes must match the length.
    const ev = ep.video;
    if (ev) need(ev.src === 'assets/concord2-tour.mp4' && ev.captions === 'assets/concord2-tour.vtt' && ev.poster === 'assets/console-concord2-poster.jpg' &&
      Number.isInteger(ev.seconds) && ev.seconds >= 60 && ev.seconds <= 180 && ev.label === `Watch ${Math.round(ev.seconds / 60)}m demo`,
      `${ep.name} video needs the exact allowlisted concord2-tour MP4, VTT and poster, whole seconds (60 to 180) and a "Watch Nm demo" label that matches`);
    employerProduct = {
      name: ep.name,
      affiliation: copy.site.affiliation,
      coBuilder: ep.coBuilder,
      intro: ep.intro,
      summary: ep.summary,
      metric,
      agents,
      url,
      worksWith: ep.worksWith,
      published: ep.published,
      flow: ep.flow,
      checks: ep.checks,
      ...(ev && { video: { src: ev.src, captions: ev.captions, poster: ev.poster, seconds: ev.seconds, label: ev.label } }),
    };
  }

  // ---------- commercial products (live, private source; the manifest owns the client and the public link) ----------
  const commercialCopy = new Map((copy.commercialProducts || []).map((c) => [c.id, c]));
  const commercial = roster.commercial.map((project) => {
    const c = commercialCopy.get(project.id) || {};
    const s = (v) => typeof v === 'string' && v.trim().length > 0;
    const list = (v, n) => Array.isArray(v) && v.length === n && v.every(s);
    need(s(c.name) && s(c.deckMeta) && s(c.provenance) && s(c.summary) && s(c.highlight) && s(c.intro) && s(c.builderNote) && s(c.linkLabel),
      `${project.id} needs approved name, deck meta, provenance, summary, highlight, intro, builder note and link label`);
    need((list(c.tags, 1) || list(c.tags, 2)) && list(c.forPlayers, 3) && list(c.forDirectors, 3), `${project.id} needs one or two tags and three player and three director points`);
    need(Array.isArray(c.highlights) && c.highlights.length === 3 && c.highlights.every((h) => s(h?.title) && s(h?.body)), `${project.id} needs three highlights with a title and body`);
    const pf = c.proof;
    need(pf && /^assets\/proof-[a-z0-9-]+\.(jpg|jpeg|png|webp)$/.test(pf.src || '') && Number.isInteger(pf.width) && Number.isInteger(pf.height) && typeof pf.alt === 'string' && pf.alt.length >= 30,
      `${project.id} proof image needs an assets/proof-* src, integer width and height, and descriptive alt text`);
    // Optional voiced tour: an allowlisted MP4 + WebVTT pair under assets/, created in the page only on click.
    const v = c.video;
    if (v) need(/^assets\/[a-z0-9-]+-tour\.mp4$/.test(v.src || '') && v.captions === v.src.replace(/\.mp4$/, '.vtt') && Number.isInteger(v.seconds) && v.seconds > 0 && v.seconds <= 120,
      `${project.id} video needs an assets/*-tour.mp4 src, a matching .vtt captions file and whole seconds (max 120)`);
    // Optional second public link (the live club hub): https, same origin as the manifest's live URL.
    const hub = c.clubHub;
    if (hub) need(s(hub.label) && typeof hub.url === 'string' && /^https:\/\//.test(hub.url) && new URL(hub.url).origin === new URL(project.liveUrl).origin,
      `${project.id} club hub link needs a label and an https URL on the live product's origin`);
    return {
      id: project.id, name: c.name, client: project.client, liveUrl: project.liveUrl, releaseRef: project.releaseRef,
      tags: c.tags, deckMeta: c.deckMeta, provenance: c.provenance, summary: c.summary, highlight: c.highlight,
      forPlayers: c.forPlayers, forDirectors: c.forDirectors, intro: c.intro, highlights: c.highlights, builderNote: c.builderNote,
      link: { label: c.linkLabel, url: project.liveUrl },
      proof: pf && { src: pf.src, width: pf.width, height: pf.height, alt: pf.alt },
      ...(hub && { clubHub: { label: hub.label, url: hub.url } }),
      ...(v && { video: { src: v.src, captions: v.captions, seconds: v.seconds } }),
    };
  });
  for (const id of commercialCopy.keys()) need(commercial.some((p) => p.id === id), `commercial copy for ${id} has no commercial_spotlight entry in the manifest`);

  // ---------- projects ----------
  const resumeProjects = master.find((s) => s.type === 'projects')?.items || [];
  const projects = [];
  let rigEvidence;
  {
    const projectCopy = new Map(copy.projects.map((c) => [c.id ?? c.name, c]));
    const resumeById = new Map(resumeProjects.map((r) => [r.id ?? r.name, r]));
    const projectFacts = (project) => {
      const c = projectCopy.get(project.id);
      const r = resumeById.get(project.id);
      if (!c) console.warn(`sync-facts: ${project.id} has no approved editorial copy.`);
      need(c?.summary && c.flow?.length === 3, `${project.id} needs approved summary and a three-step flow`);
      need(/^\d{4}-\d{2}-\d{2}$/.test(project.releasedOn || ''), `${project.id} needs a YYYY-MM-DD releasedOn date in the manifest`);
      let checks = c?.checks ?? [];
      if (project.plugins) {
        // The plugin list is a manifest fact; copy only names it. Every listed plugin needs exactly one name.
        const names = c?.pluginNames || {};
        need(Object.keys(names).length === project.plugins.length && project.plugins.every((slug) => names[slug]), `${project.id} copy must name every manifest plugin`);
        checks = project.plugins.map((slug) => names[slug]);
      }
      need(checks.length >= 2, `${project.id} needs at least two approved checks`);
      // Console screen copy: one short line, and an optional on-click screenshot under assets/console-*.jpg.
      if (c?.deckLine != null) need(typeof c.deckLine === 'string' && c.deckLine.length >= 20 && c.deckLine.length <= 90, `${project.id} deckLine must be 20 to 90 characters`);
      // One readable proof point under the console screenshot, so nobody has to zoom into the image to get it.
      if (c?.takeaway != null) need(typeof c.takeaway === 'string' && c.takeaway.length >= 20 && c.takeaway.length <= 90 && (c.consoleShot || c.proof), `${project.id} takeaway must be 20 to 90 characters and sit under a screenshot`);
      const cs = c?.consoleShot;
      if (cs) need(/^assets\/console-[a-z0-9-]+\.jpg$/.test(cs.src || '') && Number.isInteger(cs.width) && Number.isInteger(cs.height) && typeof cs.alt === 'string' && cs.alt.length >= 30, `${project.id} console screenshot needs an assets/console-*.jpg src, integer width and height, and descriptive alt text`);
      // Optional proof screenshot: a real report image under src/assets/proof-*, sized, with descriptive alt text.
      const pf = c?.proof;
      if (pf) need(/^assets\/proof-[a-z0-9-]+\.(jpg|jpeg|png|webp)$/.test(pf.src || '') && Number.isInteger(pf.width) && Number.isInteger(pf.height) && typeof pf.alt === 'string' && pf.alt.length >= 30, `${project.id} proof image needs an assets/proof-* src, integer width and height, and descriptive alt text`);
      return {
        id: project.id,
        name: project.id,
        license: project.license,
        registry: project.registry,
        package: project.package,
        install: project.install,
        repo: project.repo,
        releaseRef: project.releaseRef,
        releasedOn: project.releasedOn,
        ...(project.liveUrl && { liveUrl: project.liveUrl }),
        ...(project.plugins && { plugins: project.plugins }),
        link: project.liveUrl ? { label: c?.linkLabel || 'Project site', url: project.liveUrl } : { label: 'GitHub', url: project.repo },
        stack: r?.stack ?? c?.stack ?? '',
        summary: c?.summary ?? '',
        flow: c?.flow ?? [],
        checks,
        ...(pf && { proof: { src: pf.src, width: pf.width, height: pf.height, alt: pf.alt } }),
        ...(c?.deckLine && { deckLine: c.deckLine }),
        ...(c?.takeaway && { takeaway: c.takeaway }),
        ...(cs && { consoleShot: { src: cs.src, width: cs.width, height: cs.height, alt: cs.alt } }),
      };
    };
    projects.push(...roster.flagships.map(projectFacts));
    rigEvidence = roster.rigEvidence.map(projectFacts);
  }

  // Registry check: every install command must point at a package that really exists.
  const registryProjects = [...projects, ...(rigEvidence ?? [])];
  if (!OFFLINE) {
    for (const pr of registryProjects) {
      try {
        const version = pr.releaseRef?.replace(/^v/, '');
        if (pr.registry === 'npm') {
          const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(pr.package)}/${encodeURIComponent(version ?? 'latest')}`);
          need(res.ok, `npm package ${pr.package} not found (${res.status})`);
          if (res.ok) {
            const pkg = await res.json();
            if (version) need(pkg.version === version && pkg.license === pr.license, `npm ${pr.package} must match the manifest release and license`);
            pr.verified = `npm ${pr.package}@${pkg.version}`;
          }
        } else if (pr.registry === 'PyPI') {
          const release = version ? `/${encodeURIComponent(version)}` : '';
          const res = await fetch(`https://pypi.org/pypi/${encodeURIComponent(pr.package)}${release}/json`);
          need(res.ok, `PyPI package ${pr.package} not found (${res.status})`);
          if (res.ok) {
            const { info } = await res.json();
            if (version) need(info.version === version && (info.license_expression || info.license) === pr.license, `PyPI ${pr.package} must match the manifest release and license`);
            pr.verified = `PyPI ${pr.package}@${info.version}`;
          }
        } else if (pr.registry === 'GitHub') {
          const res = await fetch(`https://api.github.com/repos/${pr.package}`, { headers: { 'user-agent': 'kellyseale-sync-facts' } });
          need(res.ok, `GitHub repo ${pr.package} not reachable (${res.status})`);
          if (res.ok) { const j = await res.json(); need(!j.private && j.license?.spdx_id === 'MIT', `GitHub repo ${pr.package} must be public MIT`); pr.verified = `GitHub ${pr.package} (public, MIT)`; }
        }
      } catch (e) { fail(`registry check failed for ${pr.name}: ${e.message.split('\n')[0]}`); }
    }
  }
  // The verified receipt is for the console, not the public JSON.
  const receipts = registryProjects.map((p) => p.verified).filter(Boolean);
  registryProjects.forEach((p) => delete p.verified);

  // ---------- lab ----------
  const labBullet = allBullets.find((b) => /Strix Halo/.test(b)) || '';
  const labM = /(\d+)\s?GB unified-memory (AMD Ryzen AI Max\+ \d+) \((Strix Halo)\)/.exec(labBullet);
  need(labM, 'lab hardware fact missing from resume');
  need(/Ollama/.test(labBullet), 'lab Ollama fact missing from resume');
  const L = copy.lab;
  const bench = L.benchmark;
  need(/^\d{4}-\d{2}-\d{2}$/.test(bench?.measuredOn || '') && bench.models?.length >= 1, 'lab benchmark needs a measuredOn date and models');
  const benchmarkPath = argVal('--benchmark') ?? process.env.KS_BENCHMARK_JSON;
  if (benchmarkPath) {
    // Published tok/s must equal the measured run, rounded to one decimal, on the same date and settings.
    let measured;
    try { measured = JSON.parse(readFileSync(benchmarkPath, 'utf8')); } catch { throw new Error('Cannot read or parse the configured rig benchmark.'); }
    need(measured.measured_at?.startsWith(bench.measuredOn) && measured.num_ctx === bench.numCtx && measured.temperature === bench.temperature, 'lab benchmark date or settings disagree with the measured run');
    for (const m of bench.models) {
      need((measured.installed_models || []).some((x) => x.name === m.tag && x.quant === bench.quant), `lab model ${m.tag} is not an installed ${bench.quant} model`);
      if (m.genTps === undefined) continue;
      const run = (measured.runs || []).find((x) => x.model === m.tag);
      need(run && run.eval_tps.toFixed(1) === m.genTps.toFixed(1) && run.prompt_tps.toFixed(1) === m.promptTps.toFixed(1), `lab tok/s for ${m.tag} disagrees with the measured run`);
    }
  }
  const lab = labM ? {
    title: L.title,
    label: L.label,
    deckMeta: L.deckMeta || L.label,
    deckScaleOut: L.deckScaleOut || L.scaleOut,
    sectionNote: L.sectionNote,
    device: L.device,
    image: { src: L.image, width: L.imageWidth, height: L.imageHeight, alt: L.imageAlt, caption: L.imageCaption },
    memory: `${labM[1]} GB`,
    memoryType: 'Unified memory',
    chip: labM[2],
    platform: labM[3],
    runtime: 'Ollama',
    scaleOut: L.scaleOut,
    pairedWith: L.pairedWith,
    benchmark: bench,
    deckSummary: L.deckSummary,
    flow: L.flow,
    checks: L.checks,
    privacyNote: L.privacyNote,
    trace: null,
  } : null;

  // ---------- milestones + eras ----------
  // ---------- milestones & about (single source of truth: kelly-seale-resume.json -> siteNarrative) ----------
  need(!copy.about && !copy.milestones, 'site-copy.json must not duplicate about or milestones; edit kelly-seale-resume.json -> siteNarrative instead');
  const narrative = resume.siteNarrative || {};
  const milestones = (narrative.milestones || []).map((m) => {
    const r = roles.find((x) => x.title === m.roleTitle);
    need(r, `milestone ${m.company} references unknown role "${m.roleTitle}"`);
    if (r) need(m.start >= r.startYear && (r.endYear === null || (m.end ?? thisYear) <= r.endYear), `milestone ${m.company} ${m.start}-${m.end} falls outside role ${r.title}`);
    return { start: m.start, end: m.end, company: m.company, text: m.text, current: m.end === null };
  });
  need(milestones.length >= 5 && milestones.length <= 12, `expected 5 to 12 milestones, found ${milestones.length}`);

  // An era is a run of years where the fader shows the same milestone and the same roles.
  const eras = [];
  for (let y = person.sinceYear; y <= thisYear; y++) {
    const mi = milestones.reduce((acc, m, i) => (y >= m.start && y <= (m.end ?? thisYear) ? i : acc), null);
    const held = roles.filter((r) => y >= r.startYear && y <= (r.endYear ?? thisYear));
    const lead = held.filter((r) => !r.concurrent).sort((a, b) => b.start.localeCompare(a.start))[0] || held[0];
    const key = JSON.stringify([mi, held.map((r) => r.title)]);
    const last = eras[eras.length - 1];
    if (last && last._key === key) { last.to = y; continue; }
    eras.push({ _key: key, from: y, to: y, company: mi !== null ? milestones[mi].company : lead?.company || '', milestone: mi, roles: held.map((r) => r.title) });
  }
  eras.forEach((e) => delete e._key);

  // ---------- about ----------
  const about = narrative.about || [];
  const aboutWords = about.join(' ').split(/\s+/).filter(Boolean).length;
  need(about.length >= 3 && about.length <= 4 && aboutWords >= 150 && aboutWords <= 220, `about needs 3 to 4 paragraphs and 150 to 220 words, found ${about.length} and ${aboutWords}`);
  // Faceplate hero (B1): the thesis paragraph is the h1; three stat meters; a Short/Full bio. The download figure and
  // its month stay in the resume metric sentence: the stat carries {figure} and {monthYear} placeholders that build.mjs fills.
  const S = copy.site, str0 = (v) => typeof v === 'string' && v.trim().length > 0;
  // Strict allowlist projection: stats, bio, hero proof link, #notes and spinouts keep only approved keys at every level; an unknown key fails.
  let heroCopy = null;
  try { heroCopy = projectHeroCopy(S); } catch (e) { need(false, `hero copy: ${e.message}`); }
  need(str0(S.thesis) && !/\{\w+\}/.test(S.thesis), 'hero thesis missing');
  // A stat links to an on-page section or to a published field note (src/notes/<slug>.json must exist).
  const noteExists = (href) => { const m = /^\/notes\/([a-z0-9-]+)\/$/.exec(href || ''); return !!m && existsSync(path.join(ROOT, 'src', 'notes', `${m[1]}.json`)); };
  const siteHref = (href) => /^#[a-z0-9-]+$/.test(href || '') || noteExists(href);
  need(Array.isArray(S.stats) && S.stats.length === 3 && S.stats.every((t) => str0(t.value) && str0(t.label) && siteHref(t.href)), 'hero needs exactly three stats with value, label and an on-page or field-note href');
  need(!S.heroProofLink || (str0(S.heroProofLink.label) && noteExists(S.heroProofLink.href)), 'hero proof link needs a label and a field-note href');
  // Field notes band (#notes): exactly two cards, one per published note, and a strip of public tools or on-site case studies.
  const internal = (u) => noteExists(u) || /^\/(work\/[a-z0-9-]+\/|kits\/lathe\/|lab\/build-trace\/)$/.test(u || '');
  const N = S.notes;
  need(N && str0(N.title) && str0(N.note) && N.trace && str0(N.trace.label) && internal(N.trace.href) &&
    Array.isArray(N.cards) && N.cards.length === 2 && new Set(N.cards.map((c) => c.slug)).size === 2 &&
    N.cards.every((c) => noteExists(`/notes/${c.slug}/`) && str0(c.figure) && str0(c.figureNote) && str0(c.summary)) &&
    str0(N.toolsLabel) && Array.isArray(N.tools) && N.tools.length >= 2 && N.tools.every((k) => str0(k.label) && str0(k.url)),
    'notes needs a title, a note, a trace link, exactly two cards (published note slug, figure, figure note, summary) and a tools strip');
  const SP = S.spinouts;
  need(SP && str0(SP.title) && Array.isArray(SP.items) && SP.items.length >= 1 && SP.items.every((i) => str0(i.name) && str0(i.body) && Array.isArray(i.tags) && i.tags.every(str0) && Array.isArray(i.links) && i.links.length >= 1 && i.links.every((k) => str0(k.label) && internal(k.url))),
    'spinouts needs a title and items with name, tags, body and on-site case-study links');
  need(S.bio && str0(S.bio.short) && str0(S.bio.full) && str0(S.bio.aside), 'hero bio needs short, full and aside');
  need(str0(S.workTitle) && str0(S.workNote), 'work title and note missing');
  // Contact (B4): a visible title, one lead line, and exactly three topics, each a short title and one sentence.
  need(S.contact && str0(S.contact.title) && str0(S.contact.lead) && Array.isArray(S.contact.topics) && S.contact.topics.length === 3 && S.contact.topics.every((t) => str0(t.title) && str0(t.body)), 'contact needs a title, a lead and exactly three topics with title and body');
  // "Stack I own": exactly eight static layers. Each links only to an on-page section or a public site fact, or carries a quiet tag.
  const stack = copy.site.stack;
  const publicUrls = new Set([person.github, person.linkedin, employerProduct?.url, ...[...projects, ...(rigEvidence ?? [])].flatMap((p) => [p.repo, p.liveUrl])].filter(Boolean));
  for (const k of N?.tools || []) need(internal(k.url) || publicUrls.has(k.url), `notes tool ${k.label} links to something that is not an on-site page or a public site fact`);
  const str = (v) => typeof v === 'string' && v.trim().length > 0;
  if (need(stack && str(stack.title) && str(stack.note) && Array.isArray(stack.layers) && stack.layers.length === 8, 'stack needs a title, a note and exactly 8 layers')) {
    stack.layers.forEach((l, i) => {
      need(str(l.title) && str(l.body) && (l.links ? !l.tag : str(l.tag)), `stack layer ${i + 1} needs a title, a body, and either links or a tag`);
      for (const k of l.links || []) need(str(k.label) && ((/^#(lab|work|about|builds|contact)$/.test(k.url) || commercial.some((p) => k.url === '#' + p.id)) || publicUrls.has(k.url)), `stack layer ${i + 1} links to something that is not an on-page section or a public site fact`);
    });
  }
  const ap = copy.aboutPortrait;
  const aboutPortrait = ap ? { src: ap.src, width: ap.width, height: ap.height, alt: ap.alt } : null;
  if (ap) need(typeof ap.src === 'string' && Number.isInteger(ap.width) && Number.isInteger(ap.height) && ap.alt === person.name, 'aboutPortrait needs src, integer width and height, and alt equal to the person name');
  need(L.scaleOut, 'lab scaleOut copy missing');

  // ---------- rig trace: every linked tool is a public manifest project ----------
  if (lab) {
    const known = new Map([...projects, ...(rigEvidence ?? [])].map((p) => [p.id ?? p.name, p]));
    lab.trace = {
      title: L.trace.title,
      note: L.trace.note,
      steps: L.trace.steps.map((st) => {
        for (const id of st.tools) need(known.has(id), `rig trace links unknown project ${id}`);
        return { title: st.title, body: st.body, tools: st.tools.filter((id) => known.has(id)).map((id) => ({ name: id, url: known.get(id).repo })) };
      }),
    };
    need(lab.trace.steps.length === 4, 'rig trace needs four steps');
  }

  // ---------- writing ----------
  const writing = (copy.writing || []).map((w) => {
    need(w.title && /^https:\/\//.test(w.url || '') && /^\d{4}-\d{2}-\d{2}$/.test(w.date || ''), `writing entry needs title, https url and YYYY-MM-DD date: ${JSON.stringify(w)}`);
    return { title: w.title, url: w.url, date: w.date, summary: w.summary || '' };
  });

  // ---------- approved public PDF (exact bytes, both extractors, private terms) ----------
  let resumePdf = null;
  if (copy.resumePdf) {
    const approval = copy.resumePdf;
    try {
      const policyOptions = { extraTerms: resume?.qa?.forbidden_terms || [], extraPhrases: resume?.qa?.banned_phrases || [], extraPatterns: resume?.qa?.forbidden_patterns || [] };
      const result = verifyApprovedPdf(path.join(ROOT, 'src', approval.path), approval, policyOptions);
      resumePdf = { label: approval.label, path: approval.path, sha256: result.sha256, maxBytes: approval.maxBytes, pages: approval.pages, pageAnchors: approval.pageAnchors, allowedLinks: approval.allowedLinks, allowedMetadata: approval.allowedMetadata ?? {} };
      for (const link of approval.allowedLinks) need([copy.site.url, `mailto:${person.email}`, person.github, person.linkedin, employerProduct?.url, ...[...projects, ...(rigEvidence ?? [])].flatMap((p) => [p.repo, p.liveUrl])].includes(link), 'resume PDF allows a link that is not a public site fact [redacted]');
    } catch (e) { fail(`resume PDF: ${e.message}`); }
  }

  // ---------- assemble, gate, write ----------
  const out = {
    version: 1,
    note: 'Generated by scripts/sync-facts.mjs from an allowlisted projection. Do not edit by hand.',
    site: { url: copy.site.url, title: copy.site.title, description: copy.site.description, byline: heroCopy?.byline, thesis: copy.site.thesis, stats: heroCopy?.stats, bio: heroCopy?.bio, workTitle: copy.site.workTitle, workNote: copy.site.workNote, contact: { title: copy.site.contact.title, lead: copy.site.contact.lead, topics: copy.site.contact.topics.map((t) => ({ title: t.title, body: t.body })) }, stack: copy.site.stack, heroProofLink: heroCopy?.heroProofLink, notes: heroCopy?.notes, spinouts: heroCopy?.spinouts, footNote: copy.site.footNote, selfCheckNote: copy.site.selfCheckNote },
    person,
    employerProduct,
    commercial,
    projects,
    ...(rigEvidence?.length && { rigEvidence }),
    lab,
    about,
    ...(aboutPortrait && { aboutPortrait }),
    ...(resumePdf && { resumePdf }),
    milestones,
    roles,
    eras,
    writing,
  };
  const json = JSON.stringify(out, null, 2) + '\n';
  const extraTerms = resume?.qa?.forbidden_terms || [];
  const extraPhrases = resume?.qa?.banned_phrases || [];
  const hits = scanText(json, { extraTerms, extraPhrases, allowedPdfPaths: resumePdf ? [resumePdf.path] : [] });
  for (const fp of resume?.qa?.forbidden_patterns || []) {
    const re = new RegExp(fp.regex);
    normalizeText(json).split('\n').forEach((line, i) => { if (re.test(line)) hits.push({ rule: 'private resume pattern', line: i + 1 }); });
  }
  if (hits.length) fail(`policy gate blocked the public JSON:\n${formatHits('profile.public.json', hits)}`);
  if (employerProduct?.metric) {
    const figure = concordFigure(employerProduct.metric);
    const metricCount = countFigure(json, figure);
    need(metricCount <= 1, `the Concord2 figure ${figure} appears ${metricCount} times; allowed once`);
  }

  // Prepublish receipt: only issued when the private local policy AND the private resume QA rules both ran
  // over the public JSON and the approved PDF with zero hits (any hit already failed above).
  const privateTermsChecked = localPolicy.forbidden_terms.length > 0 && localPolicy.banned_phrases.length > 0;
  const resumeQaChecked = Array.isArray(resume?.qa?.forbidden_terms) && resume.qa.forbidden_terms.length > 0 &&
    Array.isArray(resume?.qa?.banned_phrases) && resume.qa.banned_phrases.length > 0;
  need(privateTermsChecked, 'prepublish receipt needs the private .policy.local.json (forbidden terms and banned phrases)');
  need(resumeQaChecked, 'prepublish receipt needs the private resume QA rules (forbidden terms and banned phrases)');
  need(resumePdf, 'prepublish receipt needs the approved resume PDF');
  const RECEIPT = path.join(ROOT, RECEIPT_FILE);
  const receipt = resumePdf && buildReceipt({
    snapshotYear, profileBytes: Buffer.from(json, 'utf8'), pdfPublicPath: resumePdf.path,
    pdfBytes: readFileSync(path.join(ROOT, 'src', ...resumePdf.path.slice(1).split('/'))),
  });

  if (errors.length) {
    console.error(`sync-facts: FAIL (${errors.length})\n- ${errors.join('\n- ')}`);
    console.error('Nothing was written.');
    process.exit(1);
  }
  if (CHECK_ONLY) {
    const cur = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
    if (cur !== json) { console.error('sync-facts --check: data/profile.public.json is out of date. Run node scripts/sync-facts.mjs.'); process.exit(1); }
    const curReceipt = existsSync(RECEIPT) ? readFileSync(RECEIPT, 'utf8') : '';
    if (curReceipt !== receipt) { console.error('sync-facts --check: data/prepublish-receipt.json is out of date. Run node scripts/sync-facts.mjs.'); process.exit(1); }
    console.log('sync-facts --check: data/profile.public.json and data/prepublish-receipt.json match the resume.');
    process.exit(0);
  }
  writeFileSync(OUT, json);
  writeFileSync(RECEIPT, receipt);
  console.log(`sync-facts: wrote data/profile.public.json (${commercial.length} commercial, ${projects.length} flagships, ${rigEvidence?.length ?? 0} rig evidence, ${roles.length} roles, ${milestones.length} milestones, ${eras.length} eras, ${writing.length} writing)`);
  if (resumePdf) console.log(`  verified ${resumePdf.path} sha256 ${resumePdf.sha256} (${resumePdf.pages} page, both extractors)`);
  for (const r of receipts) console.log(`  verified ${r}`);
  const { profileSha256, pdfSha256 } = JSON.parse(receipt);
  console.log(`  wrote data/prepublish-receipt.json (private terms + resume QA, 0 hits) profile ${profileSha256} pdf ${pdfSha256}`);
}
