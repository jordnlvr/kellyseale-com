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
  const under = /^Under (\d+) minutes$/.exec(fast.label)[1], over = /^(\d+) minutes or more$/.exec(slow.label)[1];
  const short = (v) => (Number.isInteger(v) ? `${v}%` : pct(v));
  Object.assign(c, {
    'crl.total': grouped(total), 'crl.fastPct': pct(fast.value), 'crl.fastPctShort': short(fast.value), 'crl.slowPct': pct(slow.value), 'crl.slowPctShort': short(slow.value),
    'crl.under': `${under} minutes`, 'crl.underShort': `${under}m`, 'crl.over': `${over} minutes`, 'crl.overShort': `${over}m`, 'crl.slowRatio': slow.ratio,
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

const PLACEHOLDER = /\{([a-z]+\.[A-Za-z]+)\}/g;
/** Fill {ns.key} claims. Throws on an unknown key, or on a literal number outside a placeholder ({figure}-style build values excepted). */
export function fillClaims(text, claims, where) {
  if (typeof text !== 'string') throw new Error(`claims: ${where} must be a string`);
  const bare = text.replace(/\{[\w.]+\}/g, '');
  const stray = bare.match(/(?<![\p{L}\d])\d[\d,.]*/gu);
  if (stray) throw new Error(`claims: ${where} types the figure ${JSON.stringify(stray[0])} by hand; use a {ns.key} claim derived from its source`);
  return text.replace(PLACEHOLDER, (m, k) => {
    if (!(k in claims)) throw new Error(`claims: ${where} uses unknown claim ${m}`);
    return claims[k];
  });
}
