import { isNewlyReleased, loadCollection, patchEntry } from './collection.js';
import { API_KEY, TMDB } from './config.js';
import { els, state } from './state.js';
import { escapeHtml, todayIso, tmdbJson } from './util.js';

/* ---------- RELEASE TRACKING ----------
   A title saved to the list before it came out gets a "Newly released" tag
   once its release (or first-air) date passes. The tag stays until removed.

   There's no server, so nothing can be pushed while the site is closed.
   Instead, each visit:
   1. refreshes the dates of list entries that are still waiting (TMDB dates
      move), plus older entries saved before dates were stored;
   2. shows one heads-up for anything that has come out since it was last
      announced (if "Tell me when saved titles come out" is on). */
const REFRESH_MAX = 30;       // per visit, so a huge list can't fan out
const CONCURRENCY = 4;
const LEGACY_WINDOW_MS = 60 * 24 * 3600 * 1000;   // 60 days

function candidates() {
  const today = todayIso();
  const recentYear = new Date().getFullYear() - 1;
  return Object.entries(loadCollection().items).filter(([, e]) =>
    (e.releaseDate && e.releaseDate > today)                                   // still waiting: date may have moved
    || (!e.releaseDate && (!e.year || Number(e.year) >= recentYear))           // saved before dates were stored
  ).slice(0, REFRESH_MAX);
}

function refreshDates() {
  const queue = candidates();
  let i = 0;
  const next = () => {
    if (i >= queue.length) return Promise.resolve();
    const [key, e] = queue[i++];
    return tmdbJson(`${TMDB}/${e.mediaType}/${e.id}?api_key=${API_KEY}`)
      .then(d => {
        const date = d.release_date || d.first_air_date || '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
        const patch = {};
        if (date !== e.releaseDate) patch.releaseDate = date;
        // Posters are often missing for titles saved long before release.
        if (!e.posterPath && /^\/[\w.-]+$/.test(d.poster_path || '')) patch.posterPath = d.poster_path;
        /* Older entries: decide from when it was saved — but only for recent
           releases, so a list from before this feature doesn't light up with
           "Newly released" on things that came out years ago. */
        if (e.addedBeforeRelease == null) {
          const released = Date.parse(date);
          patch.addedBeforeRelease = e.addedAt < released && Date.now() - released < LEGACY_WINDOW_MS;
        }
        if (Object.keys(patch).length) patchEntry(key, patch);
      })
      .catch(() => {})
      .then(next);
  };
  return Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, next));
}

/* One heads-up per title, ever: marked as seen once shown. */
function announce() {
  const fresh = Object.entries(loadCollection().items).filter(([, e]) => isNewlyReleased(e) && !e.newSeen);
  if (!fresh.length) return;
  const now = Date.now();
  fresh.forEach(([key]) => patchEntry(key, { newSeen: true, newAt: now }));
  if (!state.notifyReleases) return;
  const titles = fresh.map(([, e]) => e.title).filter(Boolean);
  const first = escapeHtml(titles[0] || 'A title');
  const text = titles.length === 1
    ? `<strong>${first}</strong> is out now.`
    : `<strong>${first}</strong> and ${titles.length - 1} more title${titles.length > 2 ? 's' : ''} on your list are out now.`;
  showToast(`${text} You saved ${titles.length === 1 ? 'it' : 'them'} before release.`);
}

let toastTimer = null;
function showToast(html) {
  els.toastText.innerHTML = html;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 15000);
}
function hideToast() { els.toast.hidden = true; }

function wireReleases({ openList }) {
  els.toastOpen.addEventListener('click', () => { hideToast(); openList(); });
  els.toastClose.addEventListener('click', hideToast);
  // After the first paint and the first results, so it never competes with them.
  setTimeout(() => refreshDates().then(announce), 2500);
}

export { wireReleases };
