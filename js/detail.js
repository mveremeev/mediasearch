import { collectionKey, getEntry, isNewlyReleased } from './collection.js';
import {
  API_KEY, CAST_PREVIEW_MAX, ICONS, LANG_NAME_MAP, LANG_NATIVE_MAP, NSFW_KEYWORD_IDS, TMDB,
  nsfwKeywordCache
} from './config.js';
import { setRegion } from './filters.js';
import { showInfoOverlay } from './info-overlay.js';
import { isSaved, listSummary, openListMenu } from './list-menu.js';
import { hideOverlay, showOverlay } from './overlays.js';
import { showCastGrid } from './people.js';
import { attachImageLoaders, paintNsfwOnCard, renderPerson, staggerIn } from './render.js';
import { overlayOpened } from './router.js';
import { els, qs, state } from './state.js';
import { dateOf, yearOf } from './fields.js';
import {
  backdropUrl, escapeAttr, escapeHtml, formatDate, formatVotes, getMediaType, hasNonLatinLetters, isAnime,
  isExplicit, isUnreleased, loadingHtml, noteHtml, posterUrl, providerImg, slugify, titleSlug, tmdbJson
} from './util.js';

/* ---------- 10. DETAIL OVERLAY ----------
   Order, top to bottom: title and meta, overview, where to watch in the
   selected region, Trailer / Watch (equal weight — the outbound Watch link
   is a guessed slug on an ad-heavy site, so it isn't the one filled button),
   one "Add to list" control, cast, then smaller details. */
let currentDetail = null;  // {id, mt, item} - set on open, cleared on close
/* ES module imports are read-only, so other modules clear it through this. */
function clearCurrentDetail() { currentDetail = null; }
/* Bumped on every showDetail / fetchProviders call so a slow response from a
   previously-viewed title can't paint over the one on screen now. */
let detailToken = 0;
let providerToken = 0;

/* Ad-blocker heads-up before an outbound Watch link, until "Don't show
   again". Same storage key as before, so existing dismissals carry over. */
const ADBLOCK_SKIP_KEY = 'msearch-adblock-skip';
const adblockSkipped = () => { try { return localStorage.getItem(ADBLOCK_SKIP_KEY) === '1'; } catch { return false; } };
let pendingWatchUrl = '';
function openWatchUrl(url) {
  if (adblockSkipped()) { window.open(url, '_blank', 'noopener,noreferrer'); return; }
  pendingWatchUrl = url;
  els.adblockDontShow.checked = false;
  showOverlay(els.adblockOverlay);
  els.adblockContinue.focus();
}

/* ---------- Details list: original title + spoken languages ---------- */
const LANG_VISIBLE_MAX = 4;
function renderFacts(d, title) {
  const rows = [];
  const original = d.original_title || d.original_name || '';
  if (original && original !== title) rows.push(['Original title', escapeHtml(original)]);

  const spoken = Array.isArray(d.spoken_languages) ? d.spoken_languages.slice() : [];
  const origIso = (d.original_language || '').toLowerCase();
  if (origIso && !spoken.some(l => (l.iso_639_1 || '').toLowerCase() === origIso)) {
    spoken.unshift({ iso_639_1: origIso, english_name: LANG_NAME_MAP[origIso] || origIso.toUpperCase(), name: LANG_NATIVE_MAP[origIso] || '' });
  }
  // Original first, then alphabetical.
  spoken.sort((a, b) => {
    const ai = (a.iso_639_1 || '').toLowerCase(), bi = (b.iso_639_1 || '').toLowerCase();
    if (ai === origIso) return -1;
    if (bi === origIso) return 1;
    return (a.english_name || '').localeCompare(b.english_name || '');
  });
  if (spoken.length) {
    const names = spoken.slice(0, LANG_VISIBLE_MAX).map(l => {
      const iso = (l.iso_639_1 || '').toLowerCase();
      const en = l.english_name || LANG_NAME_MAP[iso] || iso.toUpperCase();
      return iso === origIso ? `${escapeHtml(en)} <span class="muted">(original)</span>` : escapeHtml(en);
    }).join(', ');
    const overflow = spoken.length - LANG_VISIBLE_MAX;
    const more = overflow > 0 ? ` <button type="button" class="link-btn" data-action="all-langs">+${overflow} more</button>` : '';
    rows.push(['Spoken languages', names + more]);
  }

  els.detailFacts.hidden = !rows.length;
  els.detailFactsList.innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
  const btn = qs('[data-action="all-langs"]', els.detailFactsList);
  if (btn) btn.addEventListener('click', () => showLanguageInfoOverlay(spoken, origIso));
}

