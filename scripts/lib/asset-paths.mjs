// Snapshot asset paths are untrusted until proven safe. Every check runs before build.mjs touches dist/.
// Each file is size-checked from lstat before a single byte is read, then read once through an fd whose fstat must
// match, then signature-checked. build.mjs writes exactly these validated bytes, so nothing unchecked reaches dist/.
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

// Relative POSIX only: no leading slash, no backslash, no "." or ".." segment, no query, fragment, colon or null byte.
const SAFE_RELATIVE = /^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

function contained(base, target) {
  return target.startsWith(base + path.sep);
}

const KB = 1024;
const startsWith = (b, sig) => b.length >= sig.length && b.subarray(0, sig.length).equals(Buffer.from(sig));
const utf8Text = (b) => { if (b.includes(0)) return false; try { new TextDecoder('utf-8', { fatal: true }).decode(b); return true; } catch { return false; } };
/** Per-extension byte cap (checked before any read) and content signature (checked on the bytes that ship). */
export const CONTENT_RULES = {
  // JPEG: SOI marker FF D8 FF at the start and EOI marker FF D9 as the final two bytes.
  '.jpg': { maxBytes: 80 * KB, sniff: (b) => startsWith(b, [0xFF, 0xD8, 0xFF]) && b[b.length - 2] === 0xFF && b[b.length - 1] === 0xD9 },
  '.png': { maxBytes: 256 * KB, sniff: (b) => startsWith(b, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) },
  '.webp': { maxBytes: 80 * KB, sniff: (b) => b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  '.mp4': { maxBytes: 4 * KB * KB, sniff: (b) => b.length > 12 && b.subarray(4, 8).toString('latin1') === 'ftyp' },
  '.vtt': { maxBytes: 64 * KB, sniff: (b) => utf8Text(b) && /^(\uFEFF)?WEBVTT(\s|$)/.test(b.subarray(0, 16).toString('utf8')) },
  '.pdf': { maxBytes: 120000, sniff: (b) => startsWith(b, [0x25, 0x50, 0x44, 0x46, 0x2D]) },
  '.woff2': { maxBytes: 64 * KB, sniff: (b) => b.length > 48 && b.subarray(0, 4).toString('latin1') === 'wOF2' },
  '.txt': { maxBytes: 16 * KB, sniff: utf8Text },
  // Hosted kit showcases (/kits/<name>/): plain UTF-8 text, still policy-scanned in dist/ like every page.
  '.html': { maxBytes: 128 * KB, sniff: utf8Text },
  '.css': { maxBytes: 128 * KB, sniff: utf8Text },
  '.js': { maxBytes: 128 * KB, sniff: utf8Text },
  '.json': { maxBytes: 128 * KB, sniff: utf8Text },
  '.md': { maxBytes: 128 * KB, sniff: utf8Text },
  '.svg': { maxBytes: 16 * KB, sniff: utf8Text },
};
CONTENT_RULES['.jpeg'] = CONTENT_RULES['.jpg'];

/**
 * Resolve one snapshot asset to source and destination paths, or throw.
 * rel: relative POSIX path such as "assets/rig.jpg". prefix: required leading directory ("assets/").
 * extensions: allowed lowercase extensions. allowlist: optional exact set of permitted rel paths.
 * maxBytes: optional per-file cap that replaces the extension cap (only resolveMedia passes one, for an allowlisted path).
 */
export function resolveAsset(rel, { srcDir, distDir, prefix, extensions, allowlist, maxBytes }) {
  const fail = (why) => { throw new Error(`unsafe asset path (${why})`); };
  if (typeof rel !== 'string' || !rel || rel.length > 200) fail('not a short string');
  if (!SAFE_RELATIVE.test(rel) || rel.split('/').some((seg) => seg === '.' || seg === '..')) fail('not a safe relative POSIX path');
  if (!rel.startsWith(prefix)) fail(`outside ${prefix}`);
  if (!extensions.includes(path.posix.extname(rel).toLowerCase())) fail('extension not allowed');
  if (allowlist && !allowlist.includes(rel)) fail('not on the explicit allowlist');

  const srcBase = path.resolve(srcDir);
  const distBase = path.resolve(distDir);
  const src = path.resolve(srcBase, ...rel.split('/'));
  const dest = path.resolve(distBase, ...rel.split('/'));
  if (!contained(srcBase, src) || !contained(distBase, dest)) fail('escapes src/ or dist/');

  let info;
  try { info = lstatSync(src); } catch { fail('source missing'); }
  if (!info.isFile()) fail('source is not a regular file');
  // A symlinked parent directory would pass lstat on the leaf, so compare canonical paths too.
  let realSrc, realBase;
  try { realSrc = realpathSync.native(src); realBase = realpathSync.native(srcBase); } catch { fail('source unresolvable'); }
  if (!contained(realBase, realSrc) || path.relative(realBase, realSrc) !== path.relative(srcBase, src)) fail('source resolves through a link');

  const rule = CONTENT_RULES[path.posix.extname(rel).toLowerCase()];
  if (!rule) fail('no content rule for this extension');
  const cap = Number.isInteger(maxBytes) && maxBytes > 0 ? maxBytes : rule.maxBytes;
  if (info.size > cap) fail(`over the ${cap}-byte cap`);
  let bytes;
  const fd = openSync(src, 'r');
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size !== info.size) fail('source changed during checks');
    bytes = readFileSync(fd);
  } finally { closeSync(fd); }
  if (bytes.length > cap) fail(`over the ${cap}-byte cap`);
  if (!rule.sniff(bytes)) fail('content does not match its extension');
  return { rel, src, dest, bytes };
}

