import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { formatHits, scanText, unlistedPdfFiles } from './policy.mjs';
import { verifyApprovedPdf } from './sync-facts.mjs';
import { CONTENT_RULES, MEDIA_ALLOWLIST, MEDIA_CAPS, resolveAsset, resolveApprovedPdf, resolveMedia } from './lib/asset-paths.mjs';
import { buildReceipt, verifyReceipt } from './lib/prepublish-receipt.mjs';
import { concordAdoption, concordFigure, countFigure, figureProblems } from './lib/metric.mjs';
import { validatePortfolioManifest } from './lib/portfolio-manifest.mjs';
import { deriveClaims, fillClaims, fillSiteClaims } from './lib/claims.mjs';
import { projectHeroCopy } from './lib/site-copy.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const root = mkdtempSync(path.join(tmpdir(), 'ks-policy-'));
const allowedPath = '/assets/resume/brief.pdf';
const approvedLink = 'https://kellyseale.com/';
const allowedPdfPaths = [allowedPath];
const signature = 'Approved sample brief';

function makePdf({ lines = [signature], link, title, action, tagged, attr = '<< /O /List /ListNumbering /Disc >>', catalogExtra = '' } = {}) {
  const literal = (s) => s.replace(/[()\\]/g, '\\$&');
  const content = 'BT /F1 12 Tf 48 740 Td ' + lines.map((line) => '(' + literal(line) + ') Tj').join(' 0 -16 Td ') + ' ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R' + (tagged ? ' /MarkInfo << /Marked true >> /StructTreeRoot << /Type /StructTreeRoot /K << /Type /StructElem /S /L /A ' + attr + ' >> >>' : '') + catalogExtra + ' >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R' +
      (link || action ? ' /Annots [6 0 R]' : '') + ' >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  if (link || action) objects.push('<< /Type /Annot /Subtype /Link /Rect [48 730 72 750] /Border [0 0 0] /A ' + (action || '<< /S /URI /URI (' + literal(link) + ') >>') + ' >>');
  if (title) objects.push('<< /Title (' + literal(title) + ') >>');
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((obj, i) => {
    const offset = pdf.length;
    pdf += (i + 1) + ' 0 obj\n' + obj + '\nendobj\n';
    return offset;
  });
  const xref = pdf.length;
  pdf += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
  for (const offset of offsets) pdf += String(offset).padStart(10, '0') + ' 00000 n \n';
  pdf += 'trailer\n<< /Root 1 0 R /Size ' + (objects.length + 1) + (title ? ' /Info ' + objects.length + ' 0 R' : '') + ' >>\nstartxref\n' + xref + '\n%%EOF\n';
  return Buffer.from(pdf, 'ascii');
}

function fixture(name, data) {
  const file = path.join(root, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
  return file;
}

function approve(bytes) {
  return {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    maxBytes: 16384,
    pages: 1,
    pageAnchors: [[signature]],
    allowedLinks: [approvedLink],
  };
}

test('exact same-origin PDF paths are opt-in', () => {
  assert.ok(scanText(allowedPath).length);
  for (const value of [allowedPath, allowedPath.slice(1), 'https://kellyseale.com' + allowedPath]) {
    assert.deepEqual(scanText('<a href="' + value + '">Brief</a>', { allowedPdfPaths }), []);
    assert.deepEqual(scanText(JSON.stringify({ url: value }), { allowedPdfPaths }), []);
  }
  for (const value of [
    'https://kellyseale.com.attacker.invalid' + allowedPath,
    'https://evil@kellyseale.com' + allowedPath,
    'https://kellyseale.com:443' + allowedPath,
    '//kellyseale.com' + allowedPath,
    allowedPath + '?download=1', allowedPath + '#page=1', allowedPath + '(1)',
    '/assets/resume/drafts/../brief.pdf', '/assets/resume/%2e/brief.pdf',
    '/assets/resume/%62rief.pdf', '/assets/resume/brief%2epdf', '/assets/resume/brief&#46;pdf',
    '/assets/resume/brief.p\u200bdf', '/assets/resume/brief．pdf', '/assets/resume/brief%EF%BC%8Epdf',
    '/assets/resume/brief.p\ndf', allowedPath + '\n?download=1',
    '/assets/resume/unlisted.pdf',
  ]) assert.ok(scanText('<a href="' + value + '">Brief</a>', { allowedPdfPaths }).some((h) => h.rule === 'resume PDF link'), value);
  assert.ok(scanText('{"href":"/assets/resume/brief.p\\u0064f"}', { allowedPdfPaths }).length);
  assert.throws(() => scanText('', { allowedPdfPaths: ['/assets/brief.pdf'] }), /canonical paths/);
});

test('wrapped or disguised phone numbers, addresses and private phrases are redacted', () => {
  const text = 'Call ＋１ (２０\u200b２)\n５５５‑０１２３\n7 North Example\nParkway\nSynthe\u00adtic\nPrivate Value';
  const hits = scanText(text, { extraPhrases: ['Synthetic Private Value'] });
  assert.deepEqual(hits.map((h) => h.rule), ['phone number', 'street address', 'banned phrase']);
  assert.match(formatHits('sample.txt', hits), /\[redacted\]/);
  assert.doesNotMatch(formatHits('sample.txt', hits), /555|Example|Private Value/);
  assert.ok(scanText('2025550123').some((h) => h.rule === 'phone number'));
});

test('malformed and missing explicit policies fail without printing policy values', () => {
  const previous = process.env.KS_POLICY_JSON;
  try {
    process.env.KS_POLICY_JSON = fixture('invalid.json', '{"synthetic-secret":');
    assert.throws(() => scanText('public'), { message: 'Malformed JSON in public policy KS_POLICY_JSON.' });
    process.env.KS_POLICY_JSON = fixture('invalid-shape.json', '{"forbidden_terms":[null]}');
    assert.throws(() => scanText('public'), /Invalid forbidden_terms/);
    process.env.KS_POLICY_JSON = path.join(root, 'missing.json');
    assert.throws(() => scanText('public'), /Cannot read public policy from KS_POLICY_JSON/);
  } finally {
    if (previous === undefined) delete process.env.KS_POLICY_JSON;
    else process.env.KS_POLICY_JSON = previous;
  }
});

test('approved bytes with an allowed link and expected text pass both extractors', () => {
  const bytes = makePdf({ link: approvedLink });
  const approval = approve(bytes);
  assert.deepEqual(verifyApprovedPdf(fixture('valid.pdf', bytes), approval), { sha256: approval.sha256, pages: 1, bytes: bytes.length });
});

test('tagged-PDF structure attributes pass, but a launch action on a link fails', () => {
  const tagged = makePdf({ link: approvedLink, tagged: true });
  assert.equal(verifyApprovedPdf(fixture('tagged.pdf', tagged), approve(tagged)).pages, 1);
  const launch = makePdf({ action: '<< /S /Launch /F (calc.exe) >>' });
  assert.throws(() => verifyApprovedPdf(fixture('launch.pdf', launch), approve(launch)), /unexpected link action/);
});

test('a spoofed /StructElem outside the structure tree and non-URI annotation actions are blocked', () => {
  const blocked = (name, input, expected) => {
    const bytes = makePdf(input);
    assert.throws(() => verifyApprovedPdf(fixture(name, bytes), approve(bytes)), expected, name);
  };
  // Declares /Type /StructElem but is not reachable from /StructTreeRoot /K: its /A is an action, not a layout attribute.
  blocked('spoof-launch.pdf', { link: approvedLink, tagged: true, catalogExtra: ' /Spoof << /Type /StructElem /S /P /A << /S /Launch /F (calc.exe) >> >>' }, /unexpected link action/);
  blocked('spoof-uri.pdf', { tagged: true, catalogExtra: ' /Spoof << /Type /StructElem /S /P /A << /S /URI /URI (' + approvedLink + ') >> >>' }, /unexpected link action/);
  blocked('spoof-layout.pdf', { tagged: true, catalogExtra: ' /Spoof << /Type /StructElem /S /L /A << /O /List >> >>' }, /unexpected link action/);
  // A real structure element may carry layout attributes only: no action keys, known owner only.
  blocked('tree-launch.pdf', { tagged: true, attr: '<< /O /List /S /Launch /F (calc.exe) >>' }, /unexpected structure attribute/);
  blocked('tree-owner.pdf', { tagged: true, attr: '[<< /O /List >> << /O /UserProperties /P [] >>]' }, /unexpected structure attribute/);
  blocked('tree-launch-only.pdf', { tagged: true, attr: '<< /S /Launch /F (calc.exe) >>' }, /unexpected structure attribute/);
  // Page links: only /S /URI with no chained or extra action keys.
  for (const [name, action] of [
    ['annot-goto.pdf', '<< /S /GoTo /D [3 0 R /Fit] >>'],
    ['annot-gotor.pdf', '<< /S /GoToR /F (other.pdf) /D [0 /Fit] >>'],
    ['annot-named.pdf', '<< /S /Named /N /NextPage >>'],
    ['annot-submit.pdf', '<< /S /SubmitForm /F << /FS /URL /F (' + approvedLink + ') >> >>'],
    ['annot-next.pdf', '<< /S /URI /URI (' + approvedLink + ') /Next << /S /Launch /F (calc.exe) >> >>'],
    ['annot-uri-launch.pdf', '<< /S /URI /URI (' + approvedLink + ') /Launch true >>'],
  ]) blocked(name, { action }, /unexpected link action/);
  // The approved shape still passes: tagged tree + plain URI link.
  const ok = makePdf({ link: approvedLink, tagged: true, attr: '[<< /O /List /ListNumbering /Disc >> << /O /Layout /Placement /Block >>]' });
  assert.equal(verifyApprovedPdf(fixture('tagged-ok.pdf', ok), approve(ok)).pages, 1);
});

test('a PDF replaced after approval fails the SHA-256 check', () => {
  const original = makePdf();
  const tampered = makePdf({ lines: [signature, 'Different bytes'] });
  assert.throws(() => verifyApprovedPdf(fixture('tampered.pdf', tampered), approve(original)), /SHA-256 mismatch/);
});

test('hidden link, metadata, wrapped phone and missing page text all fail independently of hash', () => {
  const hiddenUrl = 'https://secret.invalid/';
  const cases = [
    ['hidden-link.pdf', { link: hiddenUrl }, /unapproved PDF link target/],
    ['metadata.pdf', { title: hiddenUrl }, /unapproved PDF metadata/],
    ['visible-link.pdf', { lines: [signature, hiddenUrl] }, /unapproved PDF URL/],
    ['wrapped-phone.pdf', { lines: [signature, 'Contact (202)', '555-0123'] }, /phone number/],
    ['blank.pdf', { lines: [] }, /missing PDF text anchor/],
  ];
  for (const [name, input, expected] of cases) {
    const bytes = makePdf(input);
    assert.throws(() => verifyApprovedPdf(fixture(name, bytes), approve(bytes)), (error) => {
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, /secret\.invalid|555-0123/);
      return true;
    });
  }
});

