import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { formatHits, scanText, unlistedPdfFiles } from './policy.mjs';
import { verifyApprovedPdf } from './sync-facts.mjs';

const root = mkdtempSync(path.join(tmpdir(), 'ks-policy-'));
const allowedPath = '/assets/resume/brief.pdf';
const approvedLink = 'https://kellyseale.com/';
const allowedPdfPaths = [allowedPath];
const signature = 'Approved sample brief';

function makePdf({ lines = [signature], link, title, action, tagged } = {}) {
  const literal = (s) => s.replace(/[()\\]/g, '\\$&');
  const content = 'BT /F1 12 Tf 48 740 Td ' + lines.map((line) => '(' + literal(line) + ') Tj').join(' 0 -16 Td ') + ' ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R' + (tagged ? ' /MarkInfo << /Marked true >> /StructTreeRoot << /Type /StructTreeRoot /K << /Type /StructElem /S /L /A << /O /List /ListNumbering /Disc >> >> >>' : '') + ' >>',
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

test.after(() => rmSync(root, { recursive: true, force: true }));

