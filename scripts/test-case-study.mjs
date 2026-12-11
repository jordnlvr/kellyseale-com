#!/usr/bin/env node
// Case-study renderer tests: strict spec validation, URL/image safety, HTML and JSON-LD escaping, Markdown output
// (fences, inline code, zero raw HTML), HTML/Markdown content parity, and build integration in a disposable site copy.
//
//   node --test scripts/test-case-study.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertSafeImage, assertSafeUrl, esc, mdCode, renderCaseStudy, renderHtml, renderMarkdown, textsOf, validateSpec,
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
  assert.equal((html.match(/<\/script>/g) || []).length, 3, 'only the template\'s own three script tags close');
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

test('the Policy & Confidentiality Gate scans the shipped .md too', () => {
  const dir = siteCopy('md-policy');
  patchSpec(dir, (s) => { s.sections[5].blocks[1].runs.push(' Call 555-123-4567.'); });
  const r = build(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /policy hits in work\/merge-gates\.md/);
});