test('extra unlisted PDFs fail the artifact inventory even if renamed', () => {
  const bytes = makePdf();
  const files = [
    fixture('assets/resume/brief.pdf', bytes),
    fixture('assets/resume/extra.pdf', bytes),
    fixture('assets/picture.png', bytes),
    fixture('assets/script.js', 'const ok = true;'),
  ];
  assert.deepEqual(unlistedPdfFiles(root, files, { allowedPdfPaths }), ['assets/resume/extra.pdf', 'assets/picture.png']);
});

test('unsafe, linked or unlisted asset paths are rejected before any write', () => {
  const site = path.join(root, 'assets-site');
  const src = path.join(site, 'src');
  const dist = path.join(site, 'dist');
  mkdirSync(path.join(src, 'assets', 'resume'), { recursive: true });
  writeFileSync(path.join(src, 'assets', 'rig.jpg'), Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0xFF, 0xD9]));
  writeFileSync(path.join(src, 'assets', 'resume', 'brief.pdf'), '%PDF-');
  writeFileSync(path.join(src, 'assets', 'resume', 'extra.pdf'), '%PDF-');
  writeFileSync(path.join(site, 'outside.jpg'), 'private');
  const img = { srcDir: src, distDir: dist, prefix: 'assets/', extensions: ['.jpg'] };
  assert.equal(resolveAsset('assets/rig.jpg', img).dest, path.join(dist, 'assets', 'rig.jpg'));
  for (const bad of ['../outside.jpg', 'assets/../../outside.jpg', '/assets/rig.jpg', 'assets\\rig.jpg', 'assets/./rig.jpg',
    'assets//rig.jpg', 'assets/rig.jpg?v=1', 'assets/rig.jpg#x', 'assets/rig\0.jpg', 'C:/assets/rig.jpg', 'other/rig.jpg',
    'assets/rig.exe', 'assets/missing.jpg', '', null, 'assets/resume']) {
    assert.throws(() => resolveAsset(bad, img), /unsafe asset path/, String(bad));
  }
  const pdf = { srcDir: src, distDir: dist, allowedSitePaths: ['/assets/resume/brief.pdf'] };
  assert.equal(resolveApprovedPdf('/assets/resume/brief.pdf', pdf).src, path.join(src, 'assets', 'resume', 'brief.pdf'));
  for (const bad of ['/assets/resume/extra.pdf', 'assets/resume/brief.pdf', '//assets/resume/brief.pdf', '/assets/resume/../resume/brief.pdf', '/assets/brief.pdf']) {
    assert.throws(() => resolveApprovedPdf(bad, pdf), /unsafe asset path/, bad);
  }
  assert.throws(() => resolveApprovedPdf('/assets/brief.pdf', { ...pdf, allowedSitePaths: ['/assets/brief.pdf'] }), /outside assets\/resume/);
  // A directory link inside src/ that points outside it (junction needs no admin rights on Windows).
  mkdirSync(path.join(site, 'elsewhere'));
  writeFileSync(path.join(site, 'elsewhere', 'leak.jpg'), 'private');
  symlinkSync(path.join(site, 'elsewhere'), path.join(src, 'assets', 'linked'), 'junction');
  assert.throws(() => resolveAsset('assets/linked/leak.jpg', img), /unsafe asset path \(source resolves through a link\)/);
  assert.equal(existsSync(dist), false);
});

// A disposable copy of the real site, so build.mjs runs exactly as in CI against a tampered snapshot.
function siteCopy(name) {
  const dir = path.join(root, name);
  for (const d of ['scripts', 'src', 'data']) cpSync(path.join(REPO, d), path.join(dir, d), { recursive: true });
  mkdirSync(path.join(dir, 'dist'));
  writeFileSync(path.join(dir, 'dist', 'sentinel.txt'), 'untouched');
  return dir;
}
function runBuild(dir) {
  const result = spawnSync(process.execPath, [path.join(dir, 'scripts', 'build.mjs')], { cwd: dir, encoding: 'utf8', timeout: 60000 });
  return { ...result, untouched: existsSync(path.join(dir, 'dist', 'sentinel.txt')) && !existsSync(path.join(dir, 'dist', 'index.html')) };
}
function reissue(dir, profile) {
  const profileBytes = Buffer.from(JSON.stringify(profile, null, 2) + '\n');
  writeFileSync(path.join(dir, 'data', 'profile.public.json'), profileBytes);
  const pdfBytes = readFileSync(path.join(dir, 'src', ...profile.resumePdf.path.slice(1).split('/')));
  writeFileSync(path.join(dir, 'data', 'prepublish-receipt.json'), buildReceipt({ snapshotYear: 2026, profileBytes, pdfBytes, pdfPublicPath: profile.resumePdf.path }));
}

test('the committed prepublish receipt matches the live snapshot and PDF bytes', () => {
  const receipt = verifyReceipt(REPO);
  assert.deepEqual(receipt.policyChecks, { privateTermsChecked: true, resumeQaChecked: true, hits: 0 });
  assert.doesNotMatch(readFileSync(path.join(REPO, 'data', 'prepublish-receipt.json'), 'utf8'), /[A-Z]:[\\/]|Users|Workspace|forbidden|banned/i);
});

test('a modified profile.public.json fails closed against the prepublish receipt before any write', () => {
  const dir = siteCopy('receipt-tamper');
  const file = path.join(dir, 'data', 'profile.public.json');
  writeFileSync(file, readFileSync(file, 'utf8').replace('"Kelly Seale"', '"Kelly  Seale"'));
  assert.throws(() => verifyReceipt(dir), /profileSha256 does not match/);
  const run = runBuild(dir);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /profileSha256 does not match data\/profile\.public\.json/);
  assert.ok(run.untouched, 'build wrote or removed dist/ before failing');
});

test('receipts that are missing, non-zero, unchecked or bound to another PDF fail closed', () => {
  const dir = siteCopy('receipt-shape');
  const file = path.join(dir, 'data', 'prepublish-receipt.json');
  const good = JSON.parse(readFileSync(file, 'utf8'));
  const cases = [
    [{ ...good, policyChecks: { ...good.policyChecks, hits: 1 } }, /zero-hit private check/],
    [{ ...good, policyChecks: { ...good.policyChecks, privateTermsChecked: false } }, /zero-hit private check/],
    [{ ...good, policyChecks: { ...good.policyChecks, resumeQaChecked: 'true' } }, /zero-hit private check/],
    [{ ...good, pdfSha256: 'a'.repeat(64) }, /pdfSha256 does not match/],
    [{ ...good, pdfPublicPath: '/assets/resume/other.pdf' }, /pdfPublicPath does not match/],
    [{ ...good, privateTerms: [] }, /wrong shape/],
  ];
  for (const [receipt, expected] of cases) {
    writeFileSync(file, JSON.stringify(receipt));
    assert.throws(() => verifyReceipt(dir), expected);
  }
  rmSync(file);
  assert.throws(() => verifyReceipt(dir), /missing or unreadable/);
  const pdf = path.join(dir, 'src', 'assets', 'resume', 'Kelly-Seale-Startup-Brief-1Page.pdf');
  writeFileSync(file, JSON.stringify(good, null, 2) + '\n');
  writeFileSync(pdf, Buffer.concat([readFileSync(pdf), Buffer.from('\n')]));
  assert.throws(() => verifyReceipt(dir), /pdfSha256 does not match/);
});

test('build.mjs rejects a traversal image path and an unlisted PDF before creating or copying anything', () => {
  const original = JSON.parse(readFileSync(path.join(REPO, 'data', 'profile.public.json'), 'utf8'));
  const traversal = siteCopy('build-traversal');
  writeFileSync(path.join(traversal, 'escape.jpg'), 'private');
  reissue(traversal, { ...original, lab: { ...original.lab, image: { ...original.lab.image, src: 'assets/../../escape.jpg' } } });
  let run = runBuild(traversal);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /unsafe asset path \(not a safe relative POSIX path\)/);
  assert.ok(run.untouched);

  const unlisted = siteCopy('build-unlisted');
  const other = '/assets/resume/Other-Brief.pdf';
  cpSync(path.join(unlisted, 'src', 'assets', 'resume', 'Kelly-Seale-Startup-Brief-1Page.pdf'), path.join(unlisted, 'src', ...other.slice(1).split('/')));
  reissue(unlisted, { ...original, resumePdf: { ...original.resumePdf, path: other } });
  run = runBuild(unlisted);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /unsafe asset path \(PDF not on the explicit allowlist\)/);
  assert.ok(run.untouched);
  assert.equal(existsSync(path.join(unlisted, 'dist', 'assets')), false);
});

test('the Concord2 figure is read from the metric sentence, never hardcoded', () => {
  assert.equal(concordFigure('Mendix reported more than 6,500 Marketplace downloads as of December 2026.'), '6,500');
  assert.equal(concordFigure('Mendix reported more than 12,000 Marketplace downloads as of May 2027.'), '12,000');
  assert.throws(() => concordFigure('Mendix reported many Marketplace downloads.'), /no "more than N Marketplace downloads" figure/);
  assert.equal(countFigure('6,500 and 6,500+ but not 16,500, 6,5001 or 6,500,000', '6,500'), 2);
  assert.equal(concordAdoption('Mendix reported more than 6,500 Marketplace downloads as of December 2026.'), '6,500+ Marketplace downloads (Mendix, Dec 2026)');
  assert.equal(concordAdoption('Mendix reported more than 12,000 Marketplace downloads as of May 2027.'), '12,000+ Marketplace downloads (Mendix, May 2027)');
  assert.throws(() => concordAdoption('Mendix reported more than 6,500 Marketplace downloads.'), /as of Month YYYY/);
});

