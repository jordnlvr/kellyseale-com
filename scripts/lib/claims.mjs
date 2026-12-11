// Claims gate: every figure the home page quotes from a measured source is derived from that source, never typed.
//
// Copy carries {ns.key} placeholders (for example "{cpr.ratio} reviews on done runs."). deriveClaims() reads the
// field-note specs, the build ledger and the case-study specs, cross-checks each figure against its own numerator,
// denominator and percentage, and returns the exact phrase for each key, unit included. fillClaims() substitutes them
// and fails on an unknown key or on any literal number left in claim copy, so "996 of 485", "48.7 reviews" or a
// hand-typed "62-span" cannot ship. Deterministic: same sources, same phrases.

const pct = (v) => `${Number(v).toFixed(1)}%`;
const int = (s) => Number(String(s).replace(/,/g, ''));
const grouped = (n) => n.toLocaleString('en-US');

// Every string leaf of a spec, one per line, so a pattern never spans two unrelated fields.
const leaves = (o) => (typeof o === 'string' ? [o] : Array.isArray(o) ? o.flatMap(leaves) : o && typeof o === 'object' ? Object.values(o).flatMap(leaves) : []);
const textOf = (o) => leaves(o).join('\n');

/** The single value a pattern captures across a source; throws when it is missing or the source disagrees with itself. */
function one(text, re, where) {
  const vals = [...new Set([...text.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'))].map((m) => m[1]))];
  if (vals.length !== 1) throw new Error(`claims: ${where} expected exactly one value for ${re}, found ${JSON.stringify(vals)}`);
  return vals[0];
}
const bars = (spec) => spec.sections.flatMap((s) => s.blocks).filter((b) => b.type === 'bars').flatMap((b) => b.rows);
function row(spec, label, where) {
  const r = bars(spec).filter((x) => (typeof label === 'string' ? x.label === label : label.test(x.label)));
  if (r.length !== 1) throw new Error(`claims: ${where} needs exactly one bar row ${label}, found ${r.length}`);
  const m = /^([\d,]+) of ([\d,]+) (reviews|runs)$/.exec(r[0].detail || '');
  if (!m) throw new Error(`claims: ${where} bar "${r[0].label}" detail must read "N of M reviews|runs", got ${JSON.stringify(r[0].detail)}`);
  const [a, b] = [int(m[1]), int(m[2])];
  if (!(a <= b) || pct((a / b) * 100) !== pct(r[0].value)) throw new Error(`claims: ${where} bar "${r[0].label}" prints ${pct(r[0].value)} but ${m[1]} of ${m[2]} is ${pct((a / b) * 100)}`);
  return { label: r[0].label, value: r[0].value, a, b, unit: m[3], ratio: `${m[1]} of ${m[2]}` };
}

/**
 * @param {{ crossProviderReview: object, crewRunLength: object, buildTrace: object, lathe: object, lintel: object, leaguemanage: object, sinceYear: number, toYear: number }} src
 * @returns {Record<string, string>}
 */
export function deriveClaims(src) {
  const c = {};
  // Field note: cross-provider review. The bar, the lead and the run count must agree.
  const cprText = textOf(src.crossProviderReview);
  const done = row(src.crossProviderReview, 'Builder recorded done', 'cross-provider-review');
  if (done.unit !== 'reviews') throw new Error('claims: cross-provider-review done bar must count reviews');
  if (!cprText.includes(`${grouped(done.b)} reviews`) || !cprText.includes(`${grouped(done.a)} of them (${pct(done.value)})`)) throw new Error('claims: cross-provider-review lead does not state the same done-review figures as its bar');
  const runs = one(cprText, new RegExp(`the ${grouped(done.b)} reviews cover ([\\d,]+) runs`), 'cross-provider-review');
  Object.assign(c, { 'cpr.pct': pct(done.value), 'cpr.ratio': done.ratio, 'cpr.runs': `${runs} runs`, 'cpr.commit': one(cprText, /\bcommit ([0-9a-f]{7})\b/, 'cross-provider-review') });

  // Field note: run length. The total is the sum of every bucket and must equal the lead; both end buckets are cross-checked.
  const crl = src.crewRunLength, crlText = textOf(crl);
  const all = bars(crl);
  const total = all.reduce((n, r) => n + int((/ of ([\d,]+) runs$/.exec(r.detail || '') || [])[1] || NaN), 0);
  if (!Number.isFinite(total) || !crlText.includes(`${grouped(total)} runs`)) throw new Error(`claims: crew-run-length buckets sum to ${total}, which the lead never states`);
  const fast = row(crl, /^Under \d+ minutes$/, 'crew-run-length'), slow = row(crl, /^\d+ minutes or more$/, 'crew-run-length');
  // Full cutoff wording, so copy can never drop the "or more" from the >= bucket or the "under" from the < bucket.
  const under = /^Under (\d+) minutes$/.exec(fast.label)[1], over = /^(\d+) minutes or more$/.exec(slow.label)[1];
  const short = (v) => (Number.isInteger(v) ? `${v}%` : pct(v));
  Object.assign(c, {
    // Each rate is the done share INSIDE its own length bucket, so the phrase names the bucket and carries its own count.
    'crl.total': grouped(total),
    'crl.fastRate': `${pct(fast.value)} of under-${under}-minute runs done`, 'crl.fastRateShort': `${short(fast.value)} of under-${under}m runs done`,
    'crl.slowRate': `${pct(slow.value)} of runs at ${over} minutes or more (${slow.ratio})`, 'crl.slowRateShort': `${short(slow.value)} of ${over}m-or-more runs`,
    'crl.budget': `${one(crlText, /soft budget, (\d+) minutes/, 'crew-run-length')}-minute`,
  });

  // Build ledger: the span count is the length of the published spans array.
  const spans = src.buildTrace?.spans;
  if (!Array.isArray(spans) || !spans.length) throw new Error('claims: build-trace.json has no spans');
  c['trace.spans'] = `${spans.length}-span`;

  // Case studies: Lathe, Lintel, LeagueManage.
  const lathe = textOf(src.lathe), lintel = textOf(src.lintel), lm = textOf(src.leaguemanage);
  c['lathe.pairs'] = `${one(lathe, /([\d,]+) contrast pairs/, 'lathe')} contrast pairs`;
  c['lathe.worlds'] = `${one(lathe, /\b(\d+) worlds\b/, 'lathe')} worlds`;
  c['lintel.dotnet'] = `.NET ${one(lintel, /\.NET (\d+)\b/, 'lintel')}`;
  c['lintel.padding'] = `${one(lintel, /\b(\d+) bytes of padding\b/, 'lintel')} bytes`;
  c['lm.gate'] = `${one(lm, /confidence is at least (0\.\d+)/, 'leaguemanage')} confidence`;
  c['lm.mcp'] = `${one(lm, /\b(\d+) MCP tools\b/, 'leaguemanage')}-tool MCP server`;

  // Career span from the verified first year and the snapshot year, rounded down to the decade.
  if (!Number.isInteger(src.sinceYear) || !Number.isInteger(src.toYear) || src.toYear <= src.sinceYear) throw new Error('claims: career years need sinceYear < toYear');
  c['career.years'] = `${Math.floor((src.toYear - src.sinceYear) / 10) * 10} years`;
  return c;
}

/**
 * Fill {ns.key} claims in one copy field.
 *   ns:    the claim namespaces this field may use (default none). A claim from any other namespace fails.
 *   allow: bare build-time placeholders passed through verbatim for a later step (only the Concord2 meter: figure, monthYear).
 * Every other brace fails: a malformed or unresolved placeholder ("{cpr.bad_key}", "{ cpr.pct }", "{cpr.}"), an unknown
 * key, or a stray "{" or "}". Then any literal number left outside a placeholder fails.
 */
export function fillClaims(text, claims, where, { ns = [], allow = [] } = {}) {
  if (typeof text !== 'string' || text.includes('\u0000')) throw new Error(`claims: ${where} must be a plain string`);
  const out = text.replace(/\{([^{}]*)\}/g, (m, body) => {
    if (allow.includes(body)) return m;
    const k = /^([a-z]+)\.([A-Za-z]+)$/.exec(body);
    if (!k) throw new Error(`claims: ${where} has a malformed placeholder ${m}`);
    if (!ns.includes(k[1])) throw new Error(`claims: ${where} may not use ${m}; allowed namespaces: ${ns.length ? ns.join(', ') : 'none'}`);
    if (!Object.hasOwn(claims, body)) throw new Error(`claims: ${where} uses unknown claim ${m}`);
    return `\u0000${body}\u0000`;
  });
  if (/[{}]/.test(out.replace(new RegExp(`\\{(${allow.map((a) => a.replace(/\W/g, '')).join('|') || '(?!)'})\\}`, 'g'), ''))) throw new Error(`claims: ${where} has an unbalanced or unresolved brace`);
  const bare = out.replace(/\u0000[^\u0000]*\u0000/g, '').replace(/\{\w+\}/g, '');
  const stray = bare.match(/(?<![\p{L}\d])\d[\d,.]*/gu);
  if (stray) throw new Error(`claims: ${where} types the figure ${JSON.stringify(stray[0])} by hand; use a {ns.key} claim derived from its source`);
  return out.replace(/\u0000([^\u0000]*)\u0000/g, (m, body) => claims[body]);
}

// Which claim namespace each source binds to, and which home-page href proves it.
export const NOTE_NS = { 'cross-provider-review': 'cpr', 'crew-run-length': 'crl' };
export const CASE_NS = { lathe: 'lathe', lintel: 'lintel' };
export const COMMERCIAL_NS = { 'league-manage': 'lm' };
export const TRACE_HREF = '/lab/build-trace/';
const noteNs = (href, where) => {
  const slug = (/^\/notes\/([a-z0-9-]+)\/$/.exec(href || '') || [])[1];
  if (!slug || !NOTE_NS[slug]) throw new Error(`claims: ${where} links ${JSON.stringify(href)}, which is not a field note with claims`);
  return NOTE_NS[slug];
};
const mustUse = (text, ns, where) => { if (!new RegExp(`\\{${ns}\\.`).test(text)) throw new Error(`claims: ${where} links its source but quotes none of its {${ns}.*} claims`); };

/**
 * Fill every claim-bearing field of the home-page copy in place, each bound to the one source its link points at:
 * a meter or the proof link to its field note's namespace (the Concord2 meter takes no claims, only {figure}/{monthYear}),
 * a #notes card to its slug, the trace button to the build ledger, a spinout to its case study, the bio to career, the
 * contact topics to the run-length note, and LeagueManage to its case study. Titles and labels take no claims.
 */
export function fillSiteClaims({ site, commercial = [] }, claims) {
  const fill = (o, keys, where, opts) => { for (const k of keys) if (o[k] !== undefined) o[k] = fillClaims(o[k], claims, `${where}.${k}`, opts); };
  site.byline = fillClaims(site.byline, claims, 'site.byline');
  site.stats.forEach((st, i) => {
    const w = `site.stats[${i}]`;
    if (st.href === '#concord2') { fill(st, ['label'], w); return fill(st, ['value', 'note'], w, { allow: ['figure', 'monthYear'] }); }
    if (!/^\/notes\//.test(st.href)) return fill(st, ['value', 'label', 'note'], w);
    const ns = noteNs(st.href, w);
    mustUse(`${st.value} ${st.note || ''}`, ns, w);
    fill(st, ['value', 'label', 'note'], w, { ns: [ns] });
  });
  if (site.heroProofLink) {
    const ns = noteNs(site.heroProofLink.href, 'site.heroProofLink');
    fill(site.heroProofLink, ['label'], 'site.heroProofLink', { ns: [ns] });
  }
  fill(site.bio, ['short', 'full', 'aside'], 'site.bio', { ns: ['career'] });
  fill(site.notes, ['title', 'note', 'toolsLabel'], 'site.notes');
  if (site.notes.trace.href !== TRACE_HREF) throw new Error(`claims: site.notes.trace must link ${TRACE_HREF} to quote {trace.*}, got ${JSON.stringify(site.notes.trace.href)}`);
  fill(site.notes.trace, ['label'], 'site.notes.trace', { ns: ['trace'] });
  site.notes.cards.forEach((c, i) => {
    const w = `site.notes.cards[${i}]`, ns = noteNs(`/notes/${c.slug}/`, w);
    mustUse(c.figure, ns, `${w}.figure`);
    fill(c, ['figure', 'figureNote', 'summary'], w, { ns: [ns] });
  });
  fill(site.spinouts, ['title'], 'site.spinouts');
  site.spinouts.items.forEach((s, i) => {
    const w = `site.spinouts.items[${i}]`;
    const slugs = s.links.map((k) => (/^\/work\/([a-z0-9-]+)\/$/.exec(k.url) || [])[1]).filter(Boolean);
    if (slugs.length !== 1 || !CASE_NS[slugs[0]]) throw new Error(`claims: ${w} must link exactly one case study with claims, got ${JSON.stringify(slugs)}`);
    fill(s, ['name'], w);
    fill(s, ['body'], w, { ns: [CASE_NS[slugs[0]]] });
    s.tags = s.tags.map((tg, j) => fillClaims(tg, claims, `${w}.tags[${j}]`));
    s.links.forEach((k, j) => fill(k, ['label'], `${w}.links[${j}]`));
  });
  fill(site.contact, ['lead'], 'site.contact');
  site.contact.topics.forEach((tp, i) => { fill(tp, ['title'], `site.contact.topics[${i}]`); fill(tp, ['body'], `site.contact.topics[${i}]`, { ns: ['crl'] }); });
  commercial.forEach((c) => fill(c, ['summary', 'intro'], `commercial.${c.id}`, { ns: COMMERCIAL_NS[c.id] ? [COMMERCIAL_NS[c.id]] : [] }));
}
