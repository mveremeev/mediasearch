import { dateOf, yearOf } from './fields.js';
import { getMediaType, safeImgPath, todayIso } from './util.js';

/* ---------- 4b. COLLECTION ----------
   Personal library kept entirely in localStorage. One entry per (mediaType,id).
   - favourite: independent boolean
   - status:    'want' | 'watching' | 'watched' | null  (mutually exclusive)
   When both favourite is false and status is null, the entry is dropped so the
   collection only contains items the user actually cares about. Every mutation
   fires a `collection:change` CustomEvent on document so all UI surfaces (header
   badge, detail row, visible cards, collection overlay) can re-sync without
   knowing about each other. */
const COLLECTION_KEY  = 'msearch-collection-v2';
const COLLECTION_VER  = 2;
const collectionKey   = (id, mt) => `${mt}:${id}`;

/* The six collection actions in display order. `field` names the part of an
   entry the action writes. Because status and rating store the action key
   itself ('want', 'liked', …), reading and writing both collapse to a lookup —
   see isActionActive / applyCollectionAction. Single source of truth for the
   card hover row, the detail action row, the collection tabs, and state sync;
   these were four hand-maintained copies of the same list. */
const COLLECTION_ACTIONS = [
  { key:'favourite', label:'Favourite',     field:'favourite' },
  { key:'want',      label:'Want to watch', field:'status'    },
  { key:'watching',  label:'Watching',      field:'status'    },
  { key:'watched',   label:'Watched',       field:'status'    },
  { key:'liked',     label:'Liked',         field:'rating'    },
  { key:'disliked',  label:'Disliked',      field:'rating'    },
];
const ACTION_FIELD = Object.fromEntries(COLLECTION_ACTIONS.map(a => [a.key, a.field]));

/* Is `key` currently switched on for this entry? Accepts a bare {} for items
   that aren't in the collection at all. */
function isActionActive(entry, key) {
  if (ACTION_FIELD[key] === 'favourite') return !!entry.favourite;
  return entry[ACTION_FIELD[key]] === key;
}
/* Apply `key` to an item. Every mutator below toggles when re-applied, so this
   doubles as the "unset" path. */
function applyCollectionAction(item, key) {
  const field = ACTION_FIELD[key];
  if (field === 'favourite') return toggleFavourite(item);
  if (field === 'rating')    return setRating(item, key);
  return setEntryStatus(item, key);
}

/* The parsed collection is memoised. getEntry() is called once per card, so
   without this a 40-card page re-read and re-parsed the whole store 40 times
   (~3 MB of JSON for a 400-item collection) — and every heart click did it
   again via refreshCardStates. localStorage is the durable copy; this is the
   working one.

   Contract: loadCollection() hands back the *live* cached object, so anything
   that mutates it must call saveCollection() to persist and notify. Every
   mutator below does. */
let collectionCache = null;

/* Everything in an entry ends up in card markup, so stored and imported
   entries are rebuilt from known fields with known shapes instead of being
   trusted as-is. Returns null for anything that isn't a real entry, including
   one whose map key doesn't match its own id/type. */
const STATUS_KEYS = new Set(['want', 'watching', 'watched']);
const RATING_KEYS = new Set(['liked', 'disliked']);
function sanitizeEntry(key, e) {
  if (!e || typeof e !== 'object') return null;
  const mediaType = e.mediaType;
  const id = Number(e.id);
  if ((mediaType !== 'movie' && mediaType !== 'tv') || !Number.isInteger(id) || id <= 0) return null;
  if (key !== collectionKey(id, mediaType)) return null;
  const year = String(e.year ?? '');
  const time = (t) => (Number.isFinite(t) && t > 0) ? t : Date.now();
  return {
    id,
    mediaType,
    title: typeof e.title === 'string' ? e.title.slice(0, 500) : '',
    posterPath: safeImgPath(e.posterPath),
    year: /^\d{1,4}$/.test(year) ? year : '',
    favourite: e.favourite === true,
    status: STATUS_KEYS.has(e.status) ? e.status : null,
    rating: RATING_KEYS.has(e.rating) ? e.rating : null,
    addedAt: time(e.addedAt),
    updatedAt: time(e.updatedAt),
    /* Release tracking (see js/releases.js): the title's release / first-air
       date, whether it was saved before that date, and the state of its
       "Newly released" tag (announced once, removable). */
    releaseDate: isoDate(e.releaseDate),
    addedBeforeRelease: typeof e.addedBeforeRelease === 'boolean' ? e.addedBeforeRelease : null,
    newSeen: e.newSeen === true,
    newDismissed: e.newDismissed === true,
    newAt: Number.isFinite(e.newAt) && e.newAt > 0 ? e.newAt : 0,   // when it was first flagged newly released
  };
}
const isoDate = (d) => (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) ? d : '';
function sanitizeItems(items) {
  const out = {};
  Object.entries(items || {}).forEach(([key, e]) => {
    if (UNSAFE_KEYS.has(key)) return;
    const clean = sanitizeEntry(key, e);
    if (clean) out[key] = clean;
  });
  return out;
}
/* Drop the memoised copy so the next loadCollection() re-reads localStorage.
   Used by the cross-tab `storage` listener, which lives in the init wiring. */