test('the Concord2 figure is capped per file: at most three times in home HTML, once in proof.json, twice per Concord2 case-study file, nowhere else', () => {
  const cs = { 'work/concord2/index.html': 2, 'work/concord2.md': 2 };
  assert.deepEqual(figureProblems('6,500', { 'index.html': 3, 'proof.json': 1, 'app.js': 0, ...cs }), []);
  assert.deepEqual(figureProblems('6,500', { 'index.html': 1, 'proof.json': 1, 'work/concord2/index.html': 1, 'work/concord2.md': 1 }), []);
  assert.match(figureProblems('6,500', { 'index.html': 1, 'proof.json': 1, ...cs, 'work/concord2.md': 3 }).join('\n'), /appears 3 times in work\/concord2\.md; allowed at most 2/);
  assert.match(figureProblems('6,500', { 'index.html': 1, 'proof.json': 1, 'work/concord2.md': 1 }).join('\n'), /appears 0 times in work\/concord2\/index\.html; needs at least 1/);
  assert.match(figureProblems('6,500', { 'index.html': 1, 'proof.json': 1, ...cs, 'work/merge-gates.md': 1 }).join('\n'), /appears 1 times in work\/merge-gates\.md; allowed at most 0/);
  assert.match(figureProblems('6,500', { 'index.html': 4, 'proof.json': 1 }).join('\n'), /appears 4 times in index\.html; allowed at most 3/);
  assert.match(figureProblems('6,500', { 'index.html': 2, 'proof.json': 1, 'app.js': 1 }).join('\n'), /appears 1 times in app\.js; allowed at most 0/);
  assert.match(figureProblems('6,500', { 'index.html': 0, 'proof.json': 1 }).join('\n'), /appears 0 times in index\.html; needs at least 1/);
  assert.match(figureProblems('6,500', { 'index.html': 2, 'proof.json': 2 }).join('\n'), /appears 2 times in proof\.json; allowed at most 1/);
});

test('build.mjs follows a bumped Concord2 figure: hero meter + hero console + work card in HTML, once in proof.json, a fourth HTML mention fails', () => {
  const original = JSON.parse(readFileSync(path.join(REPO, 'data', 'profile.public.json'), 'utf8'));
  const metric = original.employerProduct.metric.replace(/more than [\d,]+/, 'more than 7,100');
  const bumped = siteCopy('metric-bumped');
  reissue(bumped, { ...original, employerProduct: { ...original.employerProduct, metric } });
  let run = runBuild(bumped);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Concord2 figure 7,100 in the hero meter, the hero console and the work card only/);
  const html = readFileSync(path.join(bumped, 'dist', 'index.html'), 'utf8');
  assert.equal(countFigure(html, '7,100'), 3);
  assert.match(html, /<a class="meter" href="#concord2"><b>7,100\+<\/b><span class="m-lbl">Concord2 downloads<\/span><span class="m-note">Mendix reported, Dec 2026\.<\/span>/);
  assert.match(html, /<p class="p-adopt">[^]*?7,100\+ Marketplace downloads \(Mendix, Dec 2026\)<\/p>/);
  assert.equal(countFigure(/<script type="application\/json" id="ks-data">([^]*?)<\/script>/.exec(html)[1], '7,100'), 0, 'deck JSON must not repeat the figure');
  assert.equal(countFigure(readFileSync(path.join(bumped, 'dist', 'proof.json'), 'utf8'), '7,100'), 1);
  assert.equal(countFigure(readFileSync(path.join(bumped, 'dist', 'app.js'), 'utf8'), '7,100'), 0);

  const twice = siteCopy('metric-twice');
  reissue(twice, { ...original, employerProduct: { ...original.employerProduct, metric }, site: { ...original.site, thesis: original.site.thesis + ' 7,100 downloads.' } });
  run = runBuild(twice);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /figure 7,100 appears 4 times in index\.html; allowed at most 3/);
  assert.equal(existsSync(path.join(twice, 'dist', 'index.html')), false, 'a blocked build must remove dist/');

  const undated = siteCopy('metric-undated');
  reissue(undated, { ...original, employerProduct: { ...original.employerProduct, metric: 'Mendix reported more than 7,100 Marketplace downloads.' } });
  run = runBuild(undated);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /as of Month YYYY/);
  assert.ok(run.untouched);
});

test('build.mjs rejects a traversal About portrait path before writing anything', () => {
  const original = JSON.parse(readFileSync(path.join(REPO, 'data', 'profile.public.json'), 'utf8'));
  const dir = siteCopy('portrait-traversal');
  reissue(dir, { ...original, aboutPortrait: { ...original.aboutPortrait, src: 'assets/../../escape.jpg' } });
  const run = runBuild(dir);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /unsafe asset path \(not a safe relative POSIX path\)/);
  assert.ok(run.untouched);
});

test('dist/proof.json is a parseable public claims ledger with zero policy hits', () => {
  const original = JSON.parse(readFileSync(path.join(REPO, 'data', 'profile.public.json'), 'utf8'));
  const dir = siteCopy('proof-ledger');
  const run = runBuild(dir);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /proof\.json PASS/);
  const text = readFileSync(path.join(dir, 'dist', 'proof.json'), 'utf8');
  assert.deepEqual(scanText(text, { allowedPdfPaths: [original.resumePdf.path] }), []);
  const proof = JSON.parse(text);
  const receipt = JSON.parse(readFileSync(path.join(REPO, 'data', 'prepublish-receipt.json'), 'utf8'));
  assert.deepEqual(Object.keys(proof), ['site', 'verifiedAt', 'prepublishReceipt', 'ciWorkflow', 'employerProduct', 'commercialProducts', 'flagships', 'rigBenchmark', 'approvedBriefPdf']);
  assert.deepEqual(proof.commercialProducts, original.commercial.map((c) => ({ id: c.id, name: c.name, client: c.client, visibility: 'live-commercial-private-repo', guideUrl: c.liveUrl,
    ...(c.clubHub && { clubHubUrl: c.clubHub.url }), ...(c.video && { tour: { video: `/${c.video.src}`, captions: `/${c.video.captions}`, seconds: c.video.seconds } }) })));
  assert.ok(proof.commercialProducts.some((c) => c.id === 'league-manage' && c.guideUrl === 'https://league-manage-production.up.railway.app/guide'));
  assert.ok(proof.flagships.every((p) => !original.commercial.some((c) => c.name === p.name)), 'a commercial product must never be listed as an MIT flagship');
  assert.match(proof.verifiedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(proof.prepublishReceipt, { profileSha256: receipt.profileSha256, pdfSha256: receipt.pdfSha256, policyHits: 0 });
  assert.equal(proof.ciWorkflow, 'https://github.com/jordnlvr/kellyseale-com/actions/workflows/deploy.yml');
  assert.equal(proof.employerProduct.metric, original.employerProduct.metric);
  assert.deepEqual(proof.flagships.map((p) => p.name), original.projects.map((p) => p.name));
  assert.ok(proof.flagships.every((p) => /^https:\/\/github\.com\/jordnlvr\//.test(p.repo) && p.releaseRef && /^\d{4}-\d{2}-\d{2}$/.test(p.releasedOn)));
  assert.ok(proof.rigBenchmark.runs.length >= 1 && proof.rigBenchmark.runs.every((r) => r.generateTps > 0 && r.promptTps > 0));
  assert.deepEqual(proof.approvedBriefPdf, { publicPath: original.resumePdf.path, sha256: original.resumePdf.sha256, pages: original.resumePdf.pages });
  assert.match(readFileSync(path.join(dir, 'dist', 'index.html'), 'utf8'), /<a class="foot-proof" href="proof\.json"/);
});

test('proof screenshots are copied only after the same containment checks, eager, and outside assets/proof-* fails', () => {
  const original = JSON.parse(readFileSync(path.join(REPO, 'data', 'profile.public.json'), 'utf8'));
  const withProof = (src) => ({ ...original, projects: original.projects.map((p, i) => (i === 0 ? { ...p, proof: { ...p.proof, src } } : p)) });
  const traversal = siteCopy('proof-traversal');
  writeFileSync(path.join(traversal, 'escape.jpg'), 'private');
  reissue(traversal, withProof('assets/../../escape.jpg'));
  let run = runBuild(traversal);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /unsafe asset path \(not a safe relative POSIX path\)/);
  assert.ok(run.untouched);
  const outside = siteCopy('proof-outside');
  reissue(outside, withProof('assets/rig-evo-x2.jpg'));
  run = runBuild(outside);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /unsafe asset path \(outside assets\/proof-\)/);
  assert.ok(run.untouched);
  const ok = siteCopy('proof-ok');
  run = runBuild(ok);
  assert.equal(run.status, 0, run.stderr);
  const html = readFileSync(path.join(ok, 'dist', 'index.html'), 'utf8');
  for (const p of original.projects.filter((x) => x.proof)) {
    assert.ok(existsSync(path.join(ok, 'dist', ...p.proof.src.split('/'))), p.proof.src);
    assert.match(html, new RegExp(`<img src="${p.proof.src}" width="\\d+" height="\\d+" alt="[^"]{30,}" loading="eager"`));
  }
});

// Synthetic roster: one employer product, one MIT flagship, one live commercial product. No private data.
function roster(commercialOverrides = {}) {
  return {
    version: 1,
    projects: [
      { id: 'concord2-terminal', visibility: 'public', lifecycle: 'active', placement: 'employer_flagship', rank: 1, registry: 'Mendix Marketplace', package: '201111',
        liveUrl: 'https://marketplace.mendix.com/link/component/201111', coBuilder: 'Example Co-Builder', releaseRef: 'https://marketplace.mendix.com/link/component/201111' },
      { id: 'ui-gate', visibility: 'public', lifecycle: 'active', placement: 'flagship', rank: 2, license: 'MIT', registry: 'npm', package: 'ui-gate',
        install: 'npx ui-gate http://localhost:3000', repo: 'https://github.com/jordnlvr/ui-gate', releaseRef: 'v0.2.1',
        showcaseGate: { checkedRef: 'abc123', readmeVisuals: [], customSocialPreview: { usesCustomOpenGraphImage: false, openGraphImageUrl: null }, demoOrLiveUrl: null, verifiedAt: '2026-12-09', notes: 'Synthetic.' } },
      { id: 'league-manage', visibility: 'public', lifecycle: 'active', placement: 'commercial_spotlight', rank: 9, releaseRef: 'live-production',
        liveUrl: 'https://league-manage-production.up.railway.app/guide', client: 'Example Pickleball Club', ...commercialOverrides },
    ],
  };
}

test('a public, active commercial_spotlight with a client and an https live URL is exported apart from the MIT flagships', () => {
  const r = validatePortfolioManifest(roster());
  assert.deepEqual(r.commercial.map((p) => p.id), ['league-manage']);
  assert.deepEqual(r.flagships.map((p) => p.id), ['ui-gate']);
  assert.equal(r.employer.id, 'concord2-terminal');
  assert.deepEqual(validatePortfolioManifest({ ...roster(), projects: roster().projects.slice(0, 2) }).commercial, []);
});