function showLanguageInfoOverlay(spoken, origIso) {
  const items = spoken.map(l => {
    const iso = (l.iso_639_1 || '').toLowerCase();
    const isOrig = iso === origIso;
    const en = l.english_name || LANG_NAME_MAP[iso] || iso.toUpperCase();
    const native = (l.name && l.name !== en) ? l.name : (LANG_NATIVE_MAP[iso] && LANG_NATIVE_MAP[iso] !== en ? LANG_NATIVE_MAP[iso] : '');
    const display = native ? `${escapeHtml(en)} — ${escapeHtml(native)}` : escapeHtml(en);
    return `<li class="${isOrig ? 'is-original' : ''}">
      <span class="lang-iso">${escapeHtml(iso || '??')}</span>
      <span>${display}</span>
      ${isOrig ? '<span class="lang-tag">Original</span>' : ''}
    </li>`;
  }).join('');
  els.infoContent.innerHTML = `
    <h3>Spoken languages</h3>
    <p class="muted">As listed by TMDB. The original language is marked.</p>
    <ul class="lang-list">${items}</ul>
  `;
  showOverlay(els.infoOverlay);
}

/* ---------- Add to list ---------- */
function syncCollectionActions(item) {
  const entry = getEntry(item.id, getMediaType(item));
  els.detailListLabel.textContent = listSummary(entry) || 'Add to list';
  els.detailListBtn.classList.toggle('is-saved', isSaved(entry));
}

/* ---------- Poster / backdrop (also re-run when low-data is toggled) ---------- */
function setDetailImages(item) {
  const title = item.title || item.name || '';
  els.detailPoster.classList.remove('loaded');
  els.detailBackdropImg.classList.remove('loaded');
  els.detailPosterFallback.textContent = state.lowData ? title : '';
  if (state.lowData) {
    els.detailPoster.removeAttribute('src');
    els.detailBackdropImg.removeAttribute('src');
    return;
  }
  els.detailPoster.src = posterUrl(item.poster_path, 'w500');
  els.detailBackdropImg.src = backdropUrl(item.backdrop_path, 'w1280') || posterUrl(item.poster_path, 'w780');
  attachImageLoaders(els.detailOverlay);
}
function refreshDetailImages() { if (currentDetail) setDetailImages(currentDetail.item); }

/* `fromRoute`: opened by a link or Back/Forward, so the URL is already right.
   Such an open may have no cached item at all; the full record fills it in. */