function invalidateCollectionCache() { collectionCache = null; }
function loadCollection() {
  if (collectionCache) return collectionCache;
  collectionCache = { version: COLLECTION_VER, items: {} };
  try {
    const parsed = JSON.parse(localStorage.getItem(COLLECTION_KEY) || 'null');
    if (parsed && typeof parsed === 'object' && parsed.items && typeof parsed.items === 'object') {
      collectionCache = { version: parsed.version || COLLECTION_VER, items: sanitizeItems(parsed.items) };
    }
  } catch { /* corrupt or unavailable — fall back to the empty collection */ }
  return collectionCache;
}
/* `changedKey` names the single entry a mutation touched, so listeners can
   re-sync just that card instead of every card on the page. Omit it when the
   change is wholesale (import, cross-tab sync) and listeners fall back to a
   full walk. */
function saveCollection(col, changedKey = null) {
  collectionCache = col;
  try { localStorage.setItem(COLLECTION_KEY, JSON.stringify(col)); } catch {}
  document.dispatchEvent(new CustomEvent('collection:change', { detail: { key: changedKey } }));
}
function getEntry(id, mt) {
  return loadCollection().items[collectionKey(id, mt)] || null;
}
/* Build a stub from a TMDB item (or merge over an existing entry). */
function entryFromItem(item) {
  return {
    id: item.id,
    mediaType: getMediaType(item),
    title: item.title || item.name || '',
    posterPath: item.poster_path || '',
    year: knownYear(item),
    favourite: false,
    status: null,
    rating: null,
    addedAt: Date.now(),
    updatedAt: Date.now(),
    releaseDate: realDate(item),
    addedBeforeRelease: realDate(item) ? realDate(item) > todayIso() : null,
    newSeen: false,
    newDismissed: false,
  };
}
/* The inverse: a stored entry rebuilt as a sparse TMDB-shaped item, so
   renderCard and showDetail can consume collection data unchanged. */
/* yearOf returns '-' for a missing date; store '' so it isn't rebuilt as a
   "--01-01" date later. */
const knownYear = (item) => { const y = yearOf(dateOf(item)); return y === '-' ? '' : y; };
/* Uses the stored release date when there is one; otherwise a year-only
   stand-in, flagged _approxDate so it's never mistaken for a real date. */
const itemFromEntry = (e) => {
  const date = e.releaseDate || (/^\d{4}$/.test(e.year) ? `${e.year}-01-01` : '');
  return {
    id: e.id,
    media_type: e.mediaType,
    title: e.title,
    name: e.title,
    poster_path: e.posterPath,
    release_date:   e.mediaType === 'movie' ? date : '',
    first_air_date: e.mediaType === 'tv'    ? date : '',
    _approxDate: !e.releaseDate,
  };
};
/* A TMDB item's real release / first-air date, or '' for stubs. */
const realDate = (item) => item._approxDate ? '' : isoDate(dateOf(item));
function upsertEntry(item, patch) {
  const col = loadCollection();
  const key = collectionKey(item.id, getMediaType(item));
  const existing = col.items[key];
  const base = existing || entryFromItem(item);
  // Preserve title/poster/year if the incoming item is sparse.
  const enriched = {
    ...base,
    title: base.title || item.title || item.name || '',
    posterPath: base.posterPath || item.poster_path || '',
    year: base.year || knownYear(item),
    releaseDate: base.releaseDate || realDate(item),
    // Older entries had no date: decide from when it was saved.
    addedBeforeRelease: base.addedBeforeRelease ?? (realDate(item) ? base.addedAt < Date.parse(realDate(item)) : null),
  };
  const next = { ...enriched, ...patch, updatedAt: Date.now() };
  // If the entry no longer represents anything, drop it.
  if (!next.favourite && !next.status && !next.rating) {
    if (existing) { delete col.items[key]; saveCollection(col, key); }
    return null;
  }
  col.items[key] = next;
  saveCollection(col, key);
  return next;
}
/* Renamed from setStatus (which already existed for the grid loading state) so
   function-declaration hoisting doesn't overwrite this one. */
function setEntryStatus(item, status) {
  const cur = getEntry(item.id, getMediaType(item));
  // clicking the same status clears it
  const next = (cur && cur.status === status) ? null : status;
  return upsertEntry(item, { status: next });
}
function setRating(item, rating) {
  const cur = getEntry(item.id, getMediaType(item));
  const next = (cur && cur.rating === rating) ? null : rating;
  const update = { rating: next };
  // favourite/liked/disliked are mutually exclusive: setting a rating clears favourite
  if (next) update.favourite = false;
  return upsertEntry(item, update);
}
function toggleFavourite(item) {
  const cur = getEntry(item.id, getMediaType(item));
  const newFav = !(cur && cur.favourite);
  const update = { favourite: newFav };
  // favourite/liked/disliked are mutually exclusive: turning on favourite clears rating
  if (newFav) update.rating = null;
  return upsertEntry(item, update);
}
/* Saved before it came out, out now, and the tag hasn't been removed. */
function isNewlyReleased(entry) {
  return !!(entry && entry.addedBeforeRelease && entry.releaseDate && entry.releaseDate <= todayIso() && !entry.newDismissed);
}
/* Update bookkeeping fields without counting as a user change: no
   updatedAt bump (that would reorder the list) and no entry creation. */
