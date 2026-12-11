// The Concord2 download figure comes from the resume metric sentence, never from a hardcoded number.
// Bumping the figure in the private resume flows through sync-facts.mjs and build.mjs with no script edits.

const METRIC = /more than (\d{1,3}(?:,\d{3})*|\d+) Marketplace downloads as of ([A-Z][a-z]+) (\d{4})/;

/** "Mendix reported more than 6,500 Marketplace downloads ..." -> "6,500". Throws when the sentence has no figure. */
export function concordFigure(metric) {
  const figure = /more than (\d{1,3}(?:,\d{3})*|\d+) Marketplace downloads/.exec(String(metric ?? ''))?.[1];
  if (!figure) throw new Error('Concord2 metric has no "more than N Marketplace downloads" figure');
  return figure;
}

/** Same sentence -> the compact hero line "6,500+ Marketplace downloads (Mendix, Dec 2026)". Throws without figure and date. */
export function concordAdoption(metric) {
  const m = METRIC.exec(String(metric ?? ''));
  if (!m) throw new Error('Concord2 metric needs "more than N Marketplace downloads as of Month YYYY"');
  return `${m[1]}+ Marketplace downloads (Mendix, ${m[2].slice(0, 3)} ${m[3]})`;
}

/** Whole-figure occurrences only: "6,500" counts in "6,500+" but not inside "16,500" or "6,5001". */
export function countFigure(text, figure) {
  const escaped = figure.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return (String(text).match(new RegExp(`(?<![\\d,])${escaped}(?![\\d]|,\\d)`, 'g')) || []).length;
}

// Controlled placements across dist/. index.html: the hero download meter, the hero console Concord2 screen and the Concord2 work card.
// proof.json: the claims ledger. work/concord2/index.html and work/concord2.md: the case-study lead and result (filled from
// {{concordMetric}} at build time, never typed). Every other text file: none. A fourth home-page mention is spam and fails the build.
export const FIGURE_LIMITS = {
  'index.html': { min: 1, max: 3 },
  'proof.json': { min: 1, max: 1 },
  'work/concord2/index.html': { min: 1, max: 2 },
  'work/concord2.md': { min: 1, max: 2 },
};

/** counts: { "index.html": 2, "proof.json": 1, "app.js": 0, ... } -> problem strings (empty when within limits). */
export function figureProblems(figure, counts) {
  const problems = [];
  for (const [rel, n] of Object.entries(counts)) {
    const { max } = FIGURE_LIMITS[rel] || { max: 0 };
    if (n > max) problems.push(`the Concord2 download figure ${figure} appears ${n} times in ${rel}; allowed at most ${max}`);
  }
  for (const [rel, { min }] of Object.entries(FIGURE_LIMITS)) {
    if ((counts[rel] || 0) < min) problems.push(`the Concord2 download figure ${figure} appears ${counts[rel] || 0} times in ${rel}; needs at least ${min}`);
  }
  return problems;
}
