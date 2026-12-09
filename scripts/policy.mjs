// Public policy shared by sync-facts.mjs and build.mjs.
import { closeSync, openSync, readFileSync, readSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = new URL('https://kellyseale.com/');

export function loadLocalPolicy() {
  const configured = process.env.KS_POLICY_JSON;
  const file = configured ?? path.join(ROOT, '.policy.local.json');
  const label = configured === undefined ? '.policy.local.json' : 'KS_POLICY_JSON';
  let source;
  try {
    source = readFileSync(file, 'utf8');
  } catch (error) {
    if (configured === undefined && error.code === 'ENOENT') return { forbidden_terms: [], banned_phrases: [] };
    throw new Error('Cannot read public policy from ' + label + ' (' + (error.code || 'read failed') + ').');
  }
  let policy;
  try {
    policy = JSON.parse(source);
  } catch {
    throw new Error('Malformed JSON in public policy ' + label + '.');
  }
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) throw new Error('Invalid public policy object in ' + label + '.');
  for (const key of ['forbidden_terms', 'banned_phrases']) {
    if (!Object.hasOwn(policy, key)) policy[key] = [];
    if (!Array.isArray(policy[key]) || policy[key].some((term) => typeof term !== 'string' || !normalizeText(term).trim())) {
      throw new Error('Invalid ' + key + ' in public policy ' + label + '.');
    }
  }
  return policy;
}

export function normalizeText(text) {
  return text.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .replace(/\r\n?|[\u0085\u2028\u2029]/g, '\n').replace(/[\p{Zs}\t]/gu, ' ');
}