function patchEntry(key, patch) {
  const col = loadCollection();
  if (!Object.prototype.hasOwnProperty.call(col.items, key)) return;
  col.items[key] = { ...col.items[key], ...patch };
  saveCollection(col, key);
}
/* My list order: newly released titles first, titles that aren't out yet
   last, and within each group the most recently changed first. A title's
   flag time counts as a change, so after its tag is removed it stays near
   the top instead of jumping back to where it was. */
const listSortKey = (e) => Math.max(e.updatedAt || 0, e.newAt || 0);
const notOutYet = (e) => e.releaseDate
  ? e.releaseDate > todayIso()
  : Number(e.year) > new Date().getFullYear();   // older entries: year only
const listGroup = (e) => isNewlyReleased(e) ? 0 : notOutYet(e) ? 2 : 1;
const compareForList = (a, b) =>
  (listGroup(a) - listGroup(b)) || (listSortKey(b) - listSortKey(a));
function getCounts() {
  const items = Object.values(loadCollection().items);
  const c = { total: items.length };
  COLLECTION_ACTIONS.forEach(a => { c[a.key] = 0; });
  items.forEach(e => COLLECTION_ACTIONS.forEach(a => { if (isActionActive(e, a.key)) c[a.key]++; }));
  return c;
}
/* Keys that must never be used as collection map keys. Assigning `obj['__proto__']`
   on a plain object swaps its prototype instead of storing an entry, so a crafted
   import file would silently drop the item while still counting it as imported. */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/* Merge an imported collection into the current one. Per-field "newest wins" by
   updatedAt; non-empty title/poster/year overwrite empty ones regardless. */
function mergeImport(incoming) {
  if (!incoming || typeof incoming !== 'object' || !incoming.items) {
    return { ok:false, reason:'Not a valid collection file.' };
  }
  const col = loadCollection();
  let added = 0, updated = 0, skipped = 0;
  if (typeof incoming.items !== 'object') return { ok:false, reason:'Not a valid collection file.' };
  Object.entries(incoming.items).forEach(([key, raw]) => {
    if (UNSAFE_KEYS.has(key)) { skipped++; return; }
    const inc = sanitizeEntry(key, raw);
    if (!inc) { skipped++; return; }
    const existing = Object.prototype.hasOwnProperty.call(col.items, key) ? col.items[key] : undefined;
    if (!existing) {
      col.items[key] = inc;
      added++;
      return;
    }
    const eUp = existing.updatedAt || 0;
    /* From the raw entry: sanitizeEntry fills a missing timestamp with now,
       which would make an undated import always win. */
    const iUp = Number(raw.updatedAt) || 0;
    const newer = iUp > eUp ? inc : existing;
    const merged = {
      ...existing,
      /* Verbatim from the newer side: `??` let a status the newer export had
         cleared (null) fall back to the older value. Both sides are sanitised,
         so these fields are always present. */
      favourite: newer.favourite,
      status:    newer.status,
      rating:    newer.rating,
      title:      inc.title      || existing.title,
      posterPath: inc.posterPath || existing.posterPath,
      year:       inc.year       || existing.year,
      addedAt:   Math.min(existing.addedAt || iUp || Date.now(), inc.addedAt || eUp || Date.now()),
      updatedAt: Math.max(eUp, iUp) || Date.now(),
      releaseDate: inc.releaseDate || existing.releaseDate,
      addedBeforeRelease: existing.addedBeforeRelease ?? inc.addedBeforeRelease,
      newSeen: existing.newSeen || inc.newSeen,
      newDismissed: existing.newDismissed || inc.newDismissed,
    };
    if (JSON.stringify(merged) !== JSON.stringify(existing)) updated++;
    col.items[key] = merged;
  });
  saveCollection(col);
  /* `total` counts only entries we actually accepted — reporting the raw key count
     would claim success for malformed or unsafe keys we silently dropped. */
  return { ok:true, added, updated, skipped, total: Object.keys(incoming.items).length - skipped };
}

export {
  COLLECTION_KEY, COLLECTION_VER, collectionKey, COLLECTION_ACTIONS, ACTION_FIELD,
  isActionActive, applyCollectionAction, collectionCache, invalidateCollectionCache,
  loadCollection, saveCollection, getEntry, entryFromItem, itemFromEntry, upsertEntry,
  setEntryStatus, setRating, toggleFavourite, getCounts, UNSAFE_KEYS, mergeImport,
  isNewlyReleased, patchEntry, compareForList
};