test('a private, unlisted-URL, repo-bearing or clientless commercial_spotlight is rejected', () => {
  const bad = [
    [{ visibility: 'private' }, /placed project must be public/],
    [{ liveUrl: 'http://league-manage-production.up.railway.app/guide' }, /invalid explicit liveUrl/],
    [{ liveUrl: 'https://user:pw@example.com/guide' }, /invalid explicit liveUrl/],
    [{ liveUrl: undefined }, /invalid commercial product/],
    [{ repo: 'https://github.com/jordnlvr/league-manage' }, /invalid commercial product/],
    [{ client: '' }, /invalid commercial product/],
    [{ client: undefined }, /invalid commercial product/],
    [{ lifecycle: 'placeholder' }, /invalid commercial product/],
    [{ license: 'MIT' }, /invalid commercial product/],
    [{ install: 'npm i league-manage' }, /invalid commercial product/],
    [{ releaseRef: '' }, /missing release reference/],
    [{ rank: 2 }, /duplicate placement rank/],
    [{ rank: 0 }, /invalid or duplicate placement rank/],
  ];
  for (const [overrides, expected] of bad) assert.throws(() => validatePortfolioManifest(roster(overrides)), expected, JSON.stringify(overrides));
});

test('the commercial spotlight image passes the same containment checks and must live under assets/proof-*', () => {
  const original = JSON.parse(readFileSync(path.join(REPO, 'data', 'profile.public.json'), 'utf8'));
  assert.ok(original.commercial?.length >= 1, 'the committed snapshot exports a commercial product');
  const withSrc = (src) => ({ ...original, commercial: original.commercial.map((c, i) => (i === 0 ? { ...c, proof: { ...c.proof, src } } : c)) });
  const outside = siteCopy('commercial-outside');
  reissue(outside, withSrc('assets/rig-evo-x2.jpg'));
  let run = runBuild(outside);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /unsafe asset path \(outside assets\/proof-\)/);
  assert.ok(run.untouched);
  const traversal = siteCopy('commercial-traversal');
  reissue(traversal, withSrc('assets/../../escape.jpg'));
  run = runBuild(traversal);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /unsafe asset path \(not a safe relative POSIX path\)/);
  assert.ok(run.untouched);
  const ok = siteCopy('commercial-ok');
  run = runBuild(ok);
  assert.equal(run.status, 0, run.stderr);
  const html = readFileSync(path.join(ok, 'dist', 'index.html'), 'utf8');
  for (const c of original.commercial) {
    assert.ok(existsSync(path.join(ok, 'dist', ...c.proof.src.split('/'))), c.proof.src);
    assert.match(html, new RegExp(`<article class="card lm" id="${c.id}">`));
    assert.match(html, new RegExp(`<img src="${c.proof.src}" width="\\d+" height="\\d+" alt="[^"]{30,}" loading="eager"`));
    assert.doesNotMatch(html, new RegExp(`href="https://github\\.com/[^"]*${c.id}`), 'a private-repo product must never link to GitHub');
  }
  assert.doesNotMatch(html, /\u2014/, 'no em dashes in the built page');
});

// ---------- v3.2 on-click console media ----------
test('on-click media: only the allowlisted tour MP4 + VTT and assets/console-*.jpg pass, contained, sniffed and size-capped', () => {
  const site = path.join(root, 'media-site');
  const src = path.join(site, 'src');
  const dist = path.join(site, 'dist');
  const a = (rel, bytes) => { const f = path.join(src, ...rel.split('/')); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, bytes); };
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(32)]);
  const jpg = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(64), Buffer.from([0xFF, 0xD9])]);
  a('assets/leaguemanage-tour.mp4', mp4);
  a('assets/leaguemanage-tour.vtt', 'WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.000\nHello\n');
  a('assets/console-demo.jpg', jpg);
  a('assets/other-tour.mp4', mp4);
  a('assets/fake.vtt', 'WEBVTT\n');
  a('assets/console-fake.jpg', 'not a jpeg');
  a('assets/console-huge.jpg', Buffer.concat([jpg, Buffer.alloc(81 * 1024)]));
  a('assets/console-demo.png', jpg);
  a('assets/proof-x.jpg', jpg);
  writeFileSync(path.join(site, 'escape.mp4'), mp4);
  const opts = { srcDir: src, distDir: dist };
  assert.deepEqual(MEDIA_ALLOWLIST, ['assets/leaguemanage-tour.mp4', 'assets/leaguemanage-tour.vtt', 'assets/concord2-tour.mp4', 'assets/concord2-tour.vtt']);
  for (const ok of ['assets/leaguemanage-tour.mp4', 'assets/leaguemanage-tour.vtt', 'assets/console-demo.jpg']) {
    assert.equal(resolveMedia(ok, opts).dest, path.join(dist, ...ok.split('/')), ok);
  }
  const bad = [
    ['assets/../escape.mp4', /not a safe relative POSIX path/], ['../escape.mp4', /not a safe relative POSIX path/], ['/assets/leaguemanage-tour.mp4', /not a safe relative POSIX path/],
    ['assets/leaguemanage-tour.mp4?x=1', /not a safe relative POSIX path/], ['assets\\leaguemanage-tour.vtt', /not a safe relative POSIX path/],
    ['assets/other-tour.mp4', /not on the explicit allowlist/], ['assets/fake.vtt', /not on the explicit allowlist/], ['assets/proof-x.jpg', /extension not allowed/],
    ['assets/console-demo.png', /extension not allowed/], ['assets/console-fake.jpg', /content does not match/], ['assets/console-huge.jpg', /over the 81920-byte cap/],
    ['assets/console-missing.jpg', /source missing/], ['other/leaguemanage-tour.mp4', /outside assets\//], ['', /not a short string/], [null, /not a short string/],
  ];
  for (const [rel, why] of bad) assert.throws(() => resolveMedia(rel, opts), why, String(rel));
  // A disguised MP4 on the allowlisted path still fails the content sniff; so does a VTT without its header.
  a('assets/leaguemanage-tour.mp4', 'not a video');
  assert.throws(() => resolveMedia('assets/leaguemanage-tour.mp4', opts), /content does not match/);
  a('assets/leaguemanage-tour.vtt', '1\n00:00:00.000 --> 00:00:01.000\nno header\n');
  assert.throws(() => resolveMedia('assets/leaguemanage-tour.vtt', opts), /content does not match/);
  // A linked directory that points outside src/.
  mkdirSync(path.join(site, 'elsewhere'));
  writeFileSync(path.join(site, 'elsewhere', 'console-leak.jpg'), jpg);
  symlinkSync(path.join(site, 'elsewhere'), path.join(src, 'assets', 'console-linked'), 'junction');
  assert.throws(() => resolveMedia('assets/console-linked/console-leak.jpg', opts), /unsafe asset path/);
  assert.equal(existsSync(dist), false);
});

test('build.mjs rejects a traversal, unlisted or disguised tour video and a non-console screenshot before writing anything', () => {
  const original = JSON.parse(readFileSync(path.join(REPO, 'data', 'profile.public.json'), 'utf8'));
  assert.ok(original.commercial[0].video && original.projects.some((p) => p.consoleShot), 'the snapshot exports a tour video and console screenshots');
  const withVideo = (video) => ({ ...original, commercial: original.commercial.map((c, i) => (i === 0 ? { ...c, video: { ...c.video, ...video } } : c)) });
  const withShot = (src) => ({ ...original, projects: original.projects.map((p) => (p.consoleShot ? { ...p, consoleShot: { ...p.consoleShot, src } } : p)) });
  const cases = [
    ['video-traversal', withVideo({ src: 'assets/../../escape.mp4' }), /unsafe asset path \(not a safe relative POSIX path\)/],
    ['video-unlisted', withVideo({ src: 'assets/other-tour.mp4' }), /unsafe asset path \((not on the explicit allowlist|source missing)\)/],
    ['captions-traversal', withVideo({ captions: 'assets/../leaguemanage-tour.vtt' }), /unsafe asset path \(not a safe relative POSIX path\)/],
    ['shot-outside', withShot('assets/rig-evo-x2.jpg'), /unsafe asset path \(extension not allowed\)/],
    ['shot-traversal', withShot('assets/console-../../escape.jpg'), /unsafe asset path/],
  ];
  for (const [name, profile, expected] of cases) {
    const dir = siteCopy(name);
    writeFileSync(path.join(dir, 'escape.mp4'), 'private');
    reissue(dir, profile);
    const run = runBuild(dir);
    assert.equal(run.status, 1, name);
    assert.match(run.stderr, expected, name);
    assert.ok(run.untouched, name);
  }
  // A non-video file renamed onto the allowlisted path fails the sniff, still before any write.
  const disguised = siteCopy('video-disguised');
  writeFileSync(path.join(disguised, 'src', 'assets', 'leaguemanage-tour.mp4'), 'not a video');
  const run = runBuild(disguised);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /unsafe asset path \(content does not match its extension\)/);
  assert.ok(run.untouched);
});