const PATTERNS = [
  { rule: 'phone number', re: /(?<![\p{L}\p{N}])(?:\+\d{1,3}[\s().‐‑–-]*(?:\d[\s().‐‑–-]*){6,13}\d|(?:1[\s.‐‑–-]*)?(?:\(\s*\d{3}\s*\)|\d{3})[\s.‐‑–-]*\d{3}[\s.‐‑–-]*\d{4})(?![\p{L}\p{N}])/gu },
  { rule: 'street address', re: /\b\d{1,6}\s+(?:[\p{L}\p{M}\d][\p{L}\p{M}\d.'’\-]*\s+){1,6}(?:Street|St|Avenue|Ave|Road|Rd|Drive|Dr|Lane|Ln|Boulevard|Blvd|Court|Ct|Way|Parkway|Pkwy|Terrace|Ter|Circle|Cir|Place|Pl)\b/giu },
  { rule: 'em dash', re: /\u2014/g },
  { rule: 'emoji', re: /\p{Extended_Pictographic}/gu },
  { rule: 'replacement character', re: /\uFFFD/g },
  { rule: 'private Windows path', re: /\b[A-Z]:[\\/](Workspace|Users)\b/gi },
];

const escapeRe = (s) => s.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
const pdfAsset = /^\/assets\/resume\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.pdf(?![\s\S])/i;

function pdfPaths(paths) {
  if (!Array.isArray(paths)) throw new Error('allowedPdfPaths must be an array of site paths.');
  return new Set(paths.map((value) => {
    if (typeof value !== 'string') throw new Error('Invalid allowedPdfPaths entry.');
    const pathname = value.startsWith('/') ? value : '/' + value;
    if (!pdfAsset.test(pathname) || !pathname.startsWith('/assets/resume/')) {
      throw new Error('PDF allowlist entries must be canonical paths under /assets/resume/.');
    }
    return pathname;
  }));
}

function allowedPdfLink(value, paths) {
  if (!paths.size) return false;
  const candidate = value.replace(/^(?:href|src)=/i, '').replace(/^url\(([^()]*)\)$/i, '$1');
  const url = URL.parse(candidate, SITE);
  if (!url || url.origin !== SITE.origin || !paths.has(url.pathname)) return false;
  // URL parsing normalizes traversal, ports and backslashes. Require canonical spelling too.
  return [url.pathname, url.pathname.slice(1), SITE.origin + url.pathname].includes(candidate);
}

function decodePdfToken(token) {
  // Detect encoded spellings while the exception above accepts only the original token.
  let decoded = token;
  while (true) {
    const next = decoded.replace(/(?:%[\da-f]{2})+/gi, (run) => {
      try { return decodeURIComponent(run); }
      catch { return run.replace(/%([\da-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))); }
    })
      .replace(/\\u([\da-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/&#(?:x([\da-f]+)|(\d+));/gi, (_, hex, dec) => String.fromCodePoint(Math.min(0x10FFFF, hex ? parseInt(hex, 16) : Number(dec))))
      .replace(/&period;/g, '.');
    if (next === decoded) return normalizeText(next);
    decoded = next;
  }
}

/** Return rule names and line numbers only. Source values never enter diagnostics. */
export function scanText(text, { extraTerms = [], extraPhrases = [], allowedPdfPaths = [] } = {}) {
  const local = loadLocalPolicy();
  const paths = pdfPaths(allowedPdfPaths);
  const normalized = normalizeText(text);
  const hits = [];
  function hit(rule, index) {
    const line = normalized.slice(0, index).split('\n').length;
    if (!hits.some((h) => h.line === line && h.rule === rule)) hits.push({ rule, line });
  }
  for (const [rule, values] of [['forbidden term', [...local.forbidden_terms, ...extraTerms]], ['banned phrase', [...local.banned_phrases, ...extraPhrases]]]) {
    for (const value of new Set(values)) {
      const literal = escapeRe(normalizeText(value).trim()).replace(/\s+/g, '\\s+');
      const re = new RegExp('(?<![\\p{L}\\p{N}_])' + literal + '(?![\\p{L}\\p{N}_])', 'giu');
      for (const m of normalized.matchAll(re)) hit(rule, m.index);
    }
  }
  for (const { rule, re } of PATTERNS) {
    for (const m of normalized.matchAll(re)) hit(rule, m.index);
  }
  // Inspect original tokens so NFKC or format characters cannot manufacture an exception.
  const pdfReference = /\.pdf\b/i;
  const htmlUrl = /\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  for (const m of text.matchAll(htmlUrl)) {
    const value = m[1] ?? m[2] ?? m[3];
    if (pdfReference.test(decodePdfToken(value).replace(/[\t\n]/g, '')) && !allowedPdfLink(value, paths)) {
      hit('resume PDF link', normalizeText(text.slice(0, m.index)).length);
    }
  }
  const pdfToken = /[^\s"'`<>]+/gu;
  for (const m of text.matchAll(pdfToken)) {
    if (pdfReference.test(decodePdfToken(m[0])) && !allowedPdfLink(m[0], paths)) {
      hit('resume PDF link', normalizeText(text.slice(0, m.index)).length);
    }
  }
  return hits.sort((a, b) => a.line - b.line);
}

export function formatHits(file, hits) {
  return hits.map(({ line, rule }) => '  ' + file + ':' + line + '  ' + rule + '  [redacted]').join('\n');
}

/** Reject both unlisted PDF filenames and PDFs copied under another extension. */
export function unlistedPdfFiles(root, files, { allowedPdfPaths = [] } = {}) {
  const paths = pdfPaths(allowedPdfPaths);
  return files.flatMap((file) => {
    const relative = path.relative(root, file).split(path.sep).join('/');
    const fd = openSync(file, 'r');
    const prefix = Buffer.alloc(1024);
    let size;
    try {
      size = readSync(fd, prefix, 0, prefix.length, 0);
    } finally {
      closeSync(fd);
    }
    const hasHeader = prefix.subarray(0, size).includes('%PDF-');
    if ((hasHeader || /\.pdf$/i.test(relative)) && !(hasHeader && paths.has('/' + relative))) return [relative];
    return [];
  });
}
