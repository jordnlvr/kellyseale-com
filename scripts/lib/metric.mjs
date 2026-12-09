// The Concord2 download figure comes from the resume metric sentence, never from a hardcoded number.
// Bumping the figure in the private resume flows through sync-facts.mjs and build.mjs with no script edits.

/** "Mendix reported more than 6,500 Marketplace downloads ..." -> "6,500". Throws when the sentence has no figure. */
export function concordFigure(metric) {
  const figure = /more than (\d{1,3}(?:,\d{3})*|\d+) Marketplace downloads/.exec(String(metric ?? ''))?.[1];
  if (!figure) throw new Error('Concord2 metric has no "more than N Marketplace downloads" figure');
  return figure;
}

/** Whole-figure occurrences only: "6,500" counts in "6,500+" but not inside "16,500" or "6,5001". */
export function countFigure(text, figure) {
  const escaped = figure.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return (String(text).match(new RegExp(`(?<![\\d,])${escaped}(?![\\d]|,\\d)`, 'g')) || []).length;
}