/** Site path "/assets/resume/x.pdf" -> validated asset under the assets/resume/ allowlist. */
export function resolveApprovedPdf(sitePath, { srcDir, distDir, allowedSitePaths }) {
  if (typeof sitePath !== 'string' || !sitePath.startsWith('/') || sitePath.startsWith('//')) throw new Error('unsafe asset path (PDF must be a site path)');
  if (!Array.isArray(allowedSitePaths) || !allowedSitePaths.includes(sitePath)) throw new Error('unsafe asset path (PDF not on the explicit allowlist)');
  return resolveAsset(sitePath.slice(1), {
    srcDir, distDir, prefix: 'assets/resume/', extensions: ['.pdf'],
    allowlist: allowedSitePaths.map((p) => p.slice(1)),
  });
}

// On-click media: the voiced tours and their captions by exact path, console screenshots (and the Concord2 demo poster)
// only as assets/console-*.jpg. None of these load with the page; each passes the same containment, pre-read size cap
// and signature checks. The 131-second Concord2 demo is the one file allowed past the 4 MiB MP4 cap, by exact path.
export const MEDIA_ALLOWLIST = ['assets/leaguemanage-tour.mp4', 'assets/leaguemanage-tour.vtt', 'assets/concord2-tour.mp4', 'assets/concord2-tour.vtt'];
export const MEDIA_CAPS = Object.freeze({ 'assets/concord2-tour.mp4': 14_000_000, 'assets/concord2-tour.vtt': 64_000 });

/** One on-click media file -> validated { rel, src, dest, bytes }, or throw "unsafe asset path (...)". */
export function resolveMedia(rel, { srcDir, distDir, allowlist = MEDIA_ALLOWLIST }) {
  const consoleShot = typeof rel === 'string' && rel.startsWith('assets/console-') && rel.endsWith('.jpg');
  return resolveAsset(rel, consoleShot
    ? { srcDir, distDir, prefix: 'assets/console-', extensions: ['.jpg'] }
    : { srcDir, distDir, prefix: 'assets/', extensions: ['.mp4', '.vtt'], allowlist, maxBytes: Object.hasOwn(MEDIA_CAPS, rel) ? MEDIA_CAPS[rel] : undefined });
}
