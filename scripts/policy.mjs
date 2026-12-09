// Public policy and hygiene gate shared by sync-facts.mjs and build.mjs.
// Fails closed: any hit is an error. Optional workstation-only blocklists live in
// a gitignored .policy.local.json (or KS_POLICY_JSON) so private terms never enter git.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadLocalPolicy() {
  const p = process.env.KS_POLICY_JSON || path.join(ROOT, '.policy.local.json');
  if (!existsSync(p)) return { forbidden_terms: [], banned_phrases: [] };
  try {
    const j = JSON.parse(readFileSync(p, 'utf8'));
    return {
      forbidden_terms: Array.isArray(j.forbidden_terms) ? j.forbidden_terms : [],
      banned_phrases: Array.isArray(j.banned_phrases) ? j.banned_phrases : [],
    };
  } catch {
    return { forbidden_terms: [], banned_phrases: [] };
  }
}

export const PATTERNS = [
  { name: 'phone number', re: /\(?\b\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b/ },
  { name: 'street address', re: /\b\d{2,6}\s+[A-Z][a-z]+\s+(Street|St|Avenue|Ave|Road|Rd|Drive|Dr|Lane|Ln|Boulevard|Blvd|Court|Ct|Way|Parkway|Pkwy)\b/ },
  { name: 'em dash', re: /\u2014/ },
  { name: 'emoji', re: /\p{Extended_Pictographic}/u },
  { name: 'resume PDF link', re: /\.pdf\b/i },
  { name: 'private Windows path', re: /\b[A-Z]:[\\/](Workspace|Users)\b/i },
];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Returns a list of { rule, match, line } for one text blob. */
export function scanText(text, { extraTerms = [], extraPhrases = [] } = {}) {
  const local = loadLocalPolicy();
  const hits = [];
  const lines = text.split(/\r?\n/);
  const terms = [...new Set([...local.forbidden_terms, ...extraTerms])].map((t) => ({ t, re: new RegExp(`\\b${escapeRe(t)}\\b`, 'i') }));
  const phrases = [...new Set([...local.banned_phrases, ...extraPhrases])].map((t) => ({ t, re: new RegExp(`(^|[^\\w])${escapeRe(t)}($|[^\\w])`, 'i') }));
  lines.forEach((line, i) => {
    for (const { t, re } of terms) if (re.test(line)) hits.push({ rule: `forbidden term "${t}"`, line: i + 1, match: line.trim().slice(0, 120) });
    for (const { t, re } of phrases) if (re.test(line)) hits.push({ rule: `banned phrase "${t}"`, line: i + 1, match: line.trim().slice(0, 120) });
    for (const p of PATTERNS) if (p.re.test(line)) hits.push({ rule: p.name, line: i + 1, match: line.trim().slice(0, 120) });
  });
  return hits;
}

export function formatHits(file, hits) {
  return hits.map((h) => `  ${file}:${h.line}  ${h.rule}  ->  ${h.match}`).join('\n');
}
