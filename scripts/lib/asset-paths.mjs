// Snapshot asset paths are untrusted until proven safe. Every check runs before build.mjs touches dist/.
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

// Relative POSIX only: no leading slash, no backslash, no "." or ".." segment, no query, fragment, colon or null byte.
const SAFE_RELATIVE = /^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

function contained(base, target) {
  return target.startsWith(base + path.sep);
}

/**
 * Resolve one snapshot asset to source and destination paths, or throw.
 * rel: relative POSIX path such as "assets/rig.jpg". prefix: required leading directory ("assets/").
 * extensions: allowed lowercase extensions. allowlist: optional exact set of permitted rel paths.
 */
export function resolveAsset(rel, { srcDir, distDir, prefix, extensions, allowlist }) {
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
  return { rel, src, dest };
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

// On-click media: the voiced tour and its captions by exact path, console screenshots only as assets/console-*.jpg.
// None of these load with the page; each still passes the same containment checks, a size cap and a content sniff.
export const MEDIA_ALLOWLIST = ['assets/leaguemanage-tour.mp4', 'assets/leaguemanage-tour.vtt'];
const MEDIA_RULES = {
  '.mp4': { maxBytes: 8 * 1024 * 1024, sniff: (b) => b.length > 12 && b.subarray(4, 8).toString('latin1') === 'ftyp' },
  '.vtt': { maxBytes: 64 * 1024, sniff: (b) => /^(\uFEFF)?WEBVTT(\s|$)/.test(b.subarray(0, 16).toString('utf8')) },
  '.jpg': { maxBytes: 80 * 1024, sniff: (b) => b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF },
};

/** One on-click media file -> validated { rel, src, dest }, or throw "unsafe asset path (...)". */
export function resolveMedia(rel, { srcDir, distDir, allowlist = MEDIA_ALLOWLIST }) {
  const consoleShot = typeof rel === 'string' && rel.startsWith('assets/console-') && rel.endsWith('.jpg');
  const asset = resolveAsset(rel, consoleShot
    ? { srcDir, distDir, prefix: 'assets/console-', extensions: ['.jpg'] }
    : { srcDir, distDir, prefix: 'assets/', extensions: ['.mp4', '.vtt'], allowlist });
  const rule = MEDIA_RULES[path.posix.extname(rel).toLowerCase()];
  const bytes = readFileSync(asset.src);
  if (bytes.length > rule.maxBytes) throw new Error(`unsafe asset path (media over ${rule.maxBytes} bytes)`);
  if (!rule.sniff(bytes)) throw new Error('unsafe asset path (media content does not match its extension)');
  return asset;
}