function showDetail(id, mt, { fromRoute = false } = {}) {
  let item = state.cache.find(x => x.id === id && getMediaType(x) === mt)
          || state.detailOverrides[collectionKey(id, mt)];
  if (!item) {
    if (!fromRoute) return;
    item = { id, media_type: mt };
  }
  currentDetail = { id, mt, item };
  const token = ++detailToken;
  const isStale = () => token !== detailToken;
  const title = item.title || item.name || '';

  setDetailImages(item);
  els.detailTitle.textContent = title;
  els.detailOverview.textContent = item.overview || (title ? 'No description available.' : '');
  els.detailMeta.innerHTML = renderDetailMeta(item);
  els.detailFacts.hidden = true;
  els.detailFactsList.innerHTML = '';
  els.detailActions.innerHTML = renderDetailActions(item, null);
  syncCollectionActions(item);
  els.detailCast.innerHTML = loadingHtml('Loading cast…');
  els.seeMoreCast.hidden = true;
  els.detailProviders.innerHTML = loadingHtml('Loading…');

  showOverlay(els.detailOverlay);
  /* A new title starts at the top. Must run after showOverlay: while the
     overlay is display:none the write is ignored and the old offset returns. */
  const card = qs('.overlay-card', els.detailOverlay);
  if (card) card.scrollTop = 0;
  if (!fromRoute) overlayOpened(els.detailOverlay, { id, mt });

  // Full record + videos + keywords (keywords drive the NSFW badge for titles
  // like Overflow, where TMDB's adult flag is false but the tag is set).
  tmdbJson(`${TMDB}/${mt}/${id}?api_key=${API_KEY}&append_to_response=videos,keywords`)
    .then(d => {
      const kwList = (d.keywords && (d.keywords.keywords || d.keywords.results)) || [];
      const keywordNsfw = kwList.some(k => NSFW_KEYWORD_IDS.has(k.id));
      nsfwKeywordCache.set(collectionKey(id, mt), keywordNsfw);
      if (keywordNsfw) paintNsfwOnCard(item);   // cards repaint even if the overlay moved on
      if (isStale()) return;
      /* Titles opened from the list, an actor's credits or a link start as
         sparse stubs, so everything visible is rebuilt from the full record. */
      const full = { ...item, ...d, media_type: mt, genre_ids: (d.genres || []).map(g => g.id), _approxDate: false };
      currentDetail.item = full;
      const fullTitle = full.title || full.name || '';
      els.detailTitle.textContent = fullTitle;
      els.detailOverview.textContent = d.overview || 'No description available.';
      els.detailMeta.innerHTML = renderDetailMeta(full, d);
      renderFacts(d, fullTitle);
      const vids = d.videos?.results || [];
      const trailer = vids.find(v => v.site === 'YouTube' && v.type === 'Trailer' && v.official)
                   || vids.find(v => v.site === 'YouTube' && (v.type === 'Trailer' || v.type === 'Teaser'));
      els.detailActions.innerHTML = renderDetailActions(full, trailer);
      if (!item.poster_path || !item.backdrop_path || !title) setDetailImages(full);
      fetchProviders(mt, id, fullTitle, dateOf(full));
    })
    .catch(() => {
      if (isStale()) return;
      if (!title) els.detailTitle.textContent = 'Couldn’t load this title';
      fetchProviders(mt, id, title, dateOf(item));
    });

  // Cast
  tmdbJson(`${TMDB}/${mt}/${id}/credits?api_key=${API_KEY}`)
    .then(d => {
      if (isStale()) return;
      const cast = d.cast || [];
      if (!cast.length) { els.detailCast.innerHTML = noteHtml('No cast info.'); return; }
      els.detailCast.innerHTML = cast.slice(0, CAST_PREVIEW_MAX).map(p => renderPerson(p, p.character || '')).join('');
      staggerIn(Array.from(els.detailCast.children));
      attachImageLoaders(els.detailCast);
      if (cast.length > CAST_PREVIEW_MAX) {
        els.seeMoreCast.hidden = false;
        els.seeMoreCast.onclick = () => showCastGrid(cast, true);
      }
    })
    .catch(() => { if (!isStale()) els.detailCast.innerHTML = noteHtml('Couldn’t load the cast.'); });
}

/* Runtime for movies, season/episode counts for shows. Only available once
   the full record has loaded. */
