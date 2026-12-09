// Prepublish confidentiality receipt. sync-facts.mjs writes it on the workstation after the private resume
// rules and the local policy both pass with zero hits. build.mjs (local and CI) refuses to build unless it
// matches the exact committed bytes. It holds public hashes and flags only: no private terms, no paths.
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const RECEIPT_FILE = path.join('data', 'prepublish-receipt.json');
export const PROFILE_FILE = path.join('data', 'profile.public.json');
const MAX_PDF_BYTES = 120_000;
const KEYS = ['schemaVersion', 'snapshotYear', 'profileSha256', 'pdfSha256', 'pdfPublicPath', 'policyChecks'];
const CHECK_KEYS = ['privateTermsChecked', 'resumeQaChecked', 'hits'];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const pdfFile = (root, publicPath) => path.join(root, 'src', ...publicPath.slice(1).split('/'));

function readBoundedPdf(filePath, maxBytes, fail) {
  let info;
  try { info = lstatSync(filePath); } catch { fail('cannot read the approved PDF'); }
  if (!info.isFile() || info.isSymbolicLink()) fail('approved PDF must be a regular file');
  if (info.size > maxBytes) fail(`approved PDF exceeds the ${maxBytes}-byte cap`);
  let fd;
  try {
    fd = openSync(filePath, 'r');
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes) fail(`approved PDF exceeds the ${maxBytes}-byte cap`);
    return readFileSync(fd);
  } catch (e) {
    if (String(e.message || '').startsWith('prepublish receipt')) throw e;
    fail('cannot read the approved PDF');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Receipt JSON text for the given public bytes. Callers must only invoke this after a zero-hit private check. */
export function buildReceipt({ snapshotYear, profileBytes, pdfBytes, pdfPublicPath }) {
  return JSON.stringify({
    schemaVersion: 1,
    snapshotYear,
    profileSha256: sha256(profileBytes),
    pdfSha256: sha256(pdfBytes),
    pdfPublicPath,
    policyChecks: { privateTermsChecked: true, resumeQaChecked: true, hits: 0 },
  }, null, 2) + '\n';
}

/** Fail closed unless the committed receipt matches the live snapshot and PDF bytes under root. */
export function verifyReceipt(root, options = {}) {
  const fail = (why) => { throw new Error(`prepublish receipt ${why}. Re-run scripts/sync-facts.mjs on the workstation.`); };
  let receipt, profileBytes, profile;
  try { receipt = JSON.parse(readFileSync(path.join(root, RECEIPT_FILE), 'utf8')); } catch { fail('is missing or unreadable'); }
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) || JSON.stringify(Object.keys(receipt)) !== JSON.stringify(KEYS)) fail('has the wrong shape');
  const { schemaVersion, snapshotYear, profileSha256, pdfSha256, pdfPublicPath, policyChecks: pc } = receipt;
  if (schemaVersion !== 1 || !Number.isInteger(snapshotYear) || snapshotYear < 1000 || snapshotYear > 9999) fail('has the wrong schema or snapshot year');
  if (!pc || typeof pc !== 'object' || JSON.stringify(Object.keys(pc)) !== JSON.stringify(CHECK_KEYS) ||
      pc.privateTermsChecked !== true || pc.resumeQaChecked !== true || pc.hits !== 0) fail('does not record a zero-hit private check');
  if (![profileSha256, pdfSha256].every((h) => typeof h === 'string' && /^[a-f\d]{64}$/.test(h))) fail('has malformed digests');
  try { profileBytes = readFileSync(path.join(root, PROFILE_FILE)); profile = JSON.parse(profileBytes.toString('utf8')); } catch { fail('cannot read data/profile.public.json'); }
  if (sha256(profileBytes) !== profileSha256) fail('profileSha256 does not match data/profile.public.json');
  const resumePdf = profile.resumePdf;
  if (!resumePdf || typeof pdfPublicPath !== 'string' || pdfPublicPath !== resumePdf.path || !/^\/assets\/resume\/[A-Za-z0-9_-][A-Za-z0-9._-]*\.pdf$/.test(pdfPublicPath)) fail('pdfPublicPath does not match the snapshot');
  const maxBytes = Number.isSafeInteger(resumePdf.maxBytes) && resumePdf.maxBytes > 0 ? Math.min(resumePdf.maxBytes, MAX_PDF_BYTES) : MAX_PDF_BYTES;
  const pdfBytes = Buffer.isBuffer(options.pdfBytes) ? options.pdfBytes : readBoundedPdf(pdfFile(root, pdfPublicPath), maxBytes, fail);
  if (pdfBytes.length > maxBytes) fail(`approved PDF exceeds the ${maxBytes}-byte cap`);
  if (sha256(pdfBytes) !== pdfSha256 || resumePdf.sha256 !== pdfSha256) fail('pdfSha256 does not match the approved PDF');
  return receipt;
}