// ---------- v3.6: the Concord2 demo (one 14 MB exception, by exact path) ----------
// A sparse ftyp-headed file of the given size: real bytes on disk for lstat/fstat without holding them in a JS string.
function fakeMp4(file, size) {
  mkdirSync(path.dirname(file), { recursive: true });
  const head = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(12)]);
  writeFileSync(file, Buffer.concat([head, Buffer.alloc(Math.max(0, size - head.length))]));
}
test('Concord2 demo media: exact-path caps (14,000,000-byte MP4, 64,000-byte VTT) that never leak to other files', () => {
  const site = path.join(root, 'concord-media');
  const src = path.join(site, 'src');
  const dist = path.join(site, 'dist');
  const opts = { srcDir: src, distDir: dist };
  const at = (rel) => path.join(src, ...rel.split('/'));
  assert.deepEqual(MEDIA_CAPS, { 'assets/concord2-tour.mp4': 14_000_000, 'assets/concord2-tour.vtt': 64_000 });
  assert.ok(Object.isFrozen(MEDIA_CAPS));
  fakeMp4(at('assets/concord2-tour.mp4'), 14_000_000);
  assert.equal(resolveMedia('assets/concord2-tour.mp4', opts).bytes.length, 14_000_000, 'exactly at the cap passes');
  fakeMp4(at('assets/concord2-tour.mp4'), 14_000_001);
  assert.throws(() => resolveMedia('assets/concord2-tour.mp4', opts), /unsafe asset path \(over the 14000000-byte cap\)/);
  // The exception is the path, not the extension: the same 5 MB on any other MP4 path still hits the 4 MiB cap (or the allowlist).
  fakeMp4(at('assets/leaguemanage-tour.mp4'), 5_000_000);
  assert.throws(() => resolveMedia('assets/leaguemanage-tour.mp4', opts), /unsafe asset path \(over the 4194304-byte cap\)/);
  fakeMp4(at('assets/concord3-tour.mp4'), 1000);
  assert.throws(() => resolveMedia('assets/concord3-tour.mp4', opts), /not on the explicit allowlist/);
  assert.throws(() => resolveAsset('assets/concord2-tour.mp4', { ...opts, prefix: 'assets/', extensions: ['.mp4'] }), /over the 4194304-byte cap/, 'resolveAsset without the media cap keeps the extension cap');
  // Fake signature on the exact path, and traversal or encoded spellings of it.
  writeFileSync(at('assets/concord2-tour.mp4'), Buffer.concat([Buffer.from('RIFF0000AVI LIST'), Buffer.alloc(64)]));
  assert.throws(() => resolveMedia('assets/concord2-tour.mp4', opts), /content does not match its extension/);
  for (const rel of ['assets/../assets/concord2-tour.mp4', 'assets/./concord2-tour.mp4', 'assets%2fconcord2-tour.mp4', 'assets/concord2-tour.mp4#t=1', 'ASSETS/concord2-tour.mp4']) {
    assert.throws(() => resolveMedia(rel, opts), /unsafe asset path/, rel);
  }
  // Captions: 64,000 bytes pass, one more fails before the read; a missing WEBVTT header fails the sniff.
  const vtt = (n) => 'WEBVTT\n\n' + 'x'.repeat(n - 8);
  mkdirSync(path.dirname(at('assets/concord2-tour.vtt')), { recursive: true });
  writeFileSync(at('assets/concord2-tour.vtt'), vtt(64_000));
  assert.equal(resolveMedia('assets/concord2-tour.vtt', opts).bytes.length, 64_000);
  writeFileSync(at('assets/concord2-tour.vtt'), vtt(64_001));
  assert.throws(() => resolveMedia('assets/concord2-tour.vtt', opts), /over the 64000-byte cap/);
  writeFileSync(at('assets/concord2-tour.vtt'), '1\n00:00:00.000 --> 00:00:01.000\nno header\n');
  assert.throws(() => resolveMedia('assets/concord2-tour.vtt', opts), /content does not match/);
  assert.equal(existsSync(dist), false);
});

test('build.mjs rejects a fake, oversized, traversal or unlisted Concord2 demo (and a non-console poster) before writing anything', () => {
  const original = JSON.parse(readFileSync(path.join(REPO, 'data', 'profile.public.json'), 'utf8'));
  assert.deepEqual(original.employerProduct.video, { src: 'assets/concord2-tour.mp4', captions: 'assets/concord2-tour.vtt', poster: 'assets/console-concord2-poster.jpg', seconds: 131, label: 'Watch 2m demo' });
  const withDemo = (video) => ({ ...original, employerProduct: { ...original.employerProduct, video: { ...original.employerProduct.video, ...video } } });
  const cases = [
    ['demo-traversal', withDemo({ src: 'assets/../../escape.mp4' }), /unsafe asset path \(not a safe relative POSIX path\)/],
    ['demo-traversal-captions', withDemo({ captions: 'assets/../concord2-tour.vtt' }), /unsafe asset path \(not a safe relative POSIX path\)/],
    ['demo-unlisted', withDemo({ src: 'assets/leaguemanage-tour-copy.mp4' }), /unsafe asset path \(not on the explicit allowlist\)/],
    ['demo-absolute', withDemo({ src: '/assets/concord2-tour.mp4' }), /unsafe asset path \(not a safe relative POSIX path\)/],
    ['demo-poster-outside', withDemo({ poster: 'assets/kelly-portrait.jpg' }), /unsafe asset path \(not on the explicit allowlist\)/],
  ];
  for (const [name, profile, expected] of cases) {
    const dir = siteCopy(name);
    writeFileSync(path.join(dir, 'escape.mp4'), 'private');
    reissue(dir, profile);
    const run = runBuild(dir);
    assert.equal(run.status, 1, name);
    assert.match(run.stderr, expected, name);
    assert.match(run.stderr, /stopped before writing anything/, name);
    assert.ok(run.untouched, name);
  }
  // Fake signature and oversized bytes on the exact allowlisted path: both fail before dist/ is touched.
  const fake = siteCopy('demo-fake-signature');
  writeFileSync(path.join(fake, 'src', 'assets', 'concord2-tour.mp4'), Buffer.concat([Buffer.from('RIFF0000AVI LIST'), Buffer.alloc(4096)]));
  let run = runBuild(fake);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /unsafe asset path \(content does not match its extension\)/);
  assert.ok(run.untouched);
  const big = siteCopy('demo-oversized');
  fakeMp4(path.join(big, 'src', 'assets', 'concord2-tour.mp4'), 14_000_001);
  run = runBuild(big);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /unsafe asset path \(over the 14000000-byte cap\)/);
  assert.ok(run.untouched);
});

test('the shipped Concord2 demo media are real: faststart H.264 MP4 under the cap, 72 monotonic WebVTT cues, a small JPEG poster', () => {
  const mp4 = readFileSync(path.join(REPO, 'src', 'assets', 'concord2-tour.mp4'));
  assert.ok(mp4.length <= 14_000_000 && mp4.length >= 4_000_000, `concord2-tour.mp4 is ${mp4.length} bytes`);
  assert.equal(mp4.subarray(4, 8).toString('latin1'), 'ftyp');
  // faststart: the moov box comes before mdat, so the browser can start playing from the first range request.
  const moov = mp4.indexOf('moov'), mdat = mp4.indexOf('mdat');
  assert.ok(moov > 0 && mdat > 0 && moov < mdat, 'moov before mdat');
  const vtt = readFileSync(path.join(REPO, 'src', 'assets', 'concord2-tour.vtt'), 'utf8');
  assert.match(vtt, /^WEBVTT\n/);
  assert.ok(vtt.length <= 64_000);
  assert.doesNotMatch(vtt, /,\d{3}\b|\u2014/, 'dot milliseconds and no em dashes');
  const ms = (s) => { const [h, m, rest] = s.split(':'); return (+h * 3600 + +m * 60 + +rest) * 1000; };
  const cues = [...vtt.matchAll(/^(\d\d:\d\d:\d\d\.\d{3}) --> (\d\d:\d\d:\d\d\.\d{3})(?: align:center)?\n(.+)/gm)].map((m) => [ms(m[1]), ms(m[2]), m[3]]);
  assert.equal(cues.length, 72);
  cues.forEach(([a, b], i) => { assert.ok(b > a, `cue ${i + 1} ends after it starts`); if (i) assert.ok(a >= cues[i - 1][0], `cue ${i + 1} is in order`); });
  assert.ok(cues.at(-1)[1] <= 131_000, 'captions end inside the 131 s video');
  assert.deepEqual(scanText(vtt), []);
  const jpg = readFileSync(path.join(REPO, 'src', 'assets', 'console-concord2-poster.jpg'));
  assert.ok(jpg.length <= 40 * 1024 && jpg[0] === 0xFF && jpg[1] === 0xD8 && jpg.at(-2) === 0xFF && jpg.at(-1) === 0xD9, `poster is ${jpg.length} bytes`);
});