function renderRuntimeMeta(mt, d) {
  const runtime = Number(d.runtime) || 0;
  const seasons = Number(d.number_of_seasons) || 0;
  const episodes = Number(d.number_of_episodes) || 0;
  if (mt === 'movie' && runtime) {
    const h = Math.floor(runtime / 60), m = runtime % 60;
    return `<span>${h ? h + 'h ' : ''}${m}m</span>`;
  }
  if (mt === 'tv') {
    const parts = [];
    if (seasons)  parts.push(seasons === 1 ? '1 season' : `${seasons} seasons`);
    if (episodes) parts.push(`${episodes} episodes`);
    if (parts.length) return `<span>${parts.join(', ')}</span>`;
  }
  return '';
}
/* One renderer for both passes. `d` (the full record) is absent on the
   synchronous paint from cache; genres and runtime need it. */
function renderDetailMeta(item, d = null) {
  const mt = getMediaType(item);
  const rating = Number(item.vote_average) || 0;
  const genres = d ? (d.genres || []).map(g => g.name).join(', ') : '';
  const year = yearOf(dateOf(item));
  const type = isAnime(item) ? (mt === 'movie' ? 'Anime film' : 'Anime series') : (mt === 'movie' ? 'Movie' : 'Show');
  const unreleased = isUnreleased(item);
  const fresh = isNewlyReleased(getEntry(item.id, mt));
  const parts = [
    fresh ? '<span class="badge new">Newly released</span>' : '',
    unreleased ? `<span class="badge upcoming">${mt === 'tv' ? 'Premieres' : 'Out'} ${escapeHtml(formatDate(dateOf(item)))}</span>` : '',
    rating > 0 ? `<span class="star">${ICONS.star}${rating.toFixed(1)}<span class="vote-count">${formatVotes(item.vote_count || 0)} votes</span></span>` : '',
    year !== '-' && !unreleased ? `<span>${escapeHtml(year)}</span>` : '',
    `<span>${type}</span>`,
    d ? renderRuntimeMeta(mt, d) : '',
    genres ? `<span>${escapeHtml(genres)}</span>` : '',
    isExplicit(item) ? `<span class="badge adult">18+</span>` : '',
  ].filter(Boolean);
  return parts.join('<span class="sep" aria-hidden="true">·</span>');
}

function renderDetailActions(item, trailer) {
  const parts = [];
  if (trailer && trailer.key) {
    parts.push(`<a class="btn" target="_blank" rel="noopener" href="https://www.youtube.com/watch?v=${encodeURIComponent(trailer.key)}">${ICONS.play}<span>Trailer</span></a>`);
  }
  if (item.id) {
    const title = item.title || item.name || '';
    if (isAnime(item)) {
      parts.push(`<button type="button" class="btn btn-anime" aria-label="Watch anime (opens miruro)"><span>Watch anime</span><span class="flag" aria-hidden="true">🏴‍☠️</span></button>`);
    }
    if (title) {
      parts.push(`<a class="btn btn-watch" target="_blank" rel="noopener" href="https://catflix.mov/browse/${titleSlug(title)}" aria-label="Watch (opens catflix)"><span>Watch</span><span class="flag" aria-hidden="true">🏴‍☠️</span></a>`);
    }
  }
  return parts.join('');
}

/* Streaming services publish several near-identical entries ("Netflix",
   "Netflix Standard with Ads", "Paramount+ Amazon Channel"); fold them into
   one tile per service. */
const VARIANT_SUFFIX = /\s+(standard with ads|basic with ads|with ads|amazon channel|apple tv channel|roku premium channel|premium)$/i;
function mergeVariants(list) {
  const byName = new Map();
  list.forEach(p => {
    const base = (p.provider_name || '').replace(VARIANT_SUFFIX, '').trim();
    const prev = byName.get(base);
    // Prefer the plain-named entry's logo when both exist.
    if (!prev || (p.provider_name === base && prev.provider_name !== base)) byName.set(base, { ...p, provider_name: base });
  });
  return [...byName.values()];
}

