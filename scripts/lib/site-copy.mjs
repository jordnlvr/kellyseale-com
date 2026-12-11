// Strict allowlist projection for the hero and #notes copy that sync-facts.mjs publishes into profile.public.json.
// Every nesting level names its approved keys. An unknown key anywhere fails closed (it is never silently copied or
// dropped), and every leaf must be a string, so nothing unreviewed can ride along into the public snapshot.

const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function only(obj, keys, where, optional = []) {
  if (!plain(obj)) throw new Error(`${where} must be an object`);
  const extra = Object.keys(obj).filter((k) => !keys.includes(k));
  if (extra.length) throw new Error(`${where} has unapproved key ${JSON.stringify(extra[0])}`);
  const out = {};
  for (const k of keys) {
    if (!(k in obj)) { if (optional.includes(k)) continue; throw new Error(`${where} is missing "${k}"`); }
    out[k] = obj[k];
  }
  return out;
}
const str = (v, where) => { if (typeof v !== 'string') throw new Error(`${where} must be a string`); return v; };
const strings = (o, where) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, str(v, `${where}.${k}`)]));
const list = (v, where, fn) => { if (!Array.isArray(v)) throw new Error(`${where} must be an array`); return v.map((x, i) => fn(x, `${where}[${i}]`)); };

/** site-copy.json "site" -> { byline, stats, bio, heroProofLink?, notes, spinouts } with only approved keys at every level. */
export function projectHeroCopy(site) {
  const s = plain(site) ? site : (() => { throw new Error('site must be an object'); })();
  const out = {
    byline: str(s.byline, 'site.byline'),
    stats: list(s.stats, 'site.stats', (t, w) => strings(only(t, ['value', 'label', 'note', 'href'], w, ['note']), w)),
    bio: strings(only(s.bio, ['short', 'full', 'aside'], 'site.bio'), 'site.bio'),
  };
  if (s.heroProofLink !== undefined) out.heroProofLink = strings(only(s.heroProofLink, ['label', 'href'], 'site.heroProofLink'), 'site.heroProofLink');
  const n = only(s.notes, ['title', 'note', 'trace', 'cards', 'toolsLabel', 'tools'], 'site.notes');
  out.notes = {
    title: str(n.title, 'site.notes.title'), note: str(n.note, 'site.notes.note'),
    trace: strings(only(n.trace, ['label', 'href'], 'site.notes.trace'), 'site.notes.trace'),
    cards: list(n.cards, 'site.notes.cards', (c, w) => strings(only(c, ['slug', 'figure', 'figureNote', 'summary'], w), w)),
    toolsLabel: str(n.toolsLabel, 'site.notes.toolsLabel'),
    tools: list(n.tools, 'site.notes.tools', (k, w) => strings(only(k, ['label', 'url'], w), w)),
  };
  const sp = only(s.spinouts, ['title', 'items'], 'site.spinouts');
  out.spinouts = {
    title: str(sp.title, 'site.spinouts.title'),
    items: list(sp.items, 'site.spinouts.items', (it, w) => {
      const o = only(it, ['name', 'tags', 'body', 'links'], w);
      return { name: str(o.name, `${w}.name`), tags: list(o.tags, `${w}.tags`, str), body: str(o.body, `${w}.body`),
        links: list(o.links, `${w}.links`, (k, lw) => strings(only(k, ['label', 'url'], lw), lw)) };
    }),
  };
  return out;
}