test('the built page ships the tours and non-default console screenshots as on-click files only; the Concord2 poster is the default console stage', () => {
  const dir = siteCopy('media-ok');
  const run = runBuild(dir);
  assert.equal(run.status, 0, run.stderr);
  const original = JSON.parse(readFileSync(path.join(REPO, 'data', 'profile.public.json'), 'utf8'));
  const c = original.commercial[0];
  for (const rel of [c.video.src, c.video.captions, ...original.projects.filter((p) => p.consoleShot).map((p) => p.consoleShot.src)]) {
    assert.ok(existsSync(path.join(dir, 'dist', ...rel.split('/'))), rel);
  }
  const html = readFileSync(path.join(dir, 'dist', 'index.html'), 'utf8');
  const markup = html.replace(/<script type="application\/json" id="ks-data">[\s\S]*?<\/script>/, '');
  assert.doesNotMatch(markup, /<(video|source|track|audio)\b/i, 'no media element in the initial DOM');
  assert.doesNotMatch(markup, /(src|href|poster)="[^"]*\.(mp4|vtt)"/i, 'nothing fetchable points at the tour');
  // v3.7: the Concord2 demo poster is the one console-*.jpg in the initial DOM (the default console stage); the other screenshots wait for a click.
  assert.deepEqual([...new Set(markup.match(/assets\/console-[\w-]+\.jpg/g))], ['assets/console-concord2-poster.jpg'], 'only the Concord2 poster is in the initial DOM');
  assert.match(markup, /data-tour="assets\/leaguemanage-tour\.mp4" data-vtt="assets\/leaguemanage-tour\.vtt"/);
  // Concord2 demo, hero console: the same visual-first stage as LeagueManage. An eager 16:9 poster with the play overlay; the MP4 and
  // VTT appear only as button data (never src/href/poster), and the old summary cards and stacked Watch/Back buttons are gone.
  assert.match(markup, /<p class="p-adopt">[\s\S]*?<\/p><div class="p-stage"><div class="p-frame is-tour tour-host"><img src="assets\/console-concord2-poster\.jpg" width="960" height="540" alt="[^"]{30,}" decoding="async"><button type="button" class="tour-play" data-tour="assets\/concord2-tour\.mp4" data-vtt="assets\/concord2-tour\.vtt" data-poster="assets\/console-concord2-poster\.jpg" data-title="Concord2 Terminal demo, 131 seconds, with narration and English captions">[\s\S]*?<span class="tour-label">Watch 2m demo<\/span>[\s\S]*?<span class="tour-pill" aria-hidden="true">Audio \+ CC<\/span><\/button><\/div><\/div><div class="p-well">/);
  assert.equal((markup.match(/concord2-tour\.mp4/g) || []).length, 1, 'the MP4 path is only the console play button data');
  assert.doesNotMatch(markup, /data-demo="console"|data-demo-back|class="p-cards"|Back to summary/);
  assert.doesNotMatch(markup, /<img[^>]+console-concord2-poster\.jpg[^>]+loading="lazy"/, 'the default poster is never lazy');
  assert.match(markup, /<button type="button" class="btn-line is-tour" data-demo="card" aria-expanded="false" aria-controls="concord-demo">[\s\S]*?Watch 2m demo[\s\S]*?<\/button><a class="btn-line" href="\/work\/concord2\/">Case study<\/a><a class="btn-line" href="https:\/\/marketplace\.mendix\.com\//);
  assert.match(markup, /<div class="concord-demo tour-host" id="concord-demo" hidden><\/div>/);
  const ksData = JSON.parse(/<script type="application\/json" id="ks-data">([\s\S]*?)<\/script>/.exec(html)[1]);
  assert.deepEqual(ksData.systems[0].video, { src: 'assets/concord2-tour.mp4', vtt: 'assets/concord2-tour.vtt', poster: 'assets/console-concord2-poster.jpg', w: 960, h: 540,
    alt: 'Opening frame of the Concord2 Terminal demo: one request, a whole feature (data model, pages, logic, security).', seconds: 131, label: 'Watch 2m demo', pill: 'Audio + CC',
    title: 'Concord2 Terminal demo, 131 seconds, with narration and English captions' });
  assert.deepEqual(Object.keys(ksData.systems[0]).sort(), ['agents', 'badge', 'credit', 'kind', 'link', 'meta', 'name', 'video'], 'the console JSON carries only what the visual-first screen draws');
  for (const rel of ['assets/concord2-tour.mp4', 'assets/concord2-tour.vtt', 'assets/console-concord2-poster.jpg']) {
    assert.ok(readFileSync(path.join(dir, 'dist', ...rel.split('/'))).equals(readFileSync(path.join(REPO, 'src', ...rel.split('/')))), `${rel} shipped byte-for-byte`);
  }
  assert.match(markup, new RegExp(`<a class="btn-line" href="${c.clubHub.url.replace(/[.]/g, '\\.')}" target="_blank" rel="noopener">Live Club Hub`));
  assert.match(run.stdout, /cold load \d+\.\d KB raw \(\d+ files, 0 exclusions\)/);
  const kb = +/cold load (\d+\.\d) KB raw/.exec(run.stdout)[1];
  assert.ok(kb <= 550, `cold load ${kb} KB`);
  // The eager poster is counted (zero exclusions): the build's own total includes its exact bytes.
  assert.ok(kb * 1024 >= readFileSync(path.join(REPO, 'src', 'assets', 'console-concord2-poster.jpg')).length, 'poster counted');
  // Shipped CSS and JS are the exact source bytes: no stripper, no minifier.
  const srcOf = (f) => readFileSync(path.join(REPO, 'src', f));
  for (const f of ['site.css', 'themes.css']) assert.ok(readFileSync(path.join(dir, 'dist', f)).equals(srcOf(f)), `${f} shipped modified`);
  assert.ok(readFileSync(path.join(dir, 'dist', 'app.js')).equals(Buffer.concat([srcOf('render.js'), Buffer.from('\n'), srcOf('app.js')])), 'app.js shipped modified');
  const proof = JSON.parse(readFileSync(path.join(dir, 'dist', 'proof.json'), 'utf8'));
  assert.equal(proof.commercialProducts[0].clubHubUrl, 'https://league-manage-production.up.railway.app/');
  assert.deepEqual(proof.commercialProducts[0].tour, { video: '/assets/leaguemanage-tour.mp4', captions: '/assets/leaguemanage-tour.vtt', seconds: 43 });
  assert.deepEqual(proof.employerProduct.tour, { video: '/assets/concord2-tour.mp4', captions: '/assets/concord2-tour.vtt', seconds: 131 });
  assert.deepEqual(scanText(readFileSync(path.join(dir, 'dist', 'assets', 'concord2-tour.vtt'), 'utf8')), []);
  // The captions are policy-scanned like every other text file in dist/.
  assert.deepEqual(scanText(readFileSync(path.join(dir, 'dist', 'assets', 'leaguemanage-tour.vtt'), 'utf8')), []);
});

// ---------- v3.3: no silent mutation of shipped CSS/JS, and full pre-write content validation ----------
test('CSS and JS ship byte-for-byte: comment-shaped template-literal lines, CSS data URLs and calc() tokens survive', () => {
  const dir = siteCopy('no-strip');
  const js = path.join(dir, 'src', 'app.js'), css = path.join(dir, 'src', 'site.css');
  // The exact shapes the old regex stripper mangled: a multiline template literal with comment-like and indented lines,
  // a quoted SVG data URL containing a CSS comment, and a calc() whose tokens a comment separates.
  const jsProbe = '\nwindow.__ksProbe = `line one\n  // not a comment\n    /* nor this */\n  indented`;\n';
  const cssProbe = '\n.ks-probe { background-image: url("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\'>/*keep*/</svg>"); width: calc(1/**/px + 2px); }\n';
  writeFileSync(js, readFileSync(js, 'utf8') + jsProbe);
  writeFileSync(css, readFileSync(css, 'utf8') + cssProbe);
  const run = runBuild(dir);
  assert.equal(run.status, 0, run.stderr);
  assert.ok(readFileSync(path.join(dir, 'dist', 'site.css')).equals(readFileSync(css)), 'site.css changed in dist/');
  const built = readFileSync(path.join(dir, 'dist', 'app.js'), 'utf8');
  assert.equal(built, readFileSync(path.join(dir, 'src', 'render.js'), 'utf8') + '\n' + readFileSync(js, 'utf8'));
  assert.ok(built.includes(jsProbe) && readFileSync(path.join(dir, 'dist', 'site.css'), 'utf8').includes(cssProbe));
  assert.match(run.stdout, /CSS\/JS shipped unmodified · node --check PASS/);
});

test('build.mjs fails on a JS syntax error in the shipped bundle and removes dist/', () => {
  const dir = siteCopy('js-syntax');
  // render.js is evaluated first by build.mjs, so break app.js only: valid enough to load as text, invalid to parse.
  writeFileSync(path.join(dir, 'src', 'app.js'), readFileSync(path.join(dir, 'src', 'app.js'), 'utf8') + '\nconst = ;\n');
  const run = runBuild(dir);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /dist\/app\.js fails node --check/);
  assert.equal(existsSync(path.join(dir, 'dist')), false);
});

test('content rules: JPEG SOI+EOI, PNG signature, WOFF2, and a size cap checked from lstat before any read', () => {
  const site = path.join(root, 'content-site');
  const src = path.join(site, 'src'), dist = path.join(site, 'dist');
  const put = (rel, bytes) => { const f = path.join(src, ...rel.split('/')); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, bytes); };
  const soi = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), eoi = Buffer.from([0xFF, 0xD9]);
  const png = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13]);
  put('assets/proof-ok.jpg', Buffer.concat([soi, Buffer.alloc(32), eoi]));
  put('assets/proof-magic.jpg', Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(32), eoi]));
  put('assets/proof-truncated.jpg', Buffer.concat([soi, Buffer.alloc(32)]));
  put('assets/proof-huge.jpg', Buffer.concat([soi, Buffer.alloc(200 * 1024), eoi]));
  put('assets/og-ok.png', png);
  put('assets/og-bad.png', Buffer.concat([soi, Buffer.alloc(8), eoi]));
  put('assets/fonts/x.woff2', Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(60)]));
  put('assets/fonts/y.woff2', Buffer.concat([Buffer.from('wOFF'), Buffer.alloc(60)]));
  const img = { srcDir: src, distDir: dist, prefix: 'assets/', extensions: ['.jpg', '.png'] };
  const fonts = { srcDir: src, distDir: dist, prefix: 'assets/fonts/', extensions: ['.woff2'] };
  assert.equal(resolveAsset('assets/proof-ok.jpg', img).bytes.length, 38);
  assert.equal(resolveAsset('assets/og-ok.png', img).bytes.length, png.length);
  assert.equal(resolveAsset('assets/fonts/x.woff2', fonts).bytes.length, 64);
  assert.throws(() => resolveAsset('assets/proof-magic.jpg', img), /unsafe asset path \(content does not match its extension\)/);
  assert.throws(() => resolveAsset('assets/proof-truncated.jpg', img), /unsafe asset path \(content does not match its extension\)/);
  assert.throws(() => resolveAsset('assets/proof-huge.jpg', img), /unsafe asset path \(over the 81920-byte cap\)/);
  assert.throws(() => resolveAsset('assets/og-bad.png', img), /unsafe asset path \(content does not match its extension\)/);
  assert.throws(() => resolveAsset('assets/fonts/y.woff2', fonts), /unsafe asset path \(content does not match its extension\)/);
  assert.deepEqual(Object.keys(CONTENT_RULES).sort(), ['.css', '.html', '.jpeg', '.jpg', '.js', '.json', '.md', '.mp4', '.pdf', '.png', '.svg', '.txt', '.vtt', '.webp', '.woff2']);
  // Hosted kit text files: UTF-8 only, capped.
  for (const ext of ['.html', '.css', '.js', '.json', '.md']) assert.equal(CONTENT_RULES[ext].maxBytes, 128 * 1024);
  assert.equal(CONTENT_RULES['.svg'].maxBytes, 16 * 1024);
  assert.equal(CONTENT_RULES['.html'].sniff(Buffer.from([0xff, 0xfe, 0x00])), false);
  assert.equal(CONTENT_RULES['.mp4'].maxBytes, 4 * 1024 * 1024);
  assert.equal(CONTENT_RULES['.vtt'].maxBytes, 64 * 1024);
  assert.equal(CONTENT_RULES['.pdf'].maxBytes, 120000);
  assert.equal(existsSync(dist), false);
});

test('build.mjs rejects a fake, truncated or oversized proof-*.jpg, a bad rig/portrait JPEG, OG PNG or font before dist/ is touched', () => {
  const original = JSON.parse(readFileSync(path.join(REPO, 'data', 'profile.public.json'), 'utf8'));
  const proofRel = original.projects.find((p) => p.proof).proof.src;
  const real = readFileSync(path.join(REPO, 'src', ...proofRel.split('/')));
  const soi = real.subarray(0, 4), eoi = Buffer.from([0xFF, 0xD9]);
  const cases = [
    ['proof-fake', proofRel, Buffer.concat([Buffer.from('<html>not a jpeg</html>'), eoi]), /unsafe asset path \(content does not match its extension\)/],
    ['proof-truncated', proofRel, real.subarray(0, real.length - 2), /unsafe asset path \(content does not match its extension\)/],
    ['proof-oversized', proofRel, Buffer.concat([soi, Buffer.alloc(90 * 1024), eoi]), /unsafe asset path \(over the 81920-byte cap\)/],
    ['commercial-fake', original.commercial[0].proof.src, Buffer.from('GIF89a....'), /unsafe asset path \(content does not match its extension\)/],
    ['rig-fake', original.lab.image.src, Buffer.from('not a jpeg'), /unsafe asset path \(content does not match its extension\)/],
    ['portrait-oversized', original.aboutPortrait.src, Buffer.concat([soi, Buffer.alloc(100 * 1024), eoi]), /unsafe asset path \(over the 81920-byte cap\)/],
    ['og-fake', 'assets/og-card.png', Buffer.concat([soi, Buffer.alloc(16), eoi]), /unsafe asset path \(content does not match its extension\)/],
    ['font-fake', 'assets/fonts/public-sans-latin-400-normal.woff2', Buffer.from('<svg/>'), /unsafe asset path \(content does not match its extension\)/],
  ];
  for (const [name, rel, bytes, expected] of cases) {
    const dir = siteCopy(name);
    writeFileSync(path.join(dir, 'src', ...rel.split('/')), bytes);
    const run = runBuild(dir);
    assert.equal(run.status, 1, name);
    assert.match(run.stderr, expected, name);
    assert.match(run.stderr, /stopped before writing anything/, name);
    assert.ok(run.untouched, `${name}: dist/ was touched`);
    assert.equal(existsSync(path.join(dir, 'dist', 'assets')), false, name);
  }
});