// ISO 3166-1 → JustWatch url_part. Only exceptions listed; all others are just toLowerCase().
const JW_LOCALE_MAP = { GB: 'uk' };
// Full set of JustWatch-supported url_parts (from /content/locales/state).
const JW_SUPPORTED = new Set(['us','de','br','au','nz','ca','uk','za','ie','bs','gf','ba','va','xk','by','dk','bz','cy','cm','gy','ml','ni','cd','mw','tz','pg','zw','az','lv','ec','tw','pk','bg','ru','ch','at','my','sg','fi','hu','gr','co','ua','hn','ee','py','is','pa','uy','do','es','fr','eg','ae','iq','hr','ci','cv','pf','lc','lu','sc','ne','me','mg','mz','ke','ug','tt','tc','zm','sn','jm','lb','ps','mk','cu','ao','ag','sv','dz','ma','ad','al','jo','bh','kw','om','qa','be','jp','kr','sa','ar','it','nl','pt','tr','in','mx','bf','cl','pe','th','se','cz','id','pl','ph','ro','no','bo','bb','cr','td','gh','gq','fj','gg','mt','mu','gt','lt','rs','si','ng','sk','il','ve','md','hk','li','mc','sm','gi','tn','ly','bm','ye']);

const regionName = (code) => state.allRegions.find(r => r.iso_3166_1 === code)?.english_name || code;

function fetchProviders(mt, id, title, date) {
  const token = ++providerToken;
  const isStale = () => token !== providerToken;
  const region = state.userRegion || 'US';
  const slug = hasNonLatinLetters(title) ? '' : slugify(title);
  const jwType = mt === 'movie' ? 'movie' : 'tv-series';
  const jwLocale = (() => { const c = JW_LOCALE_MAP[region] || region.toLowerCase(); return JW_SUPPORTED.has(c) ? c : 'us'; })();
  const jwFallback = slug
    ? `https://www.justwatch.com/${jwLocale}/${jwType}/${slug}`
    : `https://www.justwatch.com/${jwLocale}/search?q=${encodeURIComponent(title)}`;
  const gUrl = `https://www.google.com/search?q=${encodeURIComponent(`${title} ${yearOf(date)} ${mt === 'movie' ? 'movie' : 'TV show'} where to watch`)}`;

  /* The TMDB watch page is JustWatch's data shown on TMDB; without it the
     link falls back to JustWatch itself. */
  const links = (jwUrl, onTmdb) => `
    <div class="provider-row">
      <a href="${jwUrl}" target="_blank" rel="noopener">${state.lowData ? '' : `${onTmdb ? '<img src="TMDB.ico" alt="" width="14" height="14" loading="lazy" decoding="async">' : ''}<img src="justwatch.png" alt="" width="14" height="14" loading="lazy" decoding="async">`}${onTmdb ? 'All options: JustWatch on TMDB' : 'All options on JustWatch'}</a>
      <a href="${escapeAttr(gUrl)}" target="_blank" rel="noopener">${state.lowData ? '' : '<img src="Google.png" alt="" width="14" height="14" loading="lazy" decoding="async">'}Search Google</a>
    </div>`;

  els.detailProviders.innerHTML = loadingHtml('Loading…');
  tmdbJson(`${TMDB}/${mt}/${id}/watch/providers?api_key=${API_KEY}`)
    .then(data => {
      if (isStale()) return;
      const regionData = data.results?.[region];
      /* TMDB's link is interpolated into href, so only take it when it's
         actually a TMDB URL. It's the title's own watch page — tiles link
         there rather than to each service's homepage. */
      const tmdbLink = typeof regionData?.link === 'string' && regionData.link.startsWith('https://www.themoviedb.org/')
        ? regionData.link
        // No data for this region: TMDB's watch page still lists the others.
        : `https://www.themoviedb.org/${mt}/${Number(id)}/watch?locale=${encodeURIComponent(region)}`;
      const jwUrl = escapeAttr(tmdbLink || jwFallback);

      if (!regionData) {
        const others = Object.keys(data.results || {}).filter(c => {
          const x = data.results[c]; return x && (x.flatrate?.length || x.ads?.length || x.rent?.length || x.buy?.length);
        });
        const otherNames = others.map(regionName).sort();
        let html = `<p class="providers-empty">Not available to stream, rent or buy in ${escapeHtml(regionName(region))}.</p>`;
        if (otherNames.length) {
          const sample = otherNames.slice(0, 4).join(', ');
          const more = otherNames.length > 4 ? ` and ${otherNames.length - 4} more` : '';
          html += `
            <div class="vpn-hint">
              <p>Available in ${escapeHtml(sample)}${more}. A VPN can reach those catalogues.</p>
              <button type="button" class="link-btn" id="vpn-more">See all regions</button>
            </div>`;
        }
        els.detailProviders.innerHTML = html + links(jwUrl, !!tmdbLink);
        const btn = qs('#vpn-more', els.detailProviders);
        if (btn) btn.addEventListener('click', () => showInfoOverlay(otherNames));
        return;
      }
      const sections = [
        ['Stream', mergeVariants(regionData.flatrate || [])],
        ['Free with ads', mergeVariants([...(regionData.free || []), ...(regionData.ads || [])])],
        ['Rent or buy', mergeVariants([...(regionData.rent || []), ...(regionData.buy || [])])],
      ].filter(([, list]) => list.length);

      const blocks = sections.map(([h, list]) => `
        <div class="providers-section">
          <h4>${h}</h4>
          <div class="provider-list">
            ${list.map(p => `
              <a class="provider-tile" data-name="${escapeAttr(p.provider_name)}" href="${jwUrl}" target="_blank" rel="noopener" title="${escapeAttr(p.provider_name)}" aria-label="${escapeAttr(p.provider_name)}">
                ${providerImg(p.logo_path, p.provider_name)}
              </a>`).join('')}
          </div>
        </div>`).join('');
      els.detailProviders.innerHTML = (blocks || `<p class="providers-empty">No streaming, rental or purchase options listed.</p>`) + links(jwUrl, !!tmdbLink);
    })
    .catch(() => {
      if (isStale()) return;
      els.detailProviders.innerHTML = `<p class="providers-empty">Couldn’t load streaming options.</p>${links(escapeAttr(jwFallback), false)}`;
    });
}

