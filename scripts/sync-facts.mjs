#!/usr/bin/env node
// sync-facts: private resume JSON + approved site copy -> data/profile.public.json
//
//   node scripts/sync-facts.mjs [--resume <path>] [--offline] [--check]
//
// Runs on Kelly's workstation only. CI never sees the private resume; it builds from the committed
// data/profile.public.json. Strict allowlist: every public field is named below. Anything else stays private.
// Fails closed (exit 1) on a missing fact, a mismatch between copy and resume, an unverified install
// command, or any forbidden term in the generated JSON.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanText, formatHits } from './policy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argVal = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const RESUME = argVal('--resume') || process.env.KS_RESUME_JSON || '';
if (!RESUME) {
  console.error('sync-facts: pass --resume <path> or set KS_RESUME_JSON. CI builds from the committed data/profile.public.json instead.');
  process.exit(1);
}
const OFFLINE = args.includes('--offline');
const CHECK_ONLY = args.includes('--check');
const OUT = path.join(ROOT, 'data', 'profile.public.json');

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
need(roles.length === 11, `expected 11 verified roles, found ${roles.length}`);
person.sinceYear = Math.min(...roles.map((r) => r.startYear));
need(person.sinceYear === 1994, `sinceYear should be 1994, derived ${person.sinceYear}`);
const thisYear = Math.max(...roles.map((r) => r.endYear || 0), ...roles.filter((r) => r.current).map(() => new Date().getFullYear()));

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
  need(metric, 'Concord2 metric sentence missing from resume');
  need(stripMd(concordBullet).includes(ep.coBuilder), `co-builder ${ep.coBuilder} not in resume bullet`);
  need(JSON.stringify(agents) === JSON.stringify(ep.expectedAgents), `Concord2 agents changed in resume: ${agents.join(', ')}`);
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
  };
}

// ---------- projects (resume ∩ approved copy) ----------
const resumeProjects = master.find((s) => s.type === 'projects')?.items || [];
const GH = person.github.replace(/\/?$/, '/');
const projects = [];
for (const c of copy.projects) {
  const r = resumeProjects.find((x) => x.name === c.name);
  if (!need(r, `approved project "${c.name}" is not in the resume`)) continue;
  const repo = GH + c.name;
  const link = /github\.com/.test(r.url) ? { label: 'GitHub', url: r.url } : { label: c.linkLabel || 'Project site', url: r.url };
  need(r.url === repo || link.label !== 'GitHub', `project ${c.name} resume URL ${r.url} does not match ${repo}`);
  projects.push({
    name: c.name,
    license: 'MIT',
    registry: c.registry,
    package: c.package,
    install: c.install,
    repo,
    link,
    stack: r.stack,
    summary: c.summary,
    flow: c.flow,
    checks: c.checks,
  });
}
for (const r of resumeProjects) if (!copy.projects.some((c) => c.name === r.name)) console.warn(`sync-facts: "${r.name}" is in the resume but has no approved site copy; kept private.`);
need(projects.length === 6, `expected 6 public MIT projects, found ${projects.length}`);

// Registry check: every install command must point at a package that really exists.
if (!OFFLINE) {
  for (const pr of projects) {
    try {
      if (pr.registry === 'npm') {
        const res = await fetch(`https://registry.npmjs.org/${pr.package.replace('/', '%2f')}/latest`);
        need(res.ok, `npm package ${pr.package} not found (${res.status})`);
        if (res.ok) pr.verified = `npm ${pr.package}@${(await res.json()).version}`;
      } else if (pr.registry === 'PyPI') {
        const res = await fetch(`https://pypi.org/pypi/${pr.package}/json`);
        need(res.ok, `PyPI package ${pr.package} not found (${res.status})`);
        if (res.ok) pr.verified = `PyPI ${pr.package}@${(await res.json()).info.version}`;
      } else if (pr.registry === 'GitHub') {
        const res = await fetch(`https://api.github.com/repos/${pr.package}`, { headers: { 'user-agent': 'kellyseale-sync-facts' } });
        need(res.ok, `GitHub repo ${pr.package} not reachable (${res.status})`);
        if (res.ok) { const j = await res.json(); need(!j.private && j.license?.spdx_id === 'MIT', `GitHub repo ${pr.package} must be public MIT`); pr.verified = `GitHub ${pr.package} (public, MIT)`; }
      }
    } catch (e) { fail(`registry check failed for ${pr.name}: ${e.message.split('\n')[0]}`); }
  }
}
// The verified receipt is for the console, not the public JSON.
const receipts = projects.map((p) => p.verified).filter(Boolean);
projects.forEach((p) => delete p.verified);

