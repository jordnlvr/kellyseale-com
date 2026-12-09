import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { formatHits, loadLocalPolicy, normalizeText, scanText } from '../policy.mjs';

const inspector = fileURLToPath(new URL('./inspect-pdf.py', import.meta.url));
const squash = (s) => normalizeText(s).replace(/\s+/gu, ' ').trim();

function validLink(value) {
  if (typeof value !== 'string' || /\s/u.test(value)) return false;
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.href !== value) return false;
  return url.protocol === 'https:' || /^mailto:[^?]+@[^?]+$/i.test(value);
}

/**
 * Verify the exact bytes approved for publication. Approval fields: sha256,
 * maxBytes, pages, pageAnchors (one ordered array per page), allowedLinks,
 * and optional allowedMetadata (exact PDF info keys/values).
 * KS_PDF_PYTHON may point at a provisioned Python with both parsers.
 */
export function verifyApprovedPdf(pdfPath, approval, policyOptions = {}) {
  loadLocalPolicy();
  const file = path.basename(pdfPath);
  const block = (rule) => { throw new Error(file + ': ' + rule); };
  const { sha256, maxBytes, pages, pageAnchors, allowedLinks, allowedMetadata = {} } = approval ?? {};
  if (typeof sha256 !== 'string' || !/^[a-f\d]{64}$/i.test(sha256) ||
      !Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !Number.isInteger(pages) || pages < 1 ||
      !Array.isArray(pageAnchors) || pageAnchors.length !== pages ||
      pageAnchors.some((anchors) => !Array.isArray(anchors) || !anchors.length || anchors.some((a) => typeof a !== 'string' || !squash(a))) ||
      !Array.isArray(allowedLinks) || allowedLinks.some((link) => !validLink(link)) ||
      !allowedMetadata || typeof allowedMetadata !== 'object' || Array.isArray(allowedMetadata) ||
      Object.values(allowedMetadata).some((value) => typeof value !== 'string')) {
    block('invalid PDF approval');
  }

  let bytes;
  if (Buffer.isBuffer(policyOptions.bytes)) {
    bytes = policyOptions.bytes;
  } else {
    let info;
    try {
      info = lstatSync(pdfPath);
    } catch {
      block('missing or unreadable PDF');
    }
    if (!info.isFile() || info.size > maxBytes) block('PDF must be a regular file within its byte limit');
    try {
      const fd = openSync(pdfPath, 'r');
      try {
        bytes = readFileSync(fd);
      } finally {
        closeSync(fd);
      }
    } catch {
      block('missing or unreadable PDF');
    }
  }
  if (bytes.length > maxBytes || !bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) block('invalid PDF signature or byte limit');
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== sha256.toLowerCase()) block('PDF SHA-256 mismatch');

  const python = process.env.KS_PDF_PYTHON;
  const args = python ? [inspector] : ['run', '--offline', '--no-project', '--with', 'pypdf==7.3.1', '--with', 'pymupdf==2.2', 'python', inspector];
  const result = spawnSync(python || 'uv', args, { input: bytes, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 30000, windowsHide: true });
  if (result.error || result.status !== 0) block('dual PDF extractor unavailable or failed');
  let inspection;
  try {
    inspection = JSON.parse(result.stdout);
  } catch {
    block('invalid dual PDF extractor result');
  }
  if (inspection.blocked) block(inspection.blocked);

  const approvedLinks = new Set(allowedLinks);
  if (inspection.links.some((link) => !approvedLinks.has(link))) block('unapproved PDF link target [redacted]');
  for (const [key, value] of Object.entries(inspection.metadata)) {
    if (!Object.hasOwn(allowedMetadata, key) || allowedMetadata[key] !== value) block('unapproved PDF metadata [redacted]');
  }
  function checkText(text, label) {
    const hits = scanText(text, policyOptions);
    if (hits.length) block('PDF content blocked:\n' + formatHits(label, hits));
    const normalized = normalizeText(text);
    const targets = normalized.match(/(?:\b[a-z][a-z\d+.-]*:\/\/|\bmailto:|\bwww\.)[^\s<>"']+|[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi) || [];
    for (const target of targets) {
      const link = target.replace(/[.,;:!?)}\]]+$/, '');
      if (!approvedLinks.has(target) && !approvedLinks.has(link) && !approvedLinks.has('mailto:' + link)) {
        block(label + ': unapproved PDF URL or email [redacted]');
      }
    }
    const patterns = policyOptions.extraPatterns ?? [];
    if (patterns.some(({ regex }) => new RegExp(regex).test(normalized) || new RegExp(regex).test(squash(normalized)))) {
      block(label + ': PDF content blocked by a private pattern [redacted]');
    }
  }
  checkText([...Object.values(inspection.metadata), ...inspection.objects, ...inspection.links].join('\n'), 'PDF objects');
  for (const extractor of ['pypdf', 'PyMuPDF']) {
    const extracted = inspection.pages[extractor];
    if (!Array.isArray(extracted) || extracted.length !== pages) block(extractor + ': PDF page count mismatch');
    extracted.forEach((text, i) => {
      const label = extractor + ' page ' + (i + 1);
      const collapsed = squash(text);
      let offset = 0;
      for (const anchor of pageAnchors[i]) {
        const expected = squash(anchor);
        const index = collapsed.indexOf(expected, offset);
        if (index < 0) block(label + ': missing PDF text anchor');
        offset = index + expected.length;
      }
      checkText(text, label);
    });
    if (pages > 1) checkText(extracted.join('\n'), extractor + ' joined pages');
  }
  return { sha256: digest, pages, bytes: bytes.length };
}
