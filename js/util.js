import {
  ADULT_TEXT_HINTS, ANIME_GENRE_ID, ANIME_LANG, IMG, NO_POSTER,
  NO_PROFILE, TMDB, nsfwKeywordCache
} from './config.js';
import { dateOf, yearOf } from './fields.js';
import { state } from './state.js';

/* ---------- 3. UTIL ---------- */
const escapeHtml = (s) => { const d = document.createElement('div'); d.textContent = s ?? ''; return d.innerHTML; };
const escapeAttr = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

/* TMDB image paths look like "/abc123.jpg". Anything else (stored or imported
   data, or a malformed API value) is treated as missing rather than being
   interpolated into src/srcset attributes. */
const safeImgPath = (p) => (typeof p === 'string' && /^\/[\w.-]+$/.test(p)) ? p : '';

const posterUrl  = (p, size='w342')  => safeImgPath(p) ? `${IMG}/${size}${p}` : NO_POSTER;
const backdropUrl= (p, size='w1280') => safeImgPath(p) ? `${IMG}/${size}${p}` : '';

/* posterImg / profileImg / providerImg return either an <img> tag or empty
   string. When state.lowData is on, no <img> is emitted so the browser
   skips all poster network requests; the containers show a plain tile with
   the title (or initials) instead. The fixed
   width/height attributes match the TMDB size and the CSS aspect-ratio,
   which is the most reliable CLS prevention (Lighthouse 0.89 → 0).
   srcset on posters lets the browser pick w185 on cheap viewports and
   w342 / w500 on retina — saves the 161 KiB Lighthouse flagged. */
function posterImg(path, alt, { eager = false, thumb = false } = {}) {
  if (state.lowData) return '';
  const altA = escapeAttr(alt || '');
  const loading = eager ? 'eager' : 'lazy';
  const fetchprio = eager ? ' fetchpriority="high"' : '';
  path = safeImgPath(path);
  if (!path) return `<img src="${NO_POSTER}" alt="${altA}" width="342" height="513" loading="${loading}" decoding="async">`;
  // Filmography thumbnails render at ~54px; w92/w185 is plenty.
  if (thumb) return `<img src="${IMG}/w92${path}" srcset="${IMG}/w92${path} 92w, ${IMG}/w185${path} 185w" sizes="54px" alt="${altA}" width="92" height="138" loading="lazy" decoding="async">`;
  const w185 = `${IMG}/w185${path}`;
  const w342 = `${IMG}/w342${path}`;
  const w500 = `${IMG}/w500${path}`;
  return `<img src="${w342}" srcset="${w185} 185w, ${w342} 342w, ${w500} 500w" sizes="(min-width: 700px) 200px, 50vw" alt="${altA}" width="342" height="513" loading="${loading}"${fetchprio} decoding="async">`;
}
function profileImg(path, alt) {
  if (state.lowData) return '';
  const altA = escapeAttr(alt || '');
  path = safeImgPath(path);
  if (!path) return `<img src="${NO_PROFILE}" alt="${altA}" width="185" height="185" loading="lazy" decoding="async">`;
  return `<img src="${IMG}/w185${path}" alt="${altA}" width="185" height="185" loading="lazy" decoding="async">`;
}
function providerImg(path, name) {
  // Provider logos: in low-data, CSS shows data-name text fallback via ::before.
  path = safeImgPath(path);
  if (state.lowData || !path) return '';
  return `<img src="${IMG}/w92${path}" alt="${escapeAttr(name)}" width="92" height="92" loading="lazy" decoding="async">`;
}

/* fetch().then(r => r.json()) treats every HTTP status as success. TMDB answers
   401 (bad key), 404 and 429 (rate limit) with a JSON body, so `d.results` comes
   back undefined and the `|| []` fallbacks downstream render a transport failure
   as a genuinely empty result set — "No results found" for what is actually a
   dead API key. Check the status so callers can tell the two apart. */
function tmdbJson(url) {
  return fetch(url).then(r => {
    if (!r.ok) throw new Error(`TMDB ${r.status}`);
    return r.json();
  });
}

const formatVotes = (v) => { const n = Number(v) || 0; return n >= 1000 ? (n/1000).toFixed(n>=10000 ? 0 : 1)+'k' : String(n); };

/* Shared by the JustWatch fallback URL and the miruro anime search. Diacritics
   are folded and apostrophes dropped outright (so "Don't Look Up" becomes
   dont-look-up, matching how both sites build their slugs) before every other
   run of non-alphanumerics collapses to a single dash. */
const slugify = (str) => (str || '').toLowerCase()
  .normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/['‘’ʼ`]/g, '')
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '');

/* Path/query segment for outbound title links. slugify drops every non-Latin
   letter, so "劇場版 呪術廻戦 0" would become "0"; when the title has any, use
   the encoded title itself instead. (Fullwidth Latin folds to ASCII under
   NFKD and still slugifies.) */
const hasNonLatinLetters = (t) => /(?![\x00-\x7f])\p{L}/u.test((t || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, ''));
const titleSlug = (t) => (!hasNonLatinLetters(t) && slugify(t)) || encodeURIComponent(t || '');

/* Inline async placeholders inside the overlays. Styling lives in styles.css
   (.inline-loading / .inline-note) rather than repeated style attributes. */
const loadingHtml = (text, padded = false) =>
  `<div class="inline-loading${padded ? ' is-padded' : ''}"><span class="spinner"></span>${escapeHtml(text)}</div>`;
const noteHtml = (text, padded = false) =>
  `<p class="inline-note${padded ? ' is-padded' : ''}">${escapeHtml(text)}</p>`;

/* Not out yet: its release (films) or first-air (shows) date is after today.
   ISO dates compare correctly as strings. */
const todayIso = () => new Date().toISOString().slice(0, 10);
const isUnreleased = (item) => { const d = item.release_date || item.first_air_date || ''; return !!d && d > todayIso(); };
const formatDate = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

const getMediaType = (item) => item.media_type || (item.title ? 'movie' : 'tv');
const isAnime = (item) => {
  const ids = item.genre_ids || (item.genres ? item.genres.map(g => g.id) : []);
  return ids.includes(ANIME_GENRE_ID) && (item.original_language === ANIME_LANG);
};
/* NSFW = OR of three signals: TMDB's adult flag, our text-hint scan over
   title/overview, and our keyword-tag check against TMDB's /keywords endpoint
   (cached; enriched lazily after render — see enrichNsfwBadges). */
const hasNsfwText = (item) => {
  const text = `${item.title || item.name || ''} ${item.original_title || item.original_name || ''} ${item.overview || ''}`.toLowerCase();
  return ADULT_TEXT_HINTS.some(k => text.includes(k));
};
const hasNsfwKeyword = (item) => nsfwKeywordCache.get(`${getMediaType(item)}:${item.id}`) === true;
const isExplicit = (item) => !!item.adult || hasNsfwText(item) || hasNsfwKeyword(item);

export {
  escapeHtml, escapeAttr, safeImgPath, posterUrl, backdropUrl, posterImg, profileImg,
  providerImg, tmdbJson, formatVotes, slugify, hasNonLatinLetters, titleSlug, loadingHtml, noteHtml,
  getMediaType, isAnime, isUnreleased, todayIso, formatDate, hasNsfwText, hasNsfwKeyword, isExplicit
};