// ---------- lab ----------
const labBullet = allBullets.find((b) => /Strix Halo/.test(b)) || '';
const labM = /(\d+)\s?GB unified-memory (AMD Ryzen AI Max\+ \d+) \((Strix Halo)\)/.exec(labBullet);
need(labM, 'lab hardware fact missing from resume');
need(/Ollama/.test(labBullet), 'lab Ollama fact missing from resume');
const lab = labM ? {
  title: copy.lab.title,
  memory: `${labM[1]} GB`,
  memoryType: 'Unified memory',
  chip: labM[2],
  platform: labM[3],
  runtime: 'Ollama',
  evaluates: 'Multi-file engineering tasks',
  summary: copy.lab.summary,
  deckSummary: copy.lab.deckSummary,
  flow: copy.lab.flow,
  checks: copy.lab.checks,
  privacyNote: copy.lab.privacyNote,
} : null;

// ---------- milestones + eras ----------
const milestones = copy.milestones.map((m) => {
  const r = roles.find((x) => x.title === m.roleTitle);
  need(r, `milestone ${m.company} references unknown role "${m.roleTitle}"`);
  if (r) need(m.start >= r.startYear && (r.endYear === null || (m.end ?? thisYear) <= r.endYear), `milestone ${m.company} ${m.start}-${m.end} falls outside role ${r.title}`);
  return { start: m.start, end: m.end, company: m.company, text: m.text, current: m.end === null };
});
need(milestones.length === 7, `expected 7 milestones, found ${milestones.length}`);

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

// ---------- principles + writing ----------
const principles = copy.principles.map((x) => ({ title: x.title, body: x.body }));
need(principles.length === 3, 'expected 3 principles');
const writing = (copy.writing || []).map((w) => {
  need(w.title && /^https:\/\//.test(w.url || '') && /^\d{4}-\d{2}-\d{2}$/.test(w.date || ''), `writing entry needs title, https url and YYYY-MM-DD date: ${JSON.stringify(w)}`);
  return { title: w.title, url: w.url, date: w.date, summary: w.summary || '' };
});

// ---------- assemble, gate, write ----------
const out = {
  version: 1,
  note: 'Generated by scripts/sync-facts.mjs from an allowlisted projection. Do not edit by hand.',
  site: { url: copy.site.url, title: copy.site.title, description: copy.site.description, heroLine1: copy.site.heroLine1, heroLine2: copy.site.heroLine2, workNote: copy.site.workNote, contactLine: copy.site.contactLine },
  person,
  employerProduct,
  projects,
  lab,
  principles,
  milestones,
  roles,
  eras,
  writing,
};
const json = JSON.stringify(out, null, 2) + '\n';
const extraTerms = resume?.qa?.forbidden_terms || [];
const extraPhrases = resume?.qa?.banned_phrases || [];
const hits = scanText(json, { extraTerms, extraPhrases });
for (const fp of resume?.qa?.forbidden_patterns || []) {
  const re = new RegExp(fp.regex);
  json.split('\n').forEach((line, i) => { if (re.test(line)) hits.push({ rule: fp.name, line: i + 1, match: line.trim() }); });
}
if (hits.length) fail(`policy gate blocked the public JSON:\n${formatHits('profile.public.json', hits)}`);
const metricCount = (json.match(/6,300/g) || []).length;
need(metricCount <= 1, `the Concord2 metric appears ${metricCount} times; allowed once`);

if (errors.length) {
  console.error(`sync-facts: FAIL (${errors.length})\n- ${errors.join('\n- ')}`);
  console.error('Nothing was written.');
  process.exit(1);
}
if (CHECK_ONLY) {
  const cur = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
  if (cur !== json) { console.error('sync-facts --check: data/profile.public.json is out of date. Run node scripts/sync-facts.mjs.'); process.exit(1); }
  console.log('sync-facts --check: data/profile.public.json matches the resume.');
  process.exit(0);
}
writeFileSync(OUT, json);
console.log(`sync-facts: wrote data/profile.public.json (${projects.length} projects, ${roles.length} roles, ${milestones.length} milestones, ${eras.length} eras, ${writing.length} writing)`);
for (const r of receipts) console.log(`  verified ${r}`);
