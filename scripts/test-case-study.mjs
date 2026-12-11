#!/usr/bin/env node
// Case-study renderer tests: strict spec validation, URL/image safety, HTML and JSON-LD escaping, Markdown output
// (fences, inline code, zero raw HTML), HTML/Markdown content parity, and build integration in a disposable site copy.
//
//   node --test scripts/test-case-study.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertSafeImage, assertSafeUrl, esc, mdCode, parseSpec, pctText, renderCaseStudy, renderHtml, renderMarkdown, textsOf, validateSpec,
} from './lib/case-study.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SPEC_PATH = path.join(REPO, 'src', 'work', 'merge-gates.json');
const TEMPLATE = readFileSync(path.join(REPO, 'src', 'work', 'case-study.html'), 'utf8');
const ASSETS = new Set(['/assets/proof-pr-gate.jpg', '/assets/proof-ui-gate.jpg']);
const OPTS = { template: TEMPLATE, siteUrl: 'https://kellyseale.com/', author: 'Kelly Seale', validAssets: ASSETS };
const spec = () => JSON.parse(readFileSync(SPEC_PATH, 'utf8'));
const tiny = (over = {}) => ({
  slug: 'demo', anchor: 'work', eyebrow: 'Case study', title: 'T', description: 'D', datePublished: '2026-12-10',
  lead: [['Lead']], badges: ['MIT'], links: [{ label: 'Repo', href: 'https://github.com/x/y' }],
  sections: [{ id: 'one', title: 'One', blocks: [{ type: 'p', runs: ['Body'] }] }], ...over,
});
const withBlock = (b) => tiny({ sections: [{ id: 'one', title: 'One', blocks: [b] }] });
const bad = (s, re) => assert.throws(() => validateSpec(s, { validAssets: ASSETS }), re);
// A real tag, not an escaped \< from the Markdown renderer.
const HTML_TAG = /(?<!\\)<\/?[a-z][^>]*>/i;
const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const unMd = (s) => s.replace(/\\([\\`*_[\]<>#+\-.)])/g, '$1');

test('the shipped merge-gates spec validates and covers the six required sections in order', () => {
  const s = validateSpec(spec(), { validAssets: ASSETS });
  assert.equal(s.slug, 'merge-gates');
  assert.deepEqual(s.sections.map((x) => x.id), ['why-merge-gates', 'architecture', 'stale-receipt-catch', 'visual-gate-catch', 'run-both', 'releases']);
  const types = s.sections.flatMap((x) => x.blocks.map((b) => b.type));
  for (const t of ['p', 'list', 'code', 'architecture', 'evidence', 'callout']) assert.ok(types.includes(t), `spec uses block type ${t}`);
  assert.equal(s.sections.find((x) => x.id === 'run-both').blocks.filter((b) => b.type === 'code' && b.copyable).length, 4);
});

test('top-level fields fail closed: missing, unknown, empty, wrong type, bad slug, bad date', () => {
  for (const k of ['slug', 'anchor', 'eyebrow', 'title', 'description', 'datePublished', 'lead', 'badges', 'links', 'sections']) {
    const s = tiny(); delete s[k]; bad(s, new RegExp(`missing "${k}"`));
  }
  bad(tiny({ extra: 1 }), /unknown key "extra"/);
  bad(tiny({ title: '' }), /title: must be a non-empty string/);
  bad(tiny({ title: '   ' }), /title: must be a non-empty string/);
  bad(tiny({ title: 7 }), /title: must be a non-empty string/);
  bad(tiny({ badges: 'MIT' }), /badges: must be an array/);
  bad(tiny({ badges: [] }), /badges: needs at least 1/);
  bad(tiny({ slug: 'Merge_Gates' }), /slug: must match/);
  bad(tiny({ slug: 'merge--gates' }), /slug: must match/);
  bad(tiny({ datePublished: '12/10/2026' }), /datePublished: must be YYYY-MM-DD/);
  // Rollover dates match the pattern and Date.parse accepts them, so only a UTC round trip catches them.
  for (const d of ['2026-02-31', '2026-04-31', '2026-02-29', '2026-13-01', '2026-00-10', '2026-12-00']) bad(tiny({ datePublished: d }), /datePublished: must be a real YYYY-MM-DD calendar date/);
  for (const d of ['2028-02-29', '2026-12-31', '2026-01-01']) assert.doesNotThrow(() => validateSpec(tiny({ datePublished: d }), { validAssets: ASSETS }), d);
  bad(tiny({ title: 'A \u2014 B' }), /em dash/);
  bad(tiny({ title: 'line\nbreak' }), /control character/);
  bad(null, /must be an object/);
  bad([], /must be an object/);
});

test('section ids must be slugs and unique', () => {
  bad(tiny({ sections: [{ id: 'Bad Id', title: 'x', blocks: [{ type: 'p', runs: ['x'] }] }] }), /sections\[0\]\.id: must match/);
  const dup = { id: 'same', title: 'x', blocks: [{ type: 'p', runs: ['x'] }] };
  bad(tiny({ sections: [dup, { ...dup }] }), /duplicate section id "same"/);
  bad(tiny({ sections: [{ id: 'one', title: 'x', blocks: [], extra: true }] }), /unknown key "extra"/);
  bad(tiny({ sections: [{ id: 'one', title: 'x', blocks: [] }] }), /blocks: needs at least 1/);
});

test('block types are strict: unknown types, unknown keys and wrong shapes fail', () => {
  bad(withBlock({ type: 'html', html: '<b>x</b>' }), /unknown block type "html"/);
  bad(withBlock({ type: 'p', runs: ['x'], extra: 1 }), /unknown key "extra"/);
  bad(withBlock({ type: 'list', ordered: 'no', items: [['x']] }), /ordered: must be a boolean/);
  bad(withBlock({ type: 'list', ordered: false, items: [[]] }), /items\[0\]: needs at least 1/);
  bad(withBlock({ type: 'code', label: 'x', lang: 'Shell Script', code: 'ls' }), /lang: must be a lowercase language slug/);
  bad(withBlock({ type: 'code', label: 'x', lang: 'sh', code: 'ls', copyable: 'yes' }), /copyable: must be a boolean/);
  bad(withBlock({ type: 'code', label: 'x', lang: 'sh', code: 'ls\r\n' }), /control character or CR/);
  const col = { title: 'c', items: [{ name: 'n', detail: 'd' }] };
  bad(withBlock({ type: 'architecture', caption: 'c', columns: [col, col], connectors: ['a', 'b'] }), /exactly 3 columns/);
  bad(withBlock({ type: 'architecture', caption: 'c', columns: [col, col, col], connectors: ['a'] }), /exactly 2 connector labels/);
  bad(withBlock({ type: 'architecture', caption: 'c', columns: [col, col, { title: 'c', items: [{ name: 'n' }] }], connectors: ['a', 'b'] }), /missing "detail"/);
  const card = { title: 't', badge: 'b', status: 'fail', imgSrc: '/assets/proof-ui-gate.jpg', imgW: 720, imgH: 450, imgAlt: 'alt', summary: 's', facts: [{ k: 'k', v: 'v' }] };
  assert.doesNotThrow(() => validateSpec(withBlock({ type: 'evidence', caption: 'c', cards: [card] }), { validAssets: ASSETS }));
  bad(withBlock({ type: 'evidence', caption: 'c', cards: [{ ...card, status: 'warn' }] }), /status: must be one of fail, pass, compare/);
  bad(withBlock({ type: 'evidence', caption: 'c', cards: [{ ...card, imgW: 0 }] }), /imgW: must be a positive integer/);
  bad(withBlock({ type: 'evidence', caption: 'c', cards: [{ ...card, imgH: 4.5 }] }), /imgH: must be a positive integer/);
  bad(withBlock({ type: 'evidence', caption: 'c', cards: [{ ...card, facts: [{ k: 'k' }] }] }), /missing "v"/);
  bad(withBlock({ type: 'callout', title: 't' }), /missing "runs"/);
});

test('inline runs: a non-empty string or exactly one of strong, em, code, link', () => {
  const p = (r) => withBlock({ type: 'p', runs: [r] });
  for (const r of ['x', { strong: 'x' }, { em: 'x' }, { code: 'x' }, { link: { label: 'x', href: '/work/' } }]) assert.doesNotThrow(() => validateSpec(p(r), { validAssets: ASSETS }));
  bad(p(''), /must be a non-empty string/);
  bad(p(5), /inline run must be a string or an object/);
  bad(p(null), /inline run must be a string or an object/);
  bad(p({ strong: 'x', em: 'y' }), /exactly one of strong, em, code, link/);
  bad(p({ html: '<b>x</b>' }), /exactly one of strong, em, code, link/);
  bad(p({}), /exactly one of strong, em, code, link/);
  bad(p({ code: '' }), /must be a non-empty string/);
  bad(p({ link: { label: 'x' } }), /missing "href"/);
  bad(p({ link: { label: 'x', href: '/a', title: 't' } }), /unknown key "title"/);
  bad(p({ link: { label: 'x', href: 'javascript:alert(1)' } }), /unsafe URL/);
});

test('assertSafeUrl allows https:// and canonical root-relative paths only', () => {
  for (const ok of ['https://github.com/jordnlvr/ui-gate', 'https://www.npmjs.com/package/@jordnlvr/pr-proof-gate', '/', '/work/merge-gates.md', '/#work', '/work/merge-gates/?palette=mint'])
    assert.equal(assertSafeUrl(ok), ok);
  for (const no of ['http://example.com', 'javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,x', 'vbscript:msgbox', 'ftp://x', 'mailto:a@b.c',
    '//evil.example/x', '/../etc/passwd', '/a/../b', '/a\\b', '/a%2e%2e/b', '/a\u0000b', '/a b', 'https://user:pass@example.com/', 'https://user@example.com/',
    'https://exa\tmple.com', ' https://example.com', 'work/merge-gates/', '', 'https://']) assert.throws(() => assertSafeUrl(no), /unsafe|unparseable|non-empty/, no);
});

test('root-relative paths must be canonical: no empty, . or .. segment and no encoded dot, slash or backslash', () => {
  for (const ok of ['/work/merge-gates/', '/work/merge-gates.md', '/work/merge-gates/?next=/a//b', '/#a/./b', '/assets/proof-ui-gate.jpg'])
    assert.equal(assertSafeUrl(ok), ok);
  for (const no of ['/work//merge-gates/', '/work/./merge-gates/', '/work/%2e/merge-gates/', '/work/%2E%2E/merge-gates/', '/work/.%2e/x', '/work%2fmerge-gates/',
    '/work%5cmerge-gates/', '/work/merge-gates/.', '/work/merge-gates/..', '/./', '/work//?q=1', '/work/./#top', '/work\\merge-gates/'])
    assert.throws(() => assertSafeUrl(no), /unsafe root-relative URL/, no);
  // The same rule guards links inside the spec, so a non-canonical link fails the whole spec.
  bad(tiny({ links: [{ label: 'x', href: '/work//merge-gates/' }] }), /links\[0\]\.href: unsafe root-relative URL/);
});

test('assertSafeImage allows only validated /assets/ images that ship in dist/', () => {
  assert.equal(assertSafeImage('/assets/proof-ui-gate.jpg', ASSETS), '/assets/proof-ui-gate.jpg');
  for (const no of ['/assets/og-card.png', '/assets/proof-missing.jpg', 'assets/proof-ui-gate.jpg', '/img/proof-ui-gate.jpg', '/assets/../proof-ui-gate.jpg',
    '/assets/sub/proof.jpg', 'https://example.com/assets/proof-ui-gate.jpg', '/assets/proof-ui-gate.svg', '//cdn.example/assets/x.jpg'])
    assert.throws(() => assertSafeImage(no, ASSETS), /image|unsafe/, no);
  assert.throws(() => assertSafeImage('/assets/proof-ui-gate.jpg', undefined), /not a validated dist\/ asset/);
});

test('esc escapes all five HTML-significant characters', () => {
  assert.equal(esc(`<a href="x" title='y'>&</a>`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
});

test('hostile text is escaped in HTML, JSON-LD and Markdown', () => {
  const evil = '</script><img src=x onerror=alert(1)>"\'&';
  const s = tiny({ title: evil, description: evil, lead: [[evil, { code: evil }, { strong: evil }]], badges: [evil],
    sections: [{ id: 'one', title: evil, blocks: [{ type: 'p', runs: [evil, { link: { label: evil, href: '/x?a=1&b="2"' } }] }, { type: 'code', label: evil, lang: 'sh', code: evil, copyable: true }] }] });
  const { html, md } = renderCaseStudy(s, OPTS);
  assert.doesNotMatch(html, /<img src=x/);
  assert.equal((html.match(/<\/script>/g) || []).length, 4, 'only the template\'s own four script tags close (palette, JSON-LD, mode toggle, Ctrl K loader)');
  const ld = /<script type="application\/ld\+json">([^]*?)<\/script>/.exec(html)[1];
  assert.doesNotMatch(ld, /</);
  assert.equal(JSON.parse(ld).headline, evil);
  assert.match(html, /href="\/x\?a=1&amp;b=&quot;2&quot;"/);
  // Code spans and fences are literal in Markdown; everywhere else the hostile text must be escaped.
  const prose = md.replace(/^(`{3,})[^\n]*\n[^]*?\n\1$/gm, '').replace(/(`+)[^`][^]*?\1/g, '');
  assert.doesNotMatch(prose, HTML_TAG);
  assert.match(prose, /\\<\/script\\>\\<img src=x onerror=alert\(1\)\\>/);
});

