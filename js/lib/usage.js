/* Local phrase-usage ranking. No network; favorites always pinned. */

const HALF_LIFE_DAYS = 14;
const MAX_ENTRIES = 200;

export function emptyUsage() { return {}; }
export function resetUsage() { return {}; }

export function recordUse(map, id, now = Date.now()) {
  if (!id) return map || {};
  const next = { ...(map || {}) };
  const prev = next[id] || { n: 0, last: 0 };
  next[id] = { n: prev.n + 1, last: now };
  const entries = Object.entries(next).sort((a, b) => b[1].last - a[1].last);
  return Object.fromEntries(entries.slice(0, MAX_ENTRIES));
}

export function scorePhrase(entry, now = Date.now()) {
  if (!entry || !entry.n) return 0;
  const ageDays = Math.max(0, (now - (entry.last || 0)) / 86400000);
  return entry.n * Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
}

export function rankPhrases(phrases, usage, { favorites = [], now = Date.now(), limit = 8 } = {}) {
  const favSet = new Set(favorites);
  return phrases
    .map((p, index) => ({ p, index, fav: favSet.has(p.id), score: scorePhrase(usage?.[p.id], now) }))
    .filter((x) => x.fav || x.score > 0)
    .sort((a, b) => (Number(b.fav) - Number(a.fav)) || (b.score - a.score) || (a.index - b.index))
    .slice(0, limit)
    .map((x) => x.p);
}