test('a tampered source PDF with a re-issued receipt still fails full pre-write inspection before dist/ is touched', () => {
  const original = JSON.parse(readFileSync(path.join(REPO, 'data', 'profile.public.json'), 'utf8'));
  const pdfRel = original.resumePdf.path.slice(1);
  const realPdf = readFileSync(path.join(REPO, 'src', ...pdfRel.split('/')));
  // The attacker controls both the PDF bytes and the digests, so only the content inspection can stop these.
  const cases = [
    ['pdf-swapped', makePdf({ lines: ['Kelly Seale', 'A different brief'] }), /missing PDF text anchor/],
    ['pdf-hidden-link', makePdf({ lines: original.resumePdf.pageAnchors[0], link: 'https://example.com/private' }), /unapproved PDF link target/],
    ['pdf-oversized', Buffer.concat([realPdf, Buffer.from('%' + 'x'.repeat(40000) + '\n')]), /unsafe asset path \(over the 120000-byte cap\)/],
    ['pdf-signature', Buffer.concat([Buffer.from('<html>'), realPdf]), /unsafe asset path \(content does not match its extension\)/],
  ];
  for (const [name, bytes, expected] of cases) {
    const dir = siteCopy(name);
    writeFileSync(path.join(dir, 'src', ...pdfRel.split('/')), bytes);
    reissue(dir, { ...original, resumePdf: { ...original.resumePdf, sha256: createHash('sha256').update(bytes).digest('hex') } });
    if (name === 'pdf-oversized') {
      assert.throws(() => verifyReceipt(dir), /exceeds the 120000-byte cap/, 'standalone verifyReceipt must reject oversized PDFs before reading');
    } else {
      assert.doesNotThrow(() => verifyReceipt(dir), `${name}: receipt should match the tampered bytes`);
    }
    const run = runBuild(dir);
    assert.equal(run.status, 1, name);
    assert.match(run.stderr, expected, name);
    assert.match(run.stderr, /stopped before writing anything/, name);
    assert.ok(run.untouched, `${name}: dist/ was touched`);
  }
});

test('an oversized source PDF fails the pre-read size cap BEFORE receipt hashing runs', () => {
  const original = JSON.parse(readFileSync(path.join(REPO, 'data', 'profile.public.json'), 'utf8'));
  const pdfRel = original.resumePdf.path.slice(1);
  const dir = siteCopy('pdf-oversized-order');
  // Deliberately do NOT re-issue the receipt: if verifyReceipt ran before resolveApprovedPdf,
  // build.mjs would read the whole oversized file and fail with a SHA-256 mismatch instead of the pre-read cap.
  writeFileSync(path.join(dir, 'src', ...pdfRel.split('/')), Buffer.alloc(130000, 0x25));
  const run = runBuild(dir);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /unsafe asset path \(over the 120000-byte cap\)/);
  assert.doesNotMatch(run.stderr, /pdfSha256 does not match/);
  assert.match(run.stderr, /stopped before writing anything/);
  assert.ok(run.untouched, 'dist/ was touched');
});

test('swapping employerProduct.video.poster to another console-*.jpg fails the exact allowlist before dist/ is touched', () => {
  const original = JSON.parse(readFileSync(path.join(REPO, 'data', 'profile.public.json'), 'utf8'));
  const dir = siteCopy('concord-poster-swap');
  reissue(dir, { ...original, employerProduct: { ...original.employerProduct, video: { ...original.employerProduct.video, poster: 'assets/console-ai-quota.jpg' } } });
  const run = runBuild(dir);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /unsafe asset path \(not on the explicit allowlist\)/);
  assert.match(run.stderr, /stopped before writing anything/);
  assert.ok(run.untouched, 'dist/ was touched');
});

// ---------- claims gate (scripts/lib/claims.mjs) and strict hero-copy projection (scripts/lib/site-copy.mjs) ----------
const srcJson = (rel) => JSON.parse(readFileSync(path.join(REPO, 'src', ...rel.split('/')), 'utf8'));
const claimSources = () => ({ crossProviderReview: srcJson('notes/cross-provider-review.json'), crewRunLength: srcJson('notes/crew-run-length.json'), buildTrace: srcJson('lab/build-trace.json'),
  lathe: srcJson('work/lathe.json'), lintel: srcJson('work/lintel.json'), leaguemanage: srcJson('work/leaguemanage.json'), sinceYear: 1994, toYear: 2026 });

test('claims are derived from the specs with units and denominators, and cross-checked against themselves', () => {
  const c = deriveClaims(claimSources());
  assert.equal(c['cpr.pct'], '48.7%');
  assert.equal(c['cpr.ratio'], '485 of 996');
  assert.equal(c['cpr.runs'], '922 runs');
  assert.equal(c['cpr.commit'], '64084a3');
  assert.equal(c['crl.total'], '17,921');
  assert.equal(c['crl.slowRate'], '24.0% of runs at 60 minutes or more (6 of 25)');
  assert.equal(c['crl.budget'], '25-minute');
  assert.equal(c['trace.spans'], '62-span');
  assert.equal(c['lathe.pairs'], '2,024 contrast pairs');
  assert.equal(c['lathe.worlds'], '8 worlds');
  assert.equal(c['lintel.padding'], '8 bytes');
  assert.equal(c['lintel.dotnet'], '.NET 10');
  assert.equal(c['lm.gate'], '0.85 confidence');
  assert.equal(c['lm.mcp'], '24-tool MCP server');
  // A source that disagrees with itself fails: a bar whose printed percentage does not match its own counts, a swapped ratio,
  // a run-length total the lead never states, and a Lathe pair count stated two different ways.
  const tamper = (key, fn) => { const s = claimSources(); fn(s[key]); return () => deriveClaims(s); };
  const doneRow = (spec) => spec.sections.flatMap((x) => x.blocks).filter((b) => b.type === 'bars').flatMap((b) => b.rows).find((r) => r.label === 'Builder recorded done');
  assert.throws(tamper('crossProviderReview', (s) => { doneRow(s).value = 47.1; }), /prints 47\.1% but 485 of 996 is 48\.7%/);
  assert.throws(tamper('crossProviderReview', (s) => { doneRow(s).detail = '996 of 485 reviews'; }), /cross-provider-review/);
  assert.throws(tamper('crewRunLength', (s) => { s.sections.flatMap((x) => x.blocks).find((b) => b.type === 'bars').rows[0].detail = '8,654 of 9,950 runs'; }), /crew-run-length/);
  assert.throws(tamper('lathe', (s) => { s.description = s.description.replace('2,024 contrast pairs', '2,025 contrast pairs'); }), /lathe expected exactly one value/);
  assert.throws(tamper('buildTrace', (s) => { s.spans = []; }), /no spans/);
});

test('claim copy cannot type, swap or re-unit a figure: only {ns.key} placeholders derived from the source pass', () => {
  const c = deriveClaims(claimSources());
  const cpr = { ns: ['cpr'] };
  assert.equal(fillClaims('{cpr.ratio} reviews on done runs.', c, 't', cpr), '485 of 996 reviews on done runs.');
  assert.equal(fillClaims('{cpr.pct} fail', c, 't', cpr), '48.7% fail');
  for (const [bad, re] of [['996 of 485 reviews', /types the figure "996"/], ['48.7 reviews', /types the figure "48\.7"/], ['48.7% fail', /types the figure "48\.7%?"/],
    ['{cpr.pct} of 996', /types the figure "996"/], ['under 5m', /types the figure "5"/], ['Open the 62-span build trace', /types the figure "62"/],
    ['{cpr.nope} fail', /unknown claim \{cpr\.nope\}/]]) assert.throws(() => fillClaims(bad, c, 'site.stats[0].note', cpr), re, bad);
  assert.equal(fillClaims('Concord2 Terminal on WebView2', c, 't'), 'Concord2 Terminal on WebView2', 'digits inside product names are not figures');
});

test('every malformed or unresolved brace fails; {figure} and {monthYear} pass only where explicitly allowed', () => {
  const c = deriveClaims(claimSources());
  const cpr = { ns: ['cpr'] };
  for (const [bad, re] of [['{cpr.bad_key} fail', /malformed placeholder \{cpr\.bad_key\}/], ['{ cpr.pct } fail', /malformed placeholder/], ['{cpr.} fail', /malformed placeholder/],
    ['{cpr.pct.x}', /malformed placeholder/], ['{CPR.pct}', /malformed placeholder/], ['{}', /malformed placeholder/], ['{cpr.pct fail', /unbalanced or unresolved brace/],
    ['cpr.pct} fail', /unbalanced or unresolved brace/], ['{{cpr.pct}}', /unbalanced or unresolved brace/], ['{figure}+ downloads', /malformed placeholder \{figure\}/],
    ['{monthYear}', /malformed placeholder \{monthYear\}/], ['a\u0000cpr.pct\u0000', /plain string/]]) assert.throws(() => fillClaims(bad, c, 'w', cpr), re, bad);
  const meter = { allow: ['figure', 'monthYear'] };
  assert.equal(fillClaims('{figure}+', c, 'w', meter), '{figure}+');
  assert.equal(fillClaims('Mendix reported, {monthYear}.', c, 'w', meter), 'Mendix reported, {monthYear}.');
  assert.throws(() => fillClaims('{figure} and {cpr.pct}', c, 'w', meter), /may not use \{cpr\.pct\}; allowed namespaces: none/);
  assert.throws(() => fillClaims('{figure}2', c, 'w', meter), /types the figure "2"/);
});