test('Markdown output: LF only, one trailing newline, no em dash, no raw HTML, sized fences and inline code', () => {
  const s = tiny({ sections: [{ id: 'one', title: 'One', blocks: [
    { type: 'p', runs: ['Use ', { code: 'a`b' }, ' and ', { code: '``x``' }, '.'] },
    { type: 'p', runs: ['# not a heading <b>bold</b> *x* _y_ [z](w)'] },
    { type: 'code', label: 'fenced', lang: 'md', code: 'before\n```\ninside\n````\nafter' },
  ] }] });
  const md = renderMarkdown(validateSpec(s, { validAssets: ASSETS }), { siteUrl: 'https://kellyseale.com/' });
  assert.doesNotMatch(md, /\r/);
  assert.ok(md.endsWith('\n') && !md.endsWith('\n\n'));
  assert.doesNotMatch(md, /\u2014/);
  assert.doesNotMatch(md, HTML_TAG);
  assert.match(md, /Use ``a`b`` and ``` ``x`` ```\./);
  assert.match(md, /^\\# not a heading \\<b\\>bold\\<\/b\\> \\\*x\\\* \\_y\\_ \\\[z\\\]\(w\)$/m);
  assert.match(md, /\n`````md\nbefore\n```\ninside\n````\nafter\n`````\n/);
  assert.equal(mdCode('plain'), '`plain`');
  assert.equal(mdCode('`x'), '`` `x ``');
});

test('the shipped spec renders HTML and Markdown with full content parity', () => {
  const s = spec();
  const { html, md } = renderCaseStudy(s, OPTS);
  const page = decode(html), plain = unMd(md);
  for (const t of textsOf(s)) {
    assert.ok(page.includes(t), `HTML is missing: ${t}`);
    assert.ok(plain.includes(t), `Markdown is missing: ${t}`);
  }
  assert.doesNotMatch(md, HTML_TAG);
  assert.doesNotMatch(html + md, /\u2014|\p{Extended_Pictographic}|[A-Z]:[\\/](Workspace|Users)/u);
  assert.doesNotMatch(html, /\{\{\w+\}\}/);
  assert.equal((html.match(/<section id=/g) || []).length, 6);
  assert.equal((html.match(/data-cs-copy=/g) || []).length, 4);
  assert.equal((html.match(/<img /g) || []).length, 2);
  assert.match(html, /<link rel="alternate" type="text\/markdown" href="\/work\/merge-gates\.md"/);
  for (const src of ASSETS) { assert.ok(html.includes(`src="${src}"`)); assert.ok(md.includes(`](${src})`)); }
  // Same input, same bytes.
  assert.deepEqual(renderCaseStudy(spec(), OPTS), renderCaseStudy(spec(), OPTS));
});