/* One-time wiring for the overlay's persistent controls. */
function wireDetail() {
  els.detailRegion.addEventListener('change', () => setRegion(els.detailRegion.value, { picked: true }));
  // The region is shared: a change from either select reloads "Where to watch".
  document.addEventListener('region:change', () => {
    if (currentDetail) {
      const it = currentDetail.item;
      fetchProviders(currentDetail.mt, currentDetail.id, it.title || it.name || '', dateOf(it));
    }
  });
  els.detailListBtn.addEventListener('click', () => { if (currentDetail) openListMenu(els.detailListBtn, currentDetail.item); });
  els.detailActions.addEventListener('click', (e) => {
    // Watch anime: miruro search by title (the site has no stable id to link to).
    if (e.target.closest('button.btn-anime') && currentDetail) {
      const title = currentDetail.item.title || currentDetail.item.name || '';
      const query = hasNonLatinLetters(title) ? title : (slugify(title) || title);
      if (query) openWatchUrl(`https://www.miruro.to/search?query=${encodeURIComponent(query)}&type=ANIME&sort=POPULARITY_DESC`);
      return;
    }
    const link = e.target.closest('a.btn-watch');
    // Modified clicks (new tab, save…) go straight through.
    if (!link || adblockSkipped() || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button === 1) return;
    e.preventDefault();
    openWatchUrl(link.href);
  });
  els.adblockContinue.addEventListener('click', () => {
    if (els.adblockDontShow.checked) { try { localStorage.setItem(ADBLOCK_SKIP_KEY, '1'); } catch {} }
    const url = pendingWatchUrl;
    pendingWatchUrl = '';
    hideOverlay(els.adblockOverlay);
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  });
}

export {
  currentDetail, clearCurrentDetail, showDetail, syncCollectionActions, refreshDetailImages,
  renderDetailMeta, renderDetailActions, fetchProviders, wireDetail
};