test('each field may only quote the source it links: namespaces are bound per meter, card, proof link, spinout and product', () => {
  const c = deriveClaims(claimSources());
  assert.throws(() => fillClaims('{crl.total} runs', c, 'w', { ns: ['cpr'] }), /may not use \{crl\.total\}; allowed namespaces: cpr/);
  assert.throws(() => fillClaims('{cpr.pct}', c, 'w'), /allowed namespaces: none/);
  // Bucket rates are whole phrases: the rate, its own bucket and (for the long bucket) its count travel together.
  assert.equal(c['crl.fastRate'], '87.0% of under-5-minute runs done');
  assert.equal(c['crl.fastRateShort'], '87% of under-5m runs done');
  assert.equal(c['crl.slowRateShort'], '24% of 60m-or-more runs');
  for (const k of ['crl.fastPct', 'crl.slowPct', 'crl.overLabel', 'crl.underLabel', 'crl.slowRatio']) assert.equal(c[k], undefined, `${k} must not exist on its own`);
  const site0 = JSON.parse(readFileSync(path.join(REPO, 'data', 'profile.public.json'), 'utf8'));
  const data = () => structuredClone({ site: site0.site, commercial: site0.commercial });
  // The committed copy fills cleanly, and the rendered phrases carry their full cutoffs.
  const ok = data(); fillSiteClaims(ok, c);
  assert.equal(ok.site.stats[0].note, '485 of 996 reviews on done runs.');
  assert.equal(ok.site.stats[1].note, '87% of under-5m runs done, 24% of 60m-or-more runs.');
  assert.equal(ok.site.stats[2].value, '{figure}+', 'the Concord2 meter keeps its build-time placeholder for the metric step');
  assert.equal(ok.site.notes.cards[1].figureNote, 'recorded agent runs: 87.0% of under-5-minute runs done, 24.0% of runs at 60 minutes or more (6 of 25)');
  const bad = [
    ['byline types a figure', (d) => { d.site.byline = 'Architect with 20 years'; }, /site\.byline types the figure "20"/],
    ['byline contains a placeholder', (d) => { d.site.byline = '{{headline}}'; }, /site\.byline has a malformed placeholder/],
    ['meter quotes the other note', (d) => { d.site.stats[0].note = '{crl.total} reviews on done runs.'; }, /site\.stats\[0\]\.note may not use \{crl\.total\}; allowed namespaces: cpr/],
    ['meter relinked to the other note', (d) => { d.site.stats[0].href = '/notes/crew-run-length/'; }, /site\.stats\[0\] links its source but quotes none of its \{crl\.\*\} claims/],
    ['meter linked nowhere with claims', (d) => { d.site.stats[0].href = '/notes/nope/'; }, /not a field note with claims/],
    ['Concord2 label takes a build placeholder', (d) => { d.site.stats[2].label = '{figure} downloads'; }, /site\.stats\[2\]\.label has a malformed placeholder \{figure\}/],
    ['spinout link label quotes a claim', (d) => { d.site.spinouts.items[0].links[0].label = 'Case study ({lathe.pairs})'; }, /site\.spinouts\.items\[0\]\.links\[0\]\.label may not use \{lathe\.pairs\}; allowed namespaces: none/],
    ['spinout link label types a figure', (d) => { d.site.spinouts.items[1].links[0].label = 'Case study, 8 bytes'; }, /links\[0\]\.label types the figure "8"/],
    ['Concord2 meter quotes a note', (d) => { d.site.stats[2].note = '{cpr.pct}'; }, /site\.stats\[2\]\.note may not use \{cpr\.pct\}; allowed namespaces: none/],
    ['proof link relinked', (d) => { d.site.heroProofLink.href = '/notes/crew-run-length/'; }, /site\.heroProofLink\.label may not use \{cpr\.pct\}; allowed namespaces: crl/],
    ['card quotes the other note', (d) => { d.site.notes.cards[0].figureNote = '{crl.slowRate}'; }, /site\.notes\.cards\[0\]\.figureNote may not use \{crl\.slowRate\}/],
    ['card slugs swapped', (d) => { [d.site.notes.cards[0].slug, d.site.notes.cards[1].slug] = [d.site.notes.cards[1].slug, d.site.notes.cards[0].slug]; }, /site\.notes\.cards\[0\]\.figure links its source but quotes none of its \{crl\.\*\} claims/],
    ['trace button relinked', (d) => { d.site.notes.trace.href = '/notes/crew-run-length/'; }, /site\.notes\.trace must link \/lab\/build-trace\//],
    ['spinout quotes another case', (d) => { d.site.spinouts.items[0].body = '{lintel.padding}'; }, /site\.spinouts\.items\[0\]\.body may not use \{lintel\.padding\}; allowed namespaces: lathe/],
    ['spinout loses its case link', (d) => { d.site.spinouts.items[1].links = [{ label: 'Showcase', url: '/kits/lathe/' }]; }, /site\.spinouts\.items\[1\] must link exactly one case study with claims/],
    ['title quotes a claim', (d) => { d.site.notes.title = 'Notes ({cpr.pct})'; }, /site\.notes\.title may not use \{cpr\.pct\}; allowed namespaces: none/],
    ['product quotes a note', (d) => { d.commercial[0].summary = '{cpr.pct} of scans'; }, /commercial\.league-manage\.summary may not use \{cpr\.pct\}; allowed namespaces: lm/],
    ['bio quotes a note', (d) => { d.site.bio.full = '{crl.total} runs'; }, /site\.bio\.full may not use \{crl\.total\}; allowed namespaces: career/],
  ];
  for (const [why, fn, re] of bad) { const d = data(); fn(d); assert.throws(() => fillSiteClaims(d, c), re, why); }
});

test('build.mjs stops before dist/ when claim copy types a figure or a claim source is tampered', () => {
  const profile = JSON.parse(readFileSync(path.join(REPO, 'data', 'profile.public.json'), 'utf8'));
  const swapped = siteCopy('claims-swapped');
  const p1 = structuredClone(profile);
  p1.site.stats[0].note = '996 of 485 reviews on done runs.';
  reissue(swapped, p1);
  let run = runBuild(swapped);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /site\.stats\[0\]\.note types the figure "996"/);
  assert.ok(run.untouched, 'dist/ was touched');
  const unit = siteCopy('claims-unit');
  const p2 = structuredClone(profile);
  p2.site.notes.cards[0].figureNote = '48.7 reviews';
  reissue(unit, p2);
  run = runBuild(unit);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /site\.notes\.cards\[0\]\.figureNote types the figure "48\.7"/);
  assert.ok(run.untouched, 'dist/ was touched');
  const typo = siteCopy('claims-typo');
  const p3 = structuredClone(profile);
  p3.site.stats[0].value = '{cpr.bad_key} fail';
  reissue(typo, p3);
  run = runBuild(typo);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /site\.stats\[0\]\.value has a malformed placeholder \{cpr\.bad_key\}/);
  assert.ok(run.untouched, 'dist/ was touched');
  const crossed = siteCopy('claims-crossed');
  const p4 = structuredClone(profile);
  p4.site.stats[1].note = '{cpr.ratio} runs';
  reissue(crossed, p4);
  run = runBuild(crossed);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /site\.stats\[1\]\.note may not use \{cpr\.ratio\}; allowed namespaces: crl/);
  assert.ok(run.untouched, 'dist/ was touched');
  const spec = siteCopy('claims-spec');
  const lm = path.join(spec, 'src', 'work', 'leaguemanage.json');
  writeFileSync(lm, readFileSync(lm, 'utf8').replace('24 MCP tools', '25 MCP tools').replace(/confidence is at least 0\.85/, 'confidence is at least 0.85 or 0.9 confidence is at least 0.9'));
  run = runBuild(spec);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /claims: leaguemanage expected exactly one value/);
  assert.ok(run.untouched, 'dist/ was touched');
});

test('hero copy projection keeps only approved keys at every nesting level and rejects any unknown key', () => {
  const site = JSON.parse(readFileSync(path.join(REPO, 'data', 'site-copy.json'), 'utf8')).site;
  const clean = projectHeroCopy(site);
  // The committed public snapshot carries exactly the projection: nothing extra at any level.
  const pub = JSON.parse(readFileSync(path.join(REPO, 'data', 'profile.public.json'), 'utf8')).site;
  assert.deepEqual({ byline: pub.byline, stats: pub.stats, bio: pub.bio, heroProofLink: pub.heroProofLink, notes: pub.notes, spinouts: pub.spinouts }, clean);
  assert.deepEqual(projectHeroCopy(pub), clean, 'the public snapshot re-projects to itself');
  const { byline, ...withoutByline } = site;
  assert.equal(clean.byline, byline);
  assert.throws(() => projectHeroCopy(withoutByline), /site\.byline must be a string/);
  assert.throws(() => projectHeroCopy({ ...site, byline: 42 }), /site\.byline must be a string/);
  const inject = [
    ['heroProofLink', (s) => { s.heroProofLink.secret = 'x'; }],
    ['notes', (s) => { s.notes.secret = 'x'; }],
    ['notes.trace', (s) => { s.notes.trace.secret = 'x'; }],
    ['notes.cards[1]', (s) => { s.notes.cards[1].secret = 'x'; }],
    ['notes.tools[0]', (s) => { s.notes.tools[0].secret = 'x'; }],
    ['spinouts', (s) => { s.spinouts.secret = 'x'; }],
    ['spinouts.items[0]', (s) => { s.spinouts.items[0].secret = 'x'; }],
    ['spinouts.items[1].links[0]', (s) => { s.spinouts.items[1].links[0].secret = 'x'; }],
    ['stats[2]', (s) => { s.stats[2].secret = 'x'; }],
    ['bio', (s) => { s.bio.secret = 'x'; }],
  ];
  for (const [where, fn] of inject) {
    const s = structuredClone(site); fn(s);
    assert.throws(() => projectHeroCopy(s), new RegExp(`site\\.${where.replace(/[.[\]]/g, (m) => "\\" + m)} has unapproved key "secret"`), where);
  }
  // A nested object where a string belongs is not a way around the allowlist either.
  const nested = structuredClone(site); nested.notes.cards[0].summary = { text: 'x', secret: 'y' };
  assert.throws(() => projectHeroCopy(nested), /site\.notes\.cards\[0\]\.summary must be a string/);
  const tagObj = structuredClone(site); tagObj.spinouts.items[0].tags = [{ secret: 'x' }];
  assert.throws(() => projectHeroCopy(tagObj), /tags\[0\] must be a string/);
});

test.after(() => rmSync(root, { recursive: true, force: true }));

