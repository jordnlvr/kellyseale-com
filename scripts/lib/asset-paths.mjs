// Snapshot asset paths are untrusted until proven safe. Every check runs before build.mjs touches dist/.
import { lstatSync, realpathSync } from 'node:fs';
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
