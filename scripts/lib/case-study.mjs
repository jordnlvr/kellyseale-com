// case-study: one strictly structured JSON spec -> /work/<slug>/index.html and /work/<slug>.md.
//
// There is no Markdown parser here. The spec is validated fail-closed (unknown keys, wrong types, empty strings,
// unsafe URLs, images outside the built asset set) and the same validated object renders both outputs, so the page
// and its Markdown view cannot drift. Every HTML text and attribute goes through esc(); JSON-LD escapes < as <.

export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

class SpecError extends Error {}
const fail = (where, why) => { throw new SpecError(`case study ${where}: ${why}`); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function keys(o, where, required, optional = []) {
  if (!isObj(o)) fail(where, 'must be an object');
  for (const k of Object.keys(o)) if (!required.includes(k) && !optional.includes(k)) fail(where, `unknown key "${k}"`);
  for (const k of required) if (!(k in o)) fail(where, `missing "${k}"`);
}
function str(v, where) {
  if (typeof v !== 'string' || !v.trim()) fail(where, 'must be a non-empty string');
  if (/—/.test(v)) fail(where, 'contains an em dash');
  return v;
}
function text(v, where) { str(v, where); if (CONTROL.test(v)) fail(where, 'contains a control character'); return v; }
function arr(v, where, { min = 1 } = {}) {
  if (!Array.isArray(v)) fail(where, 'must be an array');
  if (v.length < min) fail(where, `needs at least ${min} item${min === 1 ? '' : 's'}`);
  return v;
}
function int(v, where) { if (!Number.isInteger(v) || v <= 0 || v > 10000) fail(where, 'must be a positive integer'); return v; }

/** https://... (no credentials, no control chars) or canonical root-relative /... (no empty, . or .. path segment,
 *  no backslash, no encoded dot, slash or backslash in the path). */
export function assertSafeUrl(href, where = 'url') {
  if (typeof href !== 'string' || !href) fail(where, 'must be a non-empty string');
  if (CONTROL.test(href) || /\s/.test(href)) fail(where, `unsafe URL ${JSON.stringify(href)} (control character or whitespace)`);
  if (href.startsWith('/')) {
    const pathPart = href.split(/[?#]/, 1)[0];
    if (href.includes('\\') || pathPart.includes('//') || pathPart.split('/').some((seg) => seg === '.' || seg === '..') || /%2e|%2f|%5c/i.test(pathPart)) {
      fail(where, `unsafe root-relative URL ${JSON.stringify(href)}`);
    }
    return href;
  }
  if (!/^https:\/\//i.test(href)) fail(where, `unsafe URL ${JSON.stringify(href)} (only https:// or root-relative /)`);
  let u;
  try { u = new URL(href); } catch { fail(where, `unparseable URL ${JSON.stringify(href)}`); }
  if (u.protocol !== 'https:' || u.username || u.password || !u.hostname) fail(where, `unsafe URL ${JSON.stringify(href)}`);
  return href;
}

/** Root-relative /assets/<file>.mp4 or .vtt only, and the file must be in the validated set of media the build writes to dist/. */
export function assertSafeMedia(src, validMedia, ext, where = 'media') {
  assertSafeUrl(src, where);
  if (!new RegExp(`^/assets/[a-z0-9][a-z0-9._-]*\\.${ext}$`).test(src)) fail(where, `media ${JSON.stringify(src)} must be a /assets/<file>.${ext} path`);
  if (!validMedia || !validMedia.has(src)) fail(where, `media ${JSON.stringify(src)} is not a validated dist/ asset`);
  return src;
}

/** Root-relative /assets/... only, and the file must be in the validated set of assets the build writes to dist/. */
export function assertSafeImage(src, validAssets, where = 'image') {
  assertSafeUrl(src, where);
  if (!/^\/assets\/[a-z0-9][a-z0-9._-]*\.(jpg|jpeg|png|webp)$/.test(src)) fail(where, `image ${JSON.stringify(src)} must be a /assets/<file> image path`);
  if (!validAssets || !validAssets.has(src)) fail(where, `image ${JSON.stringify(src)} is not a validated dist/ asset`);
  return src;
}

const RUN_KINDS = ['strong', 'em', 'code', 'link'];
function run(r, where) {
  if (typeof r === 'string') return text(r, where);
  if (!isObj(r)) fail(where, 'inline run must be a string or an object');
  const ks = Object.keys(r);
  if (ks.length !== 1 || !RUN_KINDS.includes(ks[0])) fail(where, `inline run must have exactly one of ${RUN_KINDS.join(', ')} (got ${JSON.stringify(ks)})`);
  const k = ks[0];
  if (k === 'link') { keys(r.link, `${where}.link`, ['label', 'href']); text(r.link.label, `${where}.link.label`); assertSafeUrl(r.link.href, `${where}.link.href`); }
  else text(r[k], `${where}.${k}`);
  return r;
}
const runs = (v, where) => arr(v, where).forEach((r, i) => run(r, `${where}[${i}]`));

const STATUSES = ['fail', 'pass', 'compare'];
function block(b, where, ctx) {
  if (!isObj(b) || typeof b.type !== 'string') fail(where, 'block must be an object with a type');
  switch (b.type) {
    case 'p': keys(b, where, ['type', 'runs']); runs(b.runs, `${where}.runs`); break;
    case 'list':
      keys(b, where, ['type', 'ordered', 'items']);
      if (typeof b.ordered !== 'boolean') fail(`${where}.ordered`, 'must be a boolean');
      arr(b.items, `${where}.items`).forEach((it, i) => runs(it, `${where}.items[${i}]`));
      break;
    case 'code':
      keys(b, where, ['type', 'label', 'lang', 'code'], ['copyable']);
      text(b.label, `${where}.label`);
      if (typeof b.lang !== 'string' || !SLUG.test(b.lang)) fail(`${where}.lang`, 'must be a lowercase language slug');
      str(b.code, `${where}.code`);
      if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(b.code) || /\r/.test(b.code)) fail(`${where}.code`, 'contains a control character or CR');
      if (b.copyable !== undefined && typeof b.copyable !== 'boolean') fail(`${where}.copyable`, 'must be a boolean');
      break;
    case 'architecture':
      keys(b, where, ['type', 'caption', 'columns', 'connectors']);
      text(b.caption, `${where}.caption`);
      if (!Array.isArray(b.columns) || b.columns.length !== 3) fail(`${where}.columns`, 'needs exactly 3 columns (inputs, core, outputs)');
      b.columns.forEach((c, i) => {
        const w = `${where}.columns[${i}]`;
        keys(c, w, ['title', 'items']); text(c.title, `${w}.title`);
        arr(c.items, `${w}.items`).forEach((it, j) => { keys(it, `${w}.items[${j}]`, ['name', 'detail']); text(it.name, `${w}.items[${j}].name`); text(it.detail, `${w}.items[${j}].detail`); });
      });
      if (!Array.isArray(b.connectors) || b.connectors.length !== 2) fail(`${where}.connectors`, 'needs exactly 2 connector labels');
      b.connectors.forEach((c, i) => text(c, `${where}.connectors[${i}]`));
      break;
    case 'evidence':
      keys(b, where, ['type', 'caption', 'cards']);
      text(b.caption, `${where}.caption`);
      arr(b.cards, `${where}.cards`).forEach((c, i) => {
        const w = `${where}.cards[${i}]`;
        keys(c, w, ['title', 'badge', 'status', 'imgSrc', 'imgW', 'imgH', 'imgAlt', 'summary', 'facts']);
        for (const k of ['title', 'badge', 'imgAlt', 'summary']) text(c[k], `${w}.${k}`);
        if (!STATUSES.includes(c.status)) fail(`${w}.status`, `must be one of ${STATUSES.join(', ')}`);
        assertSafeImage(c.imgSrc, ctx.validAssets, `${w}.imgSrc`);
        int(c.imgW, `${w}.imgW`); int(c.imgH, `${w}.imgH`);
        arr(c.facts, `${w}.facts`).forEach((f, j) => { keys(f, `${w}.facts[${j}]`, ['k', 'v']); text(f.k, `${w}.facts[${j}].k`); text(f.v, `${w}.facts[${j}].v`); });
      });
      break;
    case 'callout': keys(b, where, ['type', 'title', 'runs']); text(b.title, `${where}.title`); runs(b.runs, `${where}.runs`); break;
    case 'video':
      // Click-to-play: only the poster loads with the page; the MP4 and captions are fetched on Play.
      // silent: true marks a video without an audio track, so the player never promises audio it does not have.
      keys(b, where, ['type', 'label', 'caption', 'poster', 'posterW', 'posterH', 'posterAlt', 'src', 'captions', 'seconds'], ['silent']);
      if ('silent' in b && b.silent !== true) fail(`${where}.silent`, 'must be true when present');
      for (const k of ['label', 'caption', 'posterAlt']) text(b[k], `${where}.${k}`);
      assertSafeImage(b.poster, ctx.validAssets, `${where}.poster`);
      int(b.posterW, `${where}.posterW`); int(b.posterH, `${where}.posterH`); int(b.seconds, `${where}.seconds`);
      assertSafeMedia(b.src, ctx.validMedia, 'mp4', `${where}.src`);
      assertSafeMedia(b.captions, ctx.validMedia, 'vtt', `${where}.captions`);
      break;
    case 'bars':
      // Measured shares as horizontal bars. Values are percentages (0 to 100, one decimal at most); the printed value is
      // derived from the number, so the bar length and its label cannot disagree.
      keys(b, where, ['type', 'caption', 'rows']);
      text(b.caption, `${where}.caption`);
      arr(b.rows, `${where}.rows`, { min: 2 }).forEach((r, i) => {
        const w = `${where}.rows[${i}]`;
        keys(r, w, ['label', 'value', 'detail']);
        text(r.label, `${w}.label`); text(r.detail, `${w}.detail`);
        if (typeof r.value !== 'number' || !Number.isFinite(r.value) || r.value < 0 || r.value > 100 || Math.round(r.value * 10) !== r.value * 10) fail(`${w}.value`, 'must be a percentage from 0 to 100 with at most one decimal');
      });
      break;
    default: fail(where, `unknown block type ${JSON.stringify(b.type)}`);
  }
}

const TOP = ['slug', 'anchor', 'eyebrow', 'title', 'description', 'datePublished', 'lead', 'badges', 'links', 'sections'];
/** Throws on the first problem; returns the spec unchanged when it is valid. */
export function validateSpec(spec, { validAssets, validMedia } = {}) {
  keys(spec, 'spec', TOP);
  if (typeof spec.slug !== 'string' || !SLUG.test(spec.slug)) fail('slug', 'must match /^[a-z0-9]+(?:-[a-z0-9]+)*$/');
  if (typeof spec.anchor !== 'string' || !SLUG.test(spec.anchor)) fail('anchor', 'must be a home-page section id slug');
  for (const k of ['eyebrow', 'title', 'description']) text(spec[k], k);
  if (typeof spec.datePublished !== 'string' || !DATE.test(spec.datePublished)) fail('datePublished', 'must be YYYY-MM-DD');
  // Round-trip through UTC so a rollover date such as 2026-02-31 (which Date silently turns into March 3) fails closed.
  const parsed = new Date(`${spec.datePublished}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== spec.datePublished) fail('datePublished', 'must be a real YYYY-MM-DD calendar date');
  arr(spec.lead, 'lead').forEach((p, i) => runs(p, `lead[${i}]`));
  arr(spec.badges, 'badges').forEach((b, i) => text(b, `badges[${i}]`));
  arr(spec.links, 'links').forEach((l, i) => { keys(l, `links[${i}]`, ['label', 'href']); text(l.label, `links[${i}].label`); assertSafeUrl(l.href, `links[${i}].href`); });
  const ids = new Set();
  arr(spec.sections, 'sections').forEach((s, i) => {
    const w = `sections[${i}]`;
    keys(s, w, ['id', 'title', 'blocks']);
    if (typeof s.id !== 'string' || !SLUG.test(s.id)) fail(`${w}.id`, 'must match /^[a-z0-9]+(?:-[a-z0-9]+)*$/');
    if (ids.has(s.id)) fail(`${w}.id`, `duplicate section id "${s.id}"`);
    ids.add(s.id);
    text(s.title, `${w}.title`);
    arr(s.blocks, `${w}.blocks`).forEach((b, j) => block(b, `${w}.blocks[${j}]`, { validAssets, validMedia }));
  });
  return spec;
}

// ---------- HTML ----------
const isExternal = (href) => /^https:/i.test(href);
const linkHtml = (label, href, cls = '') => isExternal(href)
  ? `<a${cls ? ` class="${cls}"` : ''} href="${esc(href)}" target="_blank" rel="noopener">${esc(label)}<span class="sr-only"> (opens in a new tab)</span></a>`
  : `<a${cls ? ` class="${cls}"` : ''} href="${esc(href)}">${esc(label)}</a>`;
export function runHtml(r) {
  if (typeof r === 'string') return esc(r);
  if ('strong' in r) return `<strong>${esc(r.strong)}</strong>`;
  if ('em' in r) return `<em>${esc(r.em)}</em>`;
  if ('code' in r) return `<code>${esc(r.code)}</code>`;
  return linkHtml(r.link.label, r.link.href);
}
const runsHtml = (rs) => rs.map(runHtml).join('');
export const pctText = (v) => `${v.toFixed(1)}%`;
const STATUS_LABEL = { fail: 'Fail', pass: 'Pass', compare: 'Fail, then pass' };
const PLAY = '<svg class="cs-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>';
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
export const fmtDur = (n) => [Math.floor(n / 60) && plural(Math.floor(n / 60), 'minute'), n % 60 && plural(n % 60, 'second')].filter(Boolean).join(' ');
const ARROW = '<svg class="cs-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function blockHtml(b, sid, n) {
  const id = `${sid}-${n}`;
  switch (b.type) {
    case 'p': return `<p>${runsHtml(b.runs)}</p>`;
    case 'list': { const t = b.ordered ? 'ol' : 'ul'; return `<${t}>${b.items.map((it) => `<li>${runsHtml(it)}</li>`).join('')}</${t}>`; }
    case 'code':
      return `<div class="cs-code"><div class="cs-code-h"><span class="cs-code-k" id="${id}-k">${esc(b.label)}</span>` +
        (b.copyable ? `<button type="button" class="cs-copy" data-cs-copy="${id}" aria-describedby="${id}-k">Copy</button>` : '') +
        `</div><pre tabindex="0" aria-labelledby="${id}-k"><code id="${id}" class="language-${esc(b.lang)}">${esc(b.code)}</code></pre></div>`;
    case 'architecture': {
      const col = (c, cls, ordered) => { const t = ordered ? 'ol' : 'ul'; return `<div class="arch-col ${cls}"><p class="arch-k">${esc(c.title)}</p><${t}>${c.items.map((it) => `<li><b>${esc(it.name)}</b><span>${esc(it.detail)}</span></li>`).join('')}</${t}></div>`; };
      const [a, core, out] = b.columns;
      return `<figure class="arch" aria-labelledby="${id}-cap"><div class="arch-grid">${col(a, 'arch-in')}` +
        `<div class="arch-link"><span>${esc(b.connectors[0])}</span></div>${col(core, 'arch-core', true)}` +
        `<div class="arch-link"><span>${esc(b.connectors[1])}</span></div>${col(out, 'arch-out')}</div>` +
        `<figcaption id="${id}-cap">${esc(b.caption)}</figcaption></figure>`;
    }
    case 'evidence':
      return `<figure class="cs-evidence" aria-labelledby="${id}-cap">${b.cards.map((c) =>
        `<div class="cs-ev-card"><div class="cs-ev-h"><p class="cs-ev-t">${esc(c.title)}</p><span class="cs-status is-${c.status}">${STATUS_LABEL[c.status]}</span><span class="cs-badge">${esc(c.badge)}</span></div>` +
        `<div class="cs-ev-frame"><img src="${esc(c.imgSrc)}" width="${c.imgW}" height="${c.imgH}" alt="${esc(c.imgAlt)}" loading="eager" decoding="async"></div>` +
        `<p class="cs-ev-sum">${esc(c.summary)}</p><dl class="cs-facts">${c.facts.map((f) => `<div><dt>${esc(f.k)}</dt><dd>${esc(f.v)}</dd></div>`).join('')}</dl></div>`).join('')}` +
        `<figcaption id="${id}-cap">${esc(b.caption)}</figcaption></figure>`;
    case 'video':
      return `<figure class="cs-demo" data-cs-demo aria-labelledby="${id}-cap"><div class="cs-demo-stage"><div class="cs-demo-frame">` +
        `<img src="${esc(b.poster)}" width="${b.posterW}" height="${b.posterH}" alt="${esc(b.posterAlt)}" loading="eager" decoding="async"></div>` +
        `<button type="button" class="cs-demo-play" data-cs-play data-src="${esc(b.src)}" data-captions="${esc(b.captions)}" data-label="${esc(b.label)}"${b.silent ? ' data-silent' : ''}>${PLAY}<span>Play the ${esc(b.label)}</span><span class="sr-only">, ${fmtDur(b.seconds)}, ${b.silent ? 'no audio, with English captions' : 'with audio and English captions'}</span></button></div>` +
        `<figcaption id="${id}-cap">${esc(b.caption)}</figcaption></figure>`;
    case 'bars':
      return `<figure class="cs-bars" aria-labelledby="${id}-cap"><ul class="cs-bars-list">${b.rows.map((r) =>
        `<li><span class="cs-bar-k">${esc(r.label)}</span><span class="cs-bar-v">${pctText(r.value)}</span>` +
        `<span class="cs-bar-track" aria-hidden="true"><span class="cs-bar-fill" style="width:${r.value}%"></span></span><span class="cs-bar-d">${esc(r.detail)}</span></li>`).join('')}</ul>` +
        `<figcaption id="${id}-cap">${esc(b.caption)}</figcaption></figure>`;
    case 'callout': return `<div class="cs-callout" role="note" aria-labelledby="${id}-t"><p class="cs-callout-t" id="${id}-t">${esc(b.title)}</p><p>${runsHtml(b.runs)}</p></div>`;
    default: throw new SpecError(`unknown block type ${b.type}`);
  }
}

/** Fills {{placeholders}} in one pass (inserted values are never rescanned). Unknown or unused placeholders throw. */
export function fillTemplate(template, values) {
  const used = new Set();
  const outStr = template.replace(/\{\{(\w+)\}\}/g, (m, k) => {
    if (!Object.hasOwn(values, k)) throw new SpecError(`template placeholder ${m} has no value`);
    used.add(k); return String(values[k]);
  });
  const unused = Object.keys(values).filter((k) => !used.has(k));
  if (unused.length) throw new SpecError(`template never uses ${unused.join(', ')}`);
  return outStr;
}

/** Pages live under /work/ (case studies) or /notes/ (field notes); both use the same spec, template and stylesheet. */
export const BASES = ['work', 'notes'];
const baseOf = (base) => { if (!BASES.includes(base)) throw new SpecError(`base must be one of ${BASES.join(', ')} (got ${JSON.stringify(base)})`); return base; };

export function renderHtml(spec, { template, siteUrl, author, base = 'work' }) {
  baseOf(base);
  const url = `${siteUrl}${base}/${spec.slug}/`, mdHref = `/${base}/${spec.slug}.md`;
  const sections = spec.sections.map((s, i) =>
    `<section id="${s.id}" aria-labelledby="${s.id}-h"><h2 id="${s.id}-h"><span class="n" aria-hidden="true">${String(i + 1).padStart(2, '0')}</span>${esc(s.title)}</h2>\n` +
    s.blocks.map((b, j) => blockHtml(b, s.id, j + 1)).join('\n') + '\n</section>').join('\n');
  const jsonld = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'Article', headline: spec.title, description: spec.description, datePublished: spec.datePublished, url,
    author: { '@type': 'Person', name: author, url: siteUrl }, isPartOf: { '@type': 'WebSite', url: siteUrl },
  }).replace(/</g, '\\u003c');
  return fillTemplate(template, {
    title: esc(spec.title), description: esc(spec.description), url: esc(url), siteUrl: esc(siteUrl), mdHref: esc(mdHref), anchor: esc(spec.anchor),
    eyebrow: esc(spec.eyebrow), datePublished: esc(spec.datePublished), author: esc(author),
    lead: spec.lead.map((p) => `<p>${runsHtml(p)}</p>`).join(''),
    badges: spec.badges.map((b) => `<span class="cs-badge">${esc(b)}</span>`).join(''),
    links: spec.links.map((l, i) => (isExternal(l.href)
      ? `<a class="cs-btn${i === 0 ? ' is-primary' : ''}" href="${esc(l.href)}" target="_blank" rel="noopener">${esc(l.label)} ${ARROW}<span class="sr-only"> (opens in a new tab)</span></a>`
      : `<a class="cs-btn${i === 0 ? ' is-primary' : ''}" href="${esc(l.href)}">${esc(l.label)}</a>`)).join(''),
    toc: spec.sections.map((s) => `<li><a href="#${s.id}">${esc(s.title)}</a></li>`).join(''),
    sections, jsonld,
  });
}

// ---------- Markdown ----------
// Text escapes: every CommonMark punctuation that could start markup, plus < and > so no raw HTML tag can form.
export const mdText = (s) => String(s).replace(/[\\`*_[\]<>]/g, (c) => `\\${c}`);
const mdLineStart = (s) => s.replace(/^(#{1,6}\s|[-+]\s|\d+[.)]\s|>)/, (m) => `\\${m}`);
const longestTicks = (s) => Math.max(0, ...(String(s).match(/`+/g) || []).map((t) => t.length));
export function mdCode(s) {
  const n = longestTicks(s) + 1, fence = '`'.repeat(n), pad = /^`|`$|^ .* $/.test(s) ? ' ' : '';
  return `${fence}${pad}${s}${pad}${fence}`;
}
const mdHref = (h) => h.replace(/[()<> ]/g, (c) => encodeURIComponent(c));
export function runMd(r) {
  if (typeof r === 'string') return mdText(r);
  if ('strong' in r) return `**${mdText(r.strong)}**`;
  if ('em' in r) return `*${mdText(r.em)}*`;
  if ('code' in r) return mdCode(r.code);
  return `[${mdText(r.link.label)}](${mdHref(r.link.href)})`;
}
const runsMd = (rs) => mdLineStart(rs.map(runMd).join(''));
const STATUS_MD = { fail: 'FAIL', pass: 'PASS', compare: 'FAIL, then PASS' };

function blockMd(b) {
  switch (b.type) {
    case 'p': return runsMd(b.runs);
    case 'list': return b.items.map((it, i) => `${b.ordered ? `${i + 1}.` : '-'} ${runsMd(it)}`).join('\n');
    case 'code': {
      const fence = '`'.repeat(Math.max(3, longestTicks(b.code) + 1));
      return `${mdText(b.label)}:\n\n${fence}${b.lang}\n${b.code.replace(/\n+$/, '')}\n${fence}`;
    }
    case 'architecture': {
      const [a, core, out] = b.columns;
      // Item names may carry their own step numbers ("1. ui-gate"), so every column is a plain bullet list.
      const col = (c) => `**${mdText(c.title)}**\n\n${c.items.map((it) => `- **${mdText(it.name)}**: ${mdText(it.detail)}`).join('\n')}`;
      return `Flow: ${mdText(a.title)} → (${mdText(b.connectors[0])}) → ${mdText(core.title)} → (${mdText(b.connectors[1])}) → ${mdText(out.title)}\n\n` +
        `${col(a)}\n\n${col(core)}\n\n${col(out)}\n\n*${mdText(b.caption)}*`;
    }
    case 'evidence':
      return b.cards.map((c) => `![${mdText(c.imgAlt)}](${mdHref(c.imgSrc)})\n\n**${mdText(c.title)}** (${mdText(c.badge)}, ${STATUS_MD[c.status]})\n\n${mdLineStart(mdText(c.summary))}\n\n` +
        c.facts.map((f) => `- **${mdText(f.k)}**: ${mdText(f.v)}`).join('\n')).join('\n\n') + `\n\n*${mdText(b.caption)}*`;
    case 'video':
      return `![${mdText(b.posterAlt)}](${mdHref(b.poster)})\n\n[${mdText(`Watch the ${b.label} (${fmtDur(b.seconds)}, MP4)`)}](${mdHref(b.src)}) · [English captions (WebVTT)](${mdHref(b.captions)})\n\n*${mdText(b.caption)}*`;
    case 'bars': return b.rows.map((r) => `- **${mdText(r.label)}**: ${pctText(r.value)} (${mdText(r.detail)})`).join('\n') + `\n\n*${mdText(b.caption)}*`;
    case 'callout': return `> **${mdText(b.title)}**\n>\n> ${b.runs.map(runMd).join('')}`;
    default: throw new SpecError(`unknown block type ${b.type}`);
  }
}

export function renderMarkdown(spec, { siteUrl, base = 'work' }) {
  baseOf(base);
  const parts = [
    `# ${mdText(spec.title)}`,
    `*${mdText(spec.eyebrow)}* · Published ${spec.datePublished} · ${siteUrl}${base}/${spec.slug}/`,
    ...spec.lead.map(runsMd),
    spec.badges.map(mdText).join(' · '),
    spec.links.map((l) => `- [${mdText(l.label)}](${mdHref(l.href)})`).join('\n'),
    ...spec.sections.flatMap((s, i) => [`## ${i + 1}. ${mdText(s.title)}`, ...s.blocks.map(blockMd)]),
  ];
  const md = parts.join('\n\n') + '\n';
  if (/—/.test(md)) throw new SpecError('markdown output contains an em dash');
  return md;
}

/** Every human-readable string in the spec, in order (for parity tests and word counts). */
export function textsOf(spec) {
  const outArr = [spec.eyebrow, spec.title];
  const runT = (r) => (typeof r === 'string' ? r : r.link ? r.link.label : Object.values(r)[0]);
  const runsT = (rs) => outArr.push(...rs.map(runT));
  spec.lead.forEach(runsT); outArr.push(...spec.badges, ...spec.links.map((l) => l.label));
  for (const s of spec.sections) {
    outArr.push(s.title);
    for (const b of s.blocks) {
      if (b.type === 'p') runsT(b.runs);
      else if (b.type === 'list') b.items.forEach(runsT);
      else if (b.type === 'code') outArr.push(b.label, ...b.code.split('\n').filter((l) => l.trim()));
      else if (b.type === 'architecture') { outArr.push(b.caption, ...b.connectors); for (const c of b.columns) { outArr.push(c.title); for (const it of c.items) outArr.push(it.name, it.detail); } }
      else if (b.type === 'evidence') { outArr.push(b.caption); for (const c of b.cards) { outArr.push(c.title, c.badge, c.summary, c.imgAlt); for (const f of c.facts) outArr.push(f.k, f.v); } }
      else if (b.type === 'callout') { outArr.push(b.title); runsT(b.runs); }
      else if (b.type === 'bars') { outArr.push(b.caption); for (const r of b.rows) outArr.push(r.label, pctText(r.value), r.detail); }
      else if (b.type === 'video') outArr.push(b.label, b.caption, b.posterAlt);
    }
  }
  return outArr;
}

/** Parses a spec file after filling {{name}} placeholders with build-time facts (JSON-escaped, one pass, never
 *  rescanned). An unknown or unused placeholder throws, so a fact cannot silently drop off the page. */
export function parseSpec(raw, vars = {}) {
  for (const k of Object.keys(vars)) if (!/^\w+$/.test(k)) throw new SpecError(`spec placeholder name ${JSON.stringify(k)} must be a word`);
  // A placeholder-shaped token that is not exactly {{word}} ({{concord-metric}}, {{ m }}, {{m}, {{ m }) fails closed instead of
  // shipping literally. Other brace text, such as a GitHub Actions ${{ !cancelled() }} expression in a code block, is content.
  const bad = /\{\{\s*[\w.-]+\s*\}\}?/g;
  for (const m of String(raw).matchAll(bad)) if (!/^\{\{\w+\}\}$/.test(m[0])) throw new SpecError(`spec has a malformed placeholder ${JSON.stringify(m[0])}`);
  const escaped = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, JSON.stringify(String(v)).slice(1, -1)]));
  return JSON.parse(fillTemplate(raw, escaped));
}

/** Validate, then render both outputs from the same object. */
export function renderCaseStudy(spec, { template, siteUrl, author, validAssets, validMedia, base = 'work' }) {
  baseOf(base);
  validateSpec(spec, { validAssets, validMedia });
  const html = renderHtml(spec, { template, siteUrl, author, base });
  const md = renderMarkdown(spec, { siteUrl, base });
  const words = textsOf(spec).join(' ').split(/\s+/).filter(Boolean).length;
  return { html, md, words, url: `${siteUrl}${base}/${spec.slug}/`, mdHref: `/${base}/${spec.slug}.md` };
}