test('inline runs never glue a word to an adjacent code, strong, em or link run', () => {
  // "runs" + `ui-gate@0.2.1 ...` once shipped as "runs`ui-gate" in the Markdown and "runsui-gate" in the HTML.
  const glued = [];
  const check = (rs, where) => rs.forEach((r, i) => {
    const next = rs[i + 1];
    if (next === undefined) return;
    if (typeof r === 'string' && typeof next !== 'string' && /[\p{L}\p{N}]$/u.test(r)) glued.push(`${where}: "${r.slice(-20)}" + ${JSON.stringify(next)}`);
    if (typeof r !== 'string' && typeof next === 'string' && /^[\p{L}\p{N}]/u.test(next)) glued.push(`${where}: ${JSON.stringify(r)} + "${next.slice(0, 20)}"`);
  });
  const s = spec();
  s.lead.forEach((p, i) => check(p, `lead[${i}]`));
  s.sections.forEach((sec) => sec.blocks.forEach((b, j) => {
    if (b.runs) check(b.runs, `${sec.id}[${j}]`);
    if (b.type === 'list') b.items.forEach((it, k) => check(it, `${sec.id}[${j}].items[${k}]`));
  }));
  assert.deepEqual(glued, []);
  const { md } = renderCaseStudy(s, OPTS);
  assert.match(md, /kellyseale\.com runs `ui-gate@0\.2\.1 --serve dist --config ui-gate\.json --fail-on-warn`/);
  assert.doesNotMatch(md, /[\p{L}\p{N}]`ui-gate/u);
});

test('Section 5 code blocks fit a 76-column box and use clean POSIX line continuations', () => {
  const blocks = spec().sections.find((x) => x.id === 'run-both').blocks.filter((b) => b.type === 'code');
  for (const b of blocks) {
    const lines = b.code.split('\n');
    lines.forEach((l, i) => {
      assert.ok(l.length <= 76, `${b.label} line ${i + 1} is ${l.length} chars: ${l}`);
      assert.doesNotMatch(l, /\s$/, `${b.label} line ${i + 1} has trailing whitespace (breaks a \\ continuation)`);
      if (b.lang === 'sh' && l.endsWith('\\')) assert.ok(i < lines.length - 1 && /^ {2}\S/.test(lines[i + 1]), `${b.label} line ${i + 1} continues onto an indented line`);
    });
  }
  const verify = blocks.find((b) => b.label.startsWith('pr-proof-gate'));
  assert.equal(verify.code.replace(/ \\\n\s+/g, ' '), 'npx --yes @jordnlvr/pr-proof-gate@0.1.1 verify --head HEAD --policy ./proof-policy.json --receipts ./receipts');
  const repro = blocks.find((b) => b.label.startsWith('Reproduce')).code;
  assert.match(repro, /--receipts receipts {2}# PASS, exit 0\n/);
  assert.match(repro, /--receipts receipts {2}# FAIL, exit 1: stale-sha$/);
  const sh = spawnSync('sh', ['-n'], { input: repro, encoding: 'utf8' });
  if (!sh.error) assert.equal(sh.status, 0, `sh -n rejects the reproduce snippet: ${sh.stderr}`);
});

test('template placeholders must all resolve and all be used', () => {
  assert.throws(() => renderHtml(validateSpec(tiny(), { validAssets: ASSETS }), { ...OPTS, template: TEMPLATE.replace('{{title}}', '{{nope}}') }), /placeholder \{\{nope\}\} has no value/);
  assert.throws(() => renderHtml(validateSpec(tiny(), { validAssets: ASSETS }), { ...OPTS, template: TEMPLATE.replace(/\{\{toc\}\}/g, '') }), /template never uses toc/);
});

// ---------- build integration (a disposable copy of the real site, as in CI) ----------
const root = mkdtempSync(path.join(tmpdir(), 'ks-case-'));
process.on('exit', () => rmSync(root, { recursive: true, force: true }));
function siteCopy(name) {
  const dir = path.join(root, name);
  for (const d of ['scripts', 'src', 'data']) cpSync(path.join(REPO, d), path.join(dir, d), { recursive: true });
  return dir;
}
const build = (dir) => spawnSync(process.execPath, [path.join(dir, 'scripts', 'build.mjs')], { cwd: dir, encoding: 'utf8', timeout: 120000 });
const patchSpec = (dir, fn) => { const p = path.join(dir, 'src', 'work', 'merge-gates.json'); const s = JSON.parse(readFileSync(p, 'utf8')); fn(s); writeFileSync(p, JSON.stringify(s, null, 2)); };

test('build ships the case study, its Markdown, work.css, the sitemap entry and the home-page links', () => {
  const dir = siteCopy('good');
  const r = build(dir);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const dist = (...p) => readFileSync(path.join(dir, 'dist', ...p), 'utf8');
  const profile = JSON.parse(readFileSync(path.join(dir, 'data', 'profile.public.json'), 'utf8'));
  const expected = renderCaseStudy(spec(), { ...OPTS, siteUrl: profile.site.url, author: profile.person.name });
  assert.equal(dist('work', 'merge-gates', 'index.html'), expected.html);
  assert.equal(dist('work', 'merge-gates.md'), expected.md);
  assert.equal(dist('work', 'work.css'), readFileSync(path.join(REPO, 'src', 'work', 'work.css'), 'utf8'));
  assert.equal(dist('app.js'), `${readFileSync(path.join(REPO, 'src', 'render.js'), 'utf8')}\n${readFileSync(path.join(REPO, 'src', 'app.js'), 'utf8')}`);
  assert.match(dist('sitemap.xml'), new RegExp(`<url><loc>${profile.site.url.replace(/\./g, '\\.')}work/merge-gates/</loc></url>`));
  const home = dist('index.html');
  assert.equal((home.match(/<a class="tlink" href="\/work\/merge-gates\/">Case study<\/a>/g) || []).length, 2, 'ui-gate and pr-proof-gate cards link to the case study');
  for (const img of ASSETS) assert.ok(existsSync(path.join(dir, 'dist', ...img.slice(1).split('/'))), `${img} ships in dist/`);
  assert.match(r.stdout, /case study PASS/);
});

test('build fails closed on an unsafe link, a non-proof image, or an unknown block, and leaves no dist/', () => {
  const cases = [
    ['js-link', (s) => { s.links[0].href = 'javascript:alert(1)'; }, /unsafe URL/],
    ['og-image', (s) => { s.sections[2].blocks[1].cards[0].imgSrc = '/assets/og-card.png'; }, /not a validated dist\/ asset/],
    ['raw-html', (s) => { s.sections[0].blocks.push({ type: 'html', html: '<b>x</b>' }); }, /unknown block type "html"/],
  ];
  for (const [name, fn, re] of cases) {
    const dir = siteCopy(name);
    patchSpec(dir, fn);
    const r = build(dir);
    assert.equal(r.status, 1, `${name} must fail`);
    assert.match(r.stderr, re, name);
    assert.equal(existsSync(path.join(dir, 'dist', 'index.html')), false, `${name} wrote dist/`);
  }
});

// A previous good dist/ stands in for the live artifact: a failed build must leave it byte-for-byte in place.
const plantDist = (dir) => { mkdirSync(path.join(dir, 'dist'), { recursive: true }); writeFileSync(path.join(dir, 'dist', 'index.html'), 'previous good build'); };
const distKept = (dir) => existsSync(path.join(dir, 'dist', 'index.html')) && readFileSync(path.join(dir, 'dist', 'index.html'), 'utf8') === 'previous good build';

test('build stops before touching dist/ when the spec slug does not match the merge-gates output paths', () => {
  const dir = siteCopy('other-slug');
  patchSpec(dir, (s) => { s.slug = 'other-study'; });
  plantDist(dir);
  const r = build(dir);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /case study slug must be "merge-gates"/);
  assert.match(r.stderr, /stopped before writing anything/);
  assert.ok(distKept(dir), 'the previous dist/ must survive a slug mismatch');
  assert.equal(existsSync(path.join(dir, 'dist', 'work')), false);
});

test('build stops before touching dist/ when work.css is missing or unreadable', () => {
  for (const [name, breakCss] of [
    ['css-missing', (p) => rmSync(p)],
    ['css-unreadable', (p) => { rmSync(p); mkdirSync(p); }], // a directory in its place: readFileSync throws EISDIR
  ]) {
    const dir = siteCopy(name);
    breakCss(path.join(dir, 'src', 'work', 'work.css'));
    plantDist(dir);
    const r = build(dir);
    assert.equal(r.status, 1, `${name} must fail: ${r.stdout}`);
    assert.match(r.stderr, /work[\\/]work\.css/, name);
    assert.match(r.stderr, /stopped before writing anything/, name);
    assert.ok(distKept(dir), `${name}: the previous dist/ must survive`);
  }
});

test('the Policy & Confidentiality Gate scans the shipped .md too', () => {
  const dir = siteCopy('md-policy');
  patchSpec(dir, (s) => { s.sections[5].blocks[1].runs.push(' Call 555-123-4567.'); });
  const r = build(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /policy hits in work\/merge-gates\.md/);
});

// ---------- Concord2 case study: click-to-play video block + build-time metric placeholder ----------
const C2_PATH = path.join(REPO, 'src', 'work', 'concord2.json');
const C2_METRIC = 'Mendix reported more than 6,500 Marketplace downloads as of December 2026.';
const C2_ASSETS = new Set([...ASSETS, '/assets/console-concord2-poster.jpg']);
const C2_MEDIA = new Set(['/assets/concord2-tour.mp4', '/assets/concord2-tour.vtt']);
const c2 = () => parseSpec(readFileSync(C2_PATH, 'utf8'), { concordMetric: C2_METRIC });
const VIDEO = { type: 'video', label: '2-minute walkthrough', caption: 'Cap', poster: '/assets/console-concord2-poster.jpg', posterW: 960, posterH: 540, posterAlt: 'Poster alt text', src: '/assets/concord2-tour.mp4', captions: '/assets/concord2-tour.vtt', seconds: 131 };

test('the shipped concord2 spec validates, covers problem to result in order, and fills the metric from the build fact', () => {
  const s = validateSpec(c2(), { validAssets: C2_ASSETS, validMedia: C2_MEDIA });
  assert.equal(s.slug, 'concord2');
  assert.equal(s.anchor, 'concord2');
  assert.deepEqual(s.sections.map((x) => x.id), ['problem', 'constraints-and-role', 'architecture', 'before-after', 'safety', 'failure-modes', 'result']);
  const types = s.sections.flatMap((x) => x.blocks.map((b) => b.type));
  for (const t of ['p', 'list', 'architecture', 'video', 'callout']) assert.ok(types.includes(t), `spec uses block type ${t}`);
  const all = textsOf(s).join('\n');
  assert.equal((all.match(/6,500/g) || []).length, 2, 'the metric sentence appears in the lead and the result only');
  assert.match(all, /Ricardo Perdigao/);
  assert.doesNotMatch(readFileSync(C2_PATH, 'utf8'), /6,500/, 'the figure is never typed into the spec');
});

test('parseSpec fills placeholders JSON-escaped, and an unknown or unused placeholder fails closed', () => {
  assert.equal(parseSpec('{"a":"x {{m}} y"}', { m: 'say "hi" \\ ok' }).a, 'x say "hi" \\ ok y');
  assert.throws(() => parseSpec('{"a":"{{nope}}"}', {}), /placeholder \{\{nope\}\} has no value/);
  assert.throws(() => parseSpec('{"a":"x"}', { m: 'unused' }), /never uses m/);
  assert.throws(() => parseSpec(readFileSync(C2_PATH, 'utf8'), {}), /concordMetric/);
});

test('video block fails closed: unknown keys, unsafe or unlisted poster, media outside the validated set, wrong extension, bad duration', () => {
  const v = (over) => validateSpec(withBlock({ ...VIDEO, ...over }), { validAssets: C2_ASSETS, validMedia: C2_MEDIA });
  assert.doesNotThrow(() => v({}));
  assert.throws(() => v({ autoplay: true }), /unknown key "autoplay"/);
  assert.throws(() => v({ poster: '/assets/proof-missing.jpg' }), /not a validated dist\/ asset/);
  assert.throws(() => v({ src: '/assets/other.mp4' }), /media "\/assets\/other\.mp4" is not a validated dist\/ asset/);
  assert.throws(() => v({ src: 'https://cdn.example.com/x.mp4' }), /must be a \/assets\/<file>\.mp4 path/);
  assert.throws(() => v({ src: '/assets/concord2-tour.vtt' }), /must be a \/assets\/<file>\.mp4 path/);
  assert.throws(() => v({ captions: '/assets/concord2-tour.mp4' }), /must be a \/assets\/<file>\.vtt path/);
  assert.throws(() => v({ seconds: 0 }), /seconds: must be a positive integer/);
  assert.throws(() => v({ label: '' }), /label: must be a non-empty string/);
  assert.throws(() => validateSpec(withBlock(VIDEO), { validAssets: C2_ASSETS }), /not a validated dist\/ asset/, 'no media set means no video');
});

test('video renders click-to-play: eager poster, MP4/VTT only as button data, Markdown gets poster + links, zero raw HTML', () => {
  const s = withBlock(VIDEO);
  const html = renderHtml(validateSpec(s, { validAssets: C2_ASSETS, validMedia: C2_MEDIA }), OPTS);
  assert.match(html, /<figure class="cs-demo" data-cs-demo aria-labelledby="one-1-cap"><div class="cs-demo-stage"><div class="cs-demo-frame"><img src="\/assets\/console-concord2-poster\.jpg" width="960" height="540" alt="Poster alt text" loading="eager" decoding="async"><\/div><button type="button" class="cs-demo-play" data-cs-play data-src="\/assets\/concord2-tour\.mp4" data-captions="\/assets\/concord2-tour\.vtt" data-label="2-minute walkthrough">/);
  assert.match(html, /<span class="sr-only">, 2 minutes 11 seconds, with audio and English captions<\/span>/);
  const body = html.replace(/<script>[\s\S]*?<\/script>/g, '');
  assert.doesNotMatch(body, /<(video|source|track|audio)\b/i, 'no media element before the click');
  assert.doesNotMatch(body, /\s(src|href|poster)="[^"]*\.(mp4|vtt)"/i, 'nothing fetchable points at the video before the click');
  const md = renderMarkdown(s, { siteUrl: 'https://kellyseale.com/' });
  assert.match(md, /!\[Poster alt text\]\(\/assets\/console-concord2-poster\.jpg\)\n\n\[Watch the 2-minute walkthrough \(2 minutes 11 seconds, MP4\)\]\(\/assets\/concord2-tour\.mp4\) · \[English captions \(WebVTT\)\]\(\/assets\/concord2-tour\.vtt\)\n\n\*Cap\*/);
  assert.doesNotMatch(md, HTML_TAG);
});

test('build writes /work/concord2/ and .md from the spec, both case studies in the sitemap, and the home Concord2 card links to it', () => {
  const dir = siteCopy('c2');
  const r = build(dir);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const dist = (...p) => readFileSync(path.join(dir, 'dist', ...p), 'utf8');
  const profile = JSON.parse(readFileSync(path.join(dir, 'data', 'profile.public.json'), 'utf8'));
  const expected = renderCaseStudy(parseSpec(readFileSync(C2_PATH, 'utf8'), { concordMetric: profile.employerProduct.metric }), { ...OPTS, validAssets: C2_ASSETS, validMedia: C2_MEDIA, siteUrl: profile.site.url, author: profile.person.name });
  assert.equal(dist('work', 'concord2', 'index.html'), expected.html);
  assert.equal(dist('work', 'concord2.md'), expected.md);
  for (const slug of ['merge-gates', 'concord2']) assert.match(dist('sitemap.xml'), new RegExp(`<url><loc>${profile.site.url.replace(/\./g, '\\.')}work/${slug}/</loc></url>`));
  assert.equal((dist('index.html').match(/<a class="btn-line" href="\/work\/concord2\/">Case study<\/a>/g) || []).length, 1);
  assert.match(r.stdout, /case study PASS · \/work\/concord2\//);
});

test('parseSpec rejects malformed placeholders instead of shipping them literally', () => {
  for (const raw of ['{"a":"{{concord-metric}}"}', '{"a":"{{ m }}"}', '{"a":"{{m}"}', '{"a":"{{ m }"}', '{"a":"{{m }"}', '{"a":"{{ concordMetric }"}', '{"a":"{{m}} and {{bad-name}}"}'])
    assert.throws(() => parseSpec(raw, { m: 'v' }), /malformed placeholder/, raw);
  assert.throws(() => parseSpec('{"a":"x"}', { 'bad-name': 'v' }), /must be a word/);
  assert.equal(parseSpec('{"a":"if: ${{ !cancelled() }} {{m}}"}', { m: 'v' }).a, 'if: ${{ !cancelled() }} v', 'non-placeholder brace text is content');
});

test('build stops before touching dist/ when the Concord2 case study would exceed its figure cap', () => {
  const dir = siteCopy('c2-cap');
  const p = path.join(dir, 'src', 'work', 'concord2.json');
  const s = JSON.parse(readFileSync(p, 'utf8'));
  s.sections.find((x) => x.id === 'result').blocks.push({ type: 'p', runs: ['Again: {{concordMetric}}'] });
  writeFileSync(p, JSON.stringify(s, null, 2));
  plantDist(dir);
  const r = build(dir);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /appears 3 times in work\/concord2\/index\.html; allowed 1 to 2/);
  assert.match(r.stderr, /stopped before writing anything/);
  assert.ok(distKept(dir), 'the previous dist/ must survive an over-cap case study');
});

// ---------- LeagueManage case study: commercial tour as a click-to-play block, home spotlight link ----------
const LM_PATH = path.join(REPO, 'src', 'work', 'leaguemanage.json');
const LM_PROFILE = JSON.parse(readFileSync(path.join(REPO, 'data', 'profile.public.json'), 'utf8'));
const LM_PRODUCT = LM_PROFILE.commercial.find((c) => c.id === 'league-manage');
const LM_ASSETS = new Set([`/${LM_PRODUCT.proof.src}`]);
const LM_MEDIA = new Set([`/${LM_PRODUCT.video.src}`, `/${LM_PRODUCT.video.captions}`]);
const LM_OPTS = { ...OPTS, validAssets: LM_ASSETS, validMedia: LM_MEDIA };
const lm = () => parseSpec(readFileSync(LM_PATH, 'utf8'), {});
// Every run boundary where a word would touch a code, strong, em or link run with no space between them.
function gluedRuns(s) {
  const glued = [];
  const check = (rs, where) => rs.forEach((r, i) => {
    const next = rs[i + 1];
    if (next === undefined) return;
    if (typeof r === 'string' && typeof next !== 'string' && /[\p{L}\p{N}]$/u.test(r)) glued.push(`${where}: "${r.slice(-20)}" + ${JSON.stringify(next)}`);
    if (typeof r !== 'string' && typeof next === 'string' && /^[\p{L}\p{N}]/u.test(next)) glued.push(`${where}: ${JSON.stringify(r)} + "${next.slice(0, 20)}"`);
  });
  s.lead.forEach((p, i) => check(p, `lead[${i}]`));
  s.sections.forEach((sec) => sec.blocks.forEach((b, j) => {
    if (b.runs) check(b.runs, `${sec.id}[${j}]`);
    if (b.type === 'list') b.items.forEach((it, k) => check(it, `${sec.id}[${j}].items[${k}]`));
  }));
  return glued;
}

test('the shipped leaguemanage spec validates, covers its seven sections in order, and uses the validated tour media', () => {
  const s = validateSpec(lm(), { validAssets: LM_ASSETS, validMedia: LM_MEDIA });
  assert.equal(s.slug, 'leaguemanage');
  assert.equal(s.anchor, LM_PRODUCT.id, 'the case study returns to the home #league-manage spotlight');
  assert.deepEqual(s.sections.map((x) => x.id), ['problem', 'constraints', 'architecture', 'paper-to-published', 'offline-reconciliation', 'caught-failure', 'result']);
  const types = s.sections.flatMap((x) => x.blocks.map((b) => b.type));
  for (const t of ['p', 'list', 'architecture', 'video', 'callout']) assert.ok(types.includes(t), `spec uses block type ${t}`);
  const videos = s.sections.flatMap((x) => x.blocks.filter((b) => b.type === 'video'));
  assert.equal(videos.length, 1);
  const [v] = videos;
  // Poster, size, media and duration all come from the already-validated profile entry, not from new copy.
  assert.deepEqual([v.poster, v.posterW, v.posterH, v.src, v.captions, v.seconds],
    [`/${LM_PRODUCT.proof.src}`, LM_PRODUCT.proof.width, LM_PRODUCT.proof.height, `/${LM_PRODUCT.video.src}`, `/${LM_PRODUCT.video.captions}`, LM_PRODUCT.video.seconds]);
  assert.equal(v.label, `${LM_PRODUCT.video.seconds}-second product tour`);
  assert.match(v.posterAlt, /fictional demo players/);
  assert.match(v.caption, /[Ff]ictional demo/);
  assert.deepEqual(s.links.map((l) => l.href), [LM_PRODUCT.clubHub.url, LM_PRODUCT.link.url]);
  assert.equal(s.sections.find((x) => x.id === 'architecture').blocks.filter((b) => b.type === 'architecture').length, 1);
  assert.ok(s.sections.find((x) => x.id === 'result').blocks.some((b) => b.type === 'list' && b.items.some((it) => it.some((r) => r.link?.href === '/work/leaguemanage.md'))), 'result links its own Markdown view');
});

test('leaguemanage: zero glued inline runs', () => {
  assert.deepEqual(gluedRuns(lm()), []);
  assert.deepEqual(gluedRuns(c2()), [], 'concord2 holds the same rule');
});

// Public clean-copy hygiene, shared between the real output scan and the negative-sample test.
const LM_HYGIENE = [
  ['em dash', /\u2014/],
  ['email address', /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i],
  ['Windows drive path', /\b[A-Z]:[\\/](?!\/)/i],
  ['user home path', /(?:^|[^A-Za-z])(?:Users|home)[\\/]\w/],
  ['internal codename', /\b(OneSource|MarketHub|MoneyManager|LifeManager|EvoBrain)\b/i],
  ['banned venue term', /\bPratt\b/i],
];

test('leaguemanage renders HTML and Markdown with full content parity and clean copy', () => {
  const s = lm();
  const { html, md } = renderCaseStudy(s, LM_OPTS);
  const page = decode(html), plain = unMd(md);
  for (const t of textsOf(s)) {
    assert.ok(page.includes(t), `HTML is missing: ${t}`);
    assert.ok(plain.includes(t), `Markdown is missing: ${t}`);
  }
  assert.doesNotMatch(md, HTML_TAG);
  assert.doesNotMatch(html + md, /\p{Extended_Pictographic}/u);
  for (const [where, text] of [['spec', readFileSync(LM_PATH, 'utf8')], ['html', html], ['md', md]]) {
    for (const [what, re] of LM_HYGIENE) assert.doesNotMatch(text, re, `${what} in leaguemanage ${where}`);
  }
  assert.doesNotMatch(html, /\{\{\w+\}\}/);
  assert.equal((html.match(/<section id=/g) || []).length, 7);
  assert.equal((html.match(/<img /g) || []).length, 1);
  assert.equal((html.match(/<button [^>]*data-cs-play/g) || []).length, 1, 'one Play button');
  assert.match(html, /<link rel="alternate" type="text\/markdown" href="\/work\/leaguemanage\.md"/);
  assert.ok(html.includes(`<img src="/${LM_PRODUCT.proof.src}" width="${LM_PRODUCT.proof.width}" height="${LM_PRODUCT.proof.height}"`));
  const body = html.replace(/<script>[\s\S]*?<\/script>/g, '');
  assert.doesNotMatch(body, /<(video|source|track|audio)\b/i, 'no media element before the click');
  assert.doesNotMatch(body, /\s(src|href|poster)="[^"]*\.(mp4|vtt)"/i, 'nothing fetchable points at the tour before the click');
  assert.ok(md.includes(`](/${LM_PRODUCT.video.src}) · [English captions (WebVTT)](/${LM_PRODUCT.video.captions})`));
  assert.deepEqual(renderCaseStudy(lm(), LM_OPTS), renderCaseStudy(lm(), LM_OPTS));
});

test('leaguemanage hygiene patterns catch each banned form', () => {
  const samples = ['a \u2014 b', 'mail me at x.y@example.org', 'C:\\Workspace\\x', 'c:/repo', 'see /Users/kel', 'Users\\kel', 'the OneSource app', 'evobrain notes', 'the Pratt courts'];
  for (const s of samples) assert.ok(LM_HYGIENE.some(([, re]) => re.test(s)), `no hygiene pattern catches: ${s}`);
  assert.ok(!LM_HYGIENE.some(([, re]) => re.test('https://league-manage-production.up.railway.app/guide')), 'a URL is not a drive path');
});

test('only the LeagueManage poster letterboxes; every other case-study poster keeps object-fit: cover', () => {
  const css = readFileSync(path.join(REPO, 'src', 'work', 'work.css'), 'utf8');
  assert.match(css, /\.cs-demo-frame img, \.cs-demo-frame video \{[^}]*object-fit: cover;/);
  assert.match(css, /\.cs-demo-frame img\[src\*="proof-leaguemanage"\] \{ object-fit: contain; background: #0E0E0D; \}/);
  assert.ok(LM_PRODUCT.proof.src.includes('proof-leaguemanage'), 'the selector matches the shipped poster path');
  assert.doesNotMatch(css, /\.cs-demo-frame img \{[^}]*contain/, 'no unscoped contain rule on every poster');
});

test('leaguemanage validation fails closed when the tour MP4 or captions are not in the validated media set', () => {
  const mp4 = `/${LM_PRODUCT.video.src}`, vtt = `/${LM_PRODUCT.video.captions}`;
  assert.throws(() => validateSpec(lm(), { validAssets: LM_ASSETS, validMedia: new Set([vtt]) }), new RegExp(`media "${mp4.replace(/[.]/g, '\\.')}" is not a validated dist/ asset`));
  assert.throws(() => validateSpec(lm(), { validAssets: LM_ASSETS, validMedia: new Set([mp4]) }), /leaguemanage-tour\.vtt" is not a validated dist\/ asset/);
  assert.throws(() => validateSpec(lm(), { validAssets: new Set(), validMedia: LM_MEDIA }), /proof-leaguemanage\.jpg" is not a validated dist\/ asset/);
});

test('build writes /work/leaguemanage/ and .md from the spec, a sitemap entry, and the home spotlight links to it first', () => {
  const dir = siteCopy('lm');
  const r = build(dir);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const dist = (...p) => readFileSync(path.join(dir, 'dist', ...p), 'utf8');
  const profile = JSON.parse(readFileSync(path.join(dir, 'data', 'profile.public.json'), 'utf8'));
  const expected = renderCaseStudy(lm(), { ...LM_OPTS, siteUrl: profile.site.url, author: profile.person.name });
  assert.equal(dist('work', 'leaguemanage', 'index.html'), expected.html);
  assert.equal(dist('work', 'leaguemanage.md'), expected.md);
  for (const slug of ['merge-gates', 'concord2', 'leaguemanage']) assert.match(dist('sitemap.xml'), new RegExp(`<url><loc>${profile.site.url.replace(/\./g, '\\.')}work/${slug}/</loc></url>`));
  const home = dist('index.html');
  const card = /<article class="card lm" id="league-manage">[\s\S]*?<\/article>/.exec(home)?.[0] || '';
  assert.match(card, /<span class="lm-links"><a class="btn-line" href="\/work\/leaguemanage\/">Case study<\/a><a class="btn-line" href="https:\/\/league-manage-production\.up\.railway\.app\/"/, 'Case study leads the action row');
  assert.equal((home.match(/href="\/work\/leaguemanage\/"/g) || []).length, 1);
  for (const m of [LM_PRODUCT.video.src, LM_PRODUCT.video.captions, LM_PRODUCT.proof.src]) assert.ok(existsSync(path.join(dir, 'dist', ...m.split('/'))), `${m} ships in dist/`);
  assert.match(r.stdout, /case study PASS · \/work\/leaguemanage\//);
});

test('build stops before touching dist/ when the LeagueManage tour is not in the case-study media set', () => {
  // The pre-B2 build only listed the Concord2 tour as case-study media; restoring that line must fail closed, not ship a dead player.
  const dir = siteCopy('lm-media');
  const p = path.join(dir, 'scripts', 'build.mjs');
  const src = readFileSync(p, 'utf8');
  const narrowed = src.replace(/^const caseMedia = .*$/m, 'const caseMedia = new Set(ep.video ? [`/${ep.video.src}`, `/${ep.video.captions}`] : []);');
  assert.notEqual(narrowed, src, 'the caseMedia line was found and narrowed');
  writeFileSync(p, narrowed);
  plantDist(dir);
  const r = build(dir);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /media "\/assets\/leaguemanage-tour\.mp4" is not a validated dist\/ asset/);
  assert.match(r.stderr, /stopped before writing anything/);
  assert.ok(distKept(dir), 'the previous dist/ must survive');
});

// ---------- B4-notes: bars block, /notes/ base, and the two field notes ----------
const bars = (rows, over = {}) => withBlock({ type: 'bars', caption: 'Share done', rows, ...over });
const row = (value, label = 'L') => ({ label, value, detail: 'n of m' });

test('bars block validates percentages fail-closed and renders the same value in HTML and Markdown', () => {
  assert.doesNotThrow(() => validateSpec(bars([row(87), row(24.5)]), { validAssets: ASSETS }));
  for (const v of [-0.1, 100.1, 12.34, NaN, Infinity, '50', null]) bad(bars([row(v), row(1)]), /value: must be a percentage from 0 to 100 with at most one decimal/);
  bad(bars([row(1)]), /rows: needs at least 2 items/);
  bad(bars([{ label: 'L', value: 1 }, row(2)]), /missing "detail"/);
  bad(bars([{ ...row(1), extra: 1 }, row(2)]), /unknown key "extra"/);
  bad(bars([row(1), row(2)], { caption: '' }), /caption: must be a non-empty string/);
  const s = bars([row(87, 'Under 5 <min>'), row(4.2, 'Long')]);
  const html = renderHtml(s, OPTS), md = renderMarkdown(s, OPTS);
  assert.match(html, /<span class="cs-bar-v">87\.0%<\/span><span class="cs-bar-track" aria-hidden="true"><span class="cs-bar-fill" style="width:87%"><\/span>/);
  assert.match(html, /Under 5 &lt;min&gt;/);
  assert.match(md, /^- \*\*Under 5 \\<min\\>\*\*: 87\.0% \(n of m\)$/m);
  assert.match(md, /^- \*\*Long\*\*: 4\.2% \(n of m\)$/m);
  assert.deepEqual(textsOf(s).filter((t) => /%$/.test(t)), [pctText(87), pctText(4.2)]);
});

test('base option: /notes/ paths for page, Markdown and JSON-LD; unknown bases throw', () => {
  const s = tiny({ slug: 'n1', anchor: 'lab' });
  const out = renderCaseStudy(s, { ...OPTS, base: 'notes' });
  assert.equal(out.url, 'https://kellyseale.com/notes/n1/');
  assert.equal(out.mdHref, '/notes/n1.md');
  assert.match(out.html, /<link rel="alternate" type="text\/markdown" href="\/notes\/n1\.md"/);
  assert.match(out.html, /"url":"https:\/\/kellyseale\.com\/notes\/n1\/"/);
  assert.match(out.md, /· https:\/\/kellyseale\.com\/notes\/n1\/\n/);
  assert.equal(renderCaseStudy(s, OPTS).mdHref, '/work/n1.md', 'default base stays /work/');
  for (const b of ['lab', '', '../work', 'Notes']) assert.throws(() => renderCaseStudy(s, { ...OPTS, base: b }), /base must be one of work, notes/);
});

const NOTE_SLUGS = ['crew-run-length', 'cross-provider-review'];
const note = (slug) => JSON.parse(readFileSync(path.join(REPO, 'src', 'notes', `${slug}.json`), 'utf8'));

test('both field-note specs validate, use bars, link each other and their own Markdown, and every bar label matches its counts', () => {
  for (const slug of NOTE_SLUGS) {
    const s = validateSpec(note(slug), { validAssets: ASSETS });
    assert.equal(s.slug, slug);
    assert.equal(s.anchor, 'notes');
    const links = JSON.stringify(s);
    assert.ok(links.includes(`"/notes/${slug}.md"`), `${slug} links its own Markdown view`);
    for (const other of NOTE_SLUGS.filter((x) => x !== slug)) assert.ok(links.includes(`"/notes/${other}/"`), `${slug} links ${other}`);
    const barBlocks = s.sections.flatMap((x) => x.blocks).filter((b) => b.type === 'bars');
    assert.ok(barBlocks.length >= 1);
    // Every bar's "a of b runs|reviews" detail must round to its value (one decimal), so the bar cannot drift from the count.
    for (const r of barBlocks.flatMap((b) => b.rows)) {
      const m = /^([\d,]+) of ([\d,]+) (runs|reviews)$/.exec(r.detail);
      assert.ok(m, `${slug}: ${r.label} detail is "a of b runs|reviews"`);
      assert.equal(Math.round((1000 * +m[1].replace(/,/g, '')) / +m[2].replace(/,/g, '')) / 10, r.value, `${slug}: ${r.label}`);
    }
  }
  // The review cohorts add up to the cross-provider total the note quotes.
  const rev = note('cross-provider-review').sections.flatMap((x) => x.blocks).find((b) => b.type === 'bars').rows;
  assert.equal(rev.reduce((a, r) => a + +/ of ([\d,]+) /.exec(r.detail)[1].replace(/,/g, ''), 0), 1263);
});

test('build writes /notes/<slug>/ and .md, lists them in llms.txt, mcp.json, the Ctrl K commands and the sitemap', () => {
  const dir = siteCopy('notes');
  const r = build(dir);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const dist = (...p) => readFileSync(path.join(dir, 'dist', ...p), 'utf8');
  const profile = JSON.parse(readFileSync(path.join(dir, 'data', 'profile.public.json'), 'utf8'));
  assert.ok(dist('index.html').includes('<p class="byline"><b>Kelly Seale</b> · AI Systems Architect &amp; Software Engineer at Mendix (Siemens) · Agent Harnesses, Multi-Model Systems &amp; Enterprise AI · Former Field CTO</p>'));
  const site = profile.site.url;
  const mcp = JSON.parse(dist('mcp.json'));
  const cmds = dist('cmdk.js');
  for (const slug of NOTE_SLUGS) {
    const expected = renderCaseStudy(note(slug), { ...OPTS, siteUrl: site, author: profile.person.name, base: 'notes' });
    assert.equal(dist('notes', slug, 'index.html'), expected.html);
    assert.equal(dist('notes', `${slug}.md`), expected.md);
    assert.ok(dist('sitemap.xml').includes(`<url><loc>${site}notes/${slug}/</loc></url>`), `${slug} in sitemap`);
    assert.ok(dist('llms.txt').includes(`(${site}notes/${slug}.md)`), `${slug} in llms.txt`);
    assert.ok(mcp.resources.some((x) => x.uri === `${site}notes/${slug}.md` && x.mimeType === 'text/markdown'), `${slug} in mcp.json`);
    assert.ok(cmds.includes(`"href":"/notes/${slug}/"`) && cmds.includes(`"href":"/notes/${slug}.md"`), `${slug} in Ctrl K`);
    assert.match(r.stdout, new RegExp(`field note PASS · /notes/${slug}/`));
  }
  assert.match(dist('llms.txt'), /\n## Field notes\n\n- \[/);
});

// ---------- C1: /work/lathe/ case study + the hosted Lathe kit showcase (/kits/lathe/) ----------
const LATHE_ASSETS = new Set(['/assets/proof-lathe-console.jpg', '/assets/proof-lathe-worlds.jpg']);
const lathe = () => JSON.parse(readFileSync(path.join(REPO, 'src', 'work', 'lathe.json'), 'utf8'));

test('the shipped lathe spec validates, covers problem, architecture, real catches, agent rules and a runnable start, and links the hosted kit', () => {
  const s = validateSpec(lathe(), { validAssets: LATHE_ASSETS });
  assert.equal(s.slug, 'lathe');
  assert.deepEqual(s.sections.map((x) => x.id), ['why-agents-drift', 'architecture', 'caught-failures', 'agent-pack', 'try-it']);
  assert.deepEqual(s.links.map((l) => l.href), ['/kits/lathe/', '/kits/lathe/app.html', '/kits/lathe/agents/AGENTS.md']);
  const blocks = s.sections.flatMap((x) => x.blocks);
  assert.equal(blocks.filter((b) => b.type === 'evidence').length, 2);
  assert.ok(blocks.some((b) => b.type === 'architecture'));
  assert.ok(blocks.some((b) => b.type === 'callout'), 'says what the tests do not prove');
  assert.throws(() => validateSpec(lathe(), { validAssets: new Set() }), /proof-lathe-.*\.jpg" is not a validated dist\/ asset/);
});

test('lathe: copy hygiene and zero glued inline runs', () => {
  const html = renderCaseStudy(lathe(), { ...OPTS, validAssets: LATHE_ASSETS }).md;
  assert.doesNotMatch(html, /\u2014/, 'no em dash');
  assert.doesNotMatch(html, /\b(revolutionary|game-changing|cutting-edge|seamless)\b/i);
  for (const sec of lathe().sections) for (const b of sec.blocks) {
    const rows = b.type === 'p' ? [b.runs] : b.type === 'list' ? b.items : [];
    for (const runs of rows) runs.forEach((r, i) => {
      if (i === 0 || typeof r !== 'object' || typeof runs[i - 1] !== 'string') return;
      assert.match(runs[i - 1], /[\s(\-"/]$/, `glued run before ${JSON.stringify(r)}`);
    });
  }
});

test('build hosts the Lathe kit under /kits/lathe/ byte-for-byte, ships the case study and its proofs, and lists it everywhere', () => {
  const dir = siteCopy('lathe');
  const r = build(dir);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const dist = (...p) => readFileSync(path.join(dir, 'dist', ...p), 'utf8');
  const profile = JSON.parse(readFileSync(path.join(dir, 'data', 'profile.public.json'), 'utf8'));
  const site = profile.site.url;
  const expected = renderCaseStudy(lathe(), { ...OPTS, validAssets: LATHE_ASSETS, siteUrl: site, author: profile.person.name });
  assert.equal(dist('work', 'lathe', 'index.html'), expected.html);
  assert.equal(dist('work', 'lathe.md'), expected.md);
  for (const f of ['index.html', 'app.html', 'dist/lathe.css', 'dist/lathe.js', 'agents/AGENTS.md', 'agents/contract.json', 'fonts/Geist-Variable.woff2']) {
    assert.ok(readFileSync(path.join(dir, 'dist', 'kits', 'lathe', ...f.split('/'))).equals(readFileSync(path.join(REPO, 'src', 'kits', 'lathe', ...f.split('/')))), `kits/lathe/${f} ships unmodified`);
  }
  for (const p of LATHE_ASSETS) assert.ok(existsSync(path.join(dir, 'dist', ...p.slice(1).split('/'))), `${p} ships`);
  assert.ok(dist('sitemap.xml').includes(`<url><loc>${site}work/lathe/</loc></url>`));
  assert.ok(dist('llms.txt').includes(`(${site}work/lathe.md)`));
  assert.ok(JSON.parse(dist('mcp.json')).resources.some((x) => x.uri === `${site}work/lathe.md`));
  assert.ok(dist('cmdk.js').includes('"href":"/work/lathe/"'));
  assert.match(r.stdout, /case study PASS · \/work\/lathe\//);
});

test('build refuses a kit file with an extension outside the kit allowlist, or an oversized kit font, before dist/ is touched', () => {
  for (const [name, bytes, re] of [['kits/lathe/evil.exe', Buffer.from('MZ'), /extension not allowed/], ['kits/lathe/fonts/Geist-Variable.woff2', Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(100 * 1024)]), /over the 98304-byte cap/]]) {
    const dir = siteCopy(`lathe-bad-${path.extname(name).slice(1)}`);
    writeFileSync(path.join(dir, 'src', ...name.split('/')), bytes);
    const r = build(dir);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr + r.stdout, re);
    assert.equal(existsSync(path.join(dir, 'dist')), false);
  }
});

// ---------- C2: /work/lintel/ case study (silent 60 fps demo video, native proof images) ----------
const LINTEL_ASSETS = new Set(['/assets/proof-lintel-native.jpg', '/assets/proof-lintel-states.jpg', '/assets/proof-lintel-poster.jpg']);
const LINTEL_MEDIA = new Set(['/assets/lintel-demo.mp4', '/assets/lintel-demo.vtt']);
const lintel = () => JSON.parse(readFileSync(path.join(REPO, 'src', 'work', 'lintel.json'), 'utf8'));

test('the shipped lintel spec validates, covers constraints, architecture, real catches, a limits callout and a silent demo video', () => {
  const s = validateSpec(lintel(), { validAssets: LINTEL_ASSETS, validMedia: LINTEL_MEDIA });
  assert.equal(s.slug, 'lintel');
  const types = s.sections.flatMap((x) => x.blocks.map((b) => b.type));
  for (const t of ['p', 'list', 'architecture', 'evidence', 'callout', 'video', 'code']) assert.ok(types.includes(t), `spec uses block type ${t}`);
  const video = s.sections.flatMap((x) => x.blocks).find((b) => b.type === 'video');
  assert.equal(video.silent, true, 'the demo has no audio track, so the spec says so');
  assert.ok(s.links.every((l) => l.href.startsWith('/work/lintel/#')), 'links point at sections of this page');
  assert.throws(() => validateSpec(lintel(), { validAssets: LINTEL_ASSETS, validMedia: new Set() }), /lintel-demo\.mp4/);
});

test('a silent video never promises audio; a voiced one still does; silent must be literally true', () => {
  const OPTS_L = { ...OPTS, validAssets: LINTEL_ASSETS, validMedia: LINTEL_MEDIA };
  const html = renderCaseStudy(lintel(), OPTS_L).html;
  assert.match(html, /data-silent>/);
  assert.match(html, /<span class="sr-only">, 19 seconds, no audio, with English captions<\/span>/);
  assert.doesNotMatch(html, /class="sr-only">[^<]*with audio/, "the silent player never says it has audio");
  const voiced = lintel();
  delete voiced.sections.find((x) => x.id === 'see-it').blocks.find((b) => b.type === 'video').silent;
  assert.match(renderCaseStudy(voiced, OPTS_L).html, /with audio and English captions/);
  const bad = lintel();
  bad.sections.find((x) => x.id === 'see-it').blocks.find((b) => b.type === 'video').silent = 'yes';
  assert.throws(() => validateSpec(bad, { validAssets: LINTEL_ASSETS, validMedia: LINTEL_MEDIA }), /silent: must be true when present/);
});

test('lintel: copy hygiene and zero glued inline runs', () => {
  const md = renderCaseStudy(lintel(), { ...OPTS, validAssets: LINTEL_ASSETS, validMedia: LINTEL_MEDIA }).md;
  assert.doesNotMatch(md, /\u2014|\r/);
  for (const sec of lintel().sections) for (const b of sec.blocks) {
    const lists = b.type === 'p' ? [b.runs] : b.type === 'list' ? b.items : [];
    for (const runs of lists) runs.forEach((r, i) => {
      if (i === 0 || typeof r !== 'object' || typeof runs[i - 1] !== 'string') return;
      assert.match(runs[i - 1], /[\s(\-"/]$/, `glued run before ${JSON.stringify(r)}`);
    });
  }
});

test('build ships /work/lintel/ with its proofs and click-to-play media, and lists it everywhere', () => {
  const dir = siteCopy('lintel');
  const r = build(dir);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const dist = (...p) => readFileSync(path.join(dir, 'dist', ...p), 'utf8');
  const profile = JSON.parse(readFileSync(path.join(dir, 'data', 'profile.public.json'), 'utf8'));
  const site = profile.site.url;
  const expected = renderCaseStudy(lintel(), { ...OPTS, validAssets: LINTEL_ASSETS, validMedia: LINTEL_MEDIA, siteUrl: site, author: profile.person.name });
  assert.equal(dist('work', 'lintel', 'index.html'), expected.html);
  assert.equal(dist('work', 'lintel.md'), expected.md);
  for (const p of [...LINTEL_ASSETS, ...LINTEL_MEDIA]) assert.ok(readFileSync(path.join(dir, 'dist', ...p.slice(1).split('/'))).equals(readFileSync(path.join(REPO, 'src', ...p.slice(1).split('/')))), `${p} ships unmodified`);
  assert.ok(dist('sitemap.xml').includes(`<url><loc>${site}work/lintel/</loc></url>`));
  assert.ok(dist('llms.txt').includes(`(${site}work/lintel.md)`));
  assert.ok(JSON.parse(dist('mcp.json')).resources.some((x) => x.uri === `${site}work/lintel.md`));
  assert.ok(dist('cmdk.js').includes('"href":"/work/lintel/"'));
  assert.match(r.stdout, /case study PASS · \/work\/lintel\//);
});

test('Tab Gate publishes the reviewed browser proof and the same article in HTML and Markdown', () => {
  const proof = 'assets/proof-tab-gate-panel.jpg';
  const spec = JSON.parse(readFileSync(path.join(REPO, 'src', 'work', 'tab-gate.json'), 'utf8'));
  const validAssets = new Set(['/' + proof]);
  validateSpec(spec, { validAssets });
  assert.equal(spec.slug, 'tab-gate');
  assert.ok(spec.badges.includes('Lab'));
  const blocks = spec.sections.flatMap(({ blocks }) => blocks);
  assert.ok(blocks.some(({ type }) => type === 'architecture'));
  assert.ok(blocks.some((block) => block.type === 'evidence' && /fixture/i.test(block.caption)));
  assert.ok(blocks.some((block) => block.type === 'code' && block.code.includes('ui-gate@0.2.1')));
  assert.ok(spec.sections.find(({ id }) => id === 'caught')?.blocks.length);
  assert.throws(() => validateSpec(spec, { validAssets: new Set() }), /validated dist\/ asset/);

  const dir = siteCopy('tab-gate');
  const r = build(dir);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const dist = (...p) => readFileSync(path.join(dir, 'dist', ...p), 'utf8');
  const profile = JSON.parse(readFileSync(path.join(dir, 'data', 'profile.public.json'), 'utf8'));
  const site = profile.site.url;
  const expected = renderCaseStudy(spec, { ...OPTS, validAssets, siteUrl: site, author: profile.person.name });
  assert.equal(dist('work', 'tab-gate', 'index.html'), expected.html);
  assert.equal(dist('work', 'tab-gate.md'), expected.md);
  assert.deepEqual(readFileSync(path.join(dir, 'dist', proof)), readFileSync(path.join(REPO, 'src', proof)));
  assert.ok(dist('sitemap.xml').includes(`<loc>${site}work/tab-gate/</loc>`));
  assert.ok(dist('llms.txt').includes(`(${site}work/tab-gate.md)`));
  assert.ok(JSON.parse(dist('mcp.json')).resources.some((resource) => resource.uri === `${site}work/tab-gate.md`));
  assert.ok(dist('cmdk.js').includes('"href":"/work/tab-gate/"'));
});
