import {
  COLLECTION_ACTIONS, applyCollectionAction, collectionKey, getEntry, isActionActive,
  isNewlyReleased, itemFromEntry, patchEntry
} from './collection.js';
import {
  API_KEY, DEFAULT_SORT, ICONS, LANG_NAME_MAP, NO_POSTER, NO_PROFILE, NSFW_KEYWORD_IDS,
  PEOPLE_PREVIEW_MAX, SORT_LABELS, TMDB, TYPE_LABELS, nsfwKeywordCache,
  nsfwLookupInFlight
} from './config.js';
import { entryIcon, entryState, isSaved, openListMenu } from './list-menu.js';
import { autoPagingActive, els, hoverDevice, isLanding, qs, qsa, state } from './state.js';
import { refreshLoadMore } from './theme.js';
import { dateOf, yearOf } from './fields.js';
import { escapeAttr, escapeHtml, formatDate, getMediaType, hasNsfwText, isAnime, isExplicit, isUnreleased, posterImg, profileImg, tmdbJson } from './util.js';

/* ---------- 7. RENDER ---------- */
function setStatus(kind) {
  const s = els.gridStatus;
  s.removeAttribute('data-empty');
  if (kind === 'loading') {
    s.innerHTML = '<span class="spinner"></span><span>Loading…</span>';
  } else if (kind === 'error') {
    s.setAttribute('data-empty', '');
    s.innerHTML = '<strong>Couldn’t load results</strong><span>Check your connection and try again.</span><button type="button" class="btn" data-action="retry">Retry</button>';
  } else if (kind === 'append-error') {
    s.innerHTML = '<span>Couldn’t load more results. Use Load more to try again.</span>';
  } else if (kind === 'searching') {
    /* Nothing survived the client-side filters on the pages pulled so far, but
       TMDB still has more. Distinct from 'empty' so we don't tell the user to
       widen filters that may well match a few pages further in. */
    s.setAttribute('data-empty', '');
    s.innerHTML = autoPagingActive()
      ? '<strong>Still looking…</strong><span>No matches in the results so far — checking further pages.</span>'
      : '<strong>No matches yet</strong><span>Nothing in the results so far — use Load more to keep looking.</span>';
  } else if (kind === 'empty') {
    s.setAttribute('data-empty', '');
    const hint = state.locationOnly
      ? `Try turning off “Only titles streaming here” — nothing matching streams in ${regionName(state.userRegion)}.`
      : 'Try widening the filters or clearing them.';
    s.innerHTML = `<strong>No results</strong><span>${escapeHtml(hint)}</span>`;
  } else if (kind === 'end') {
    s.innerHTML = '<span class="end-of-results">End of results</span>';
  } else if (kind === 'cap') {
    s.innerHTML = '<span class="end-of-results">That’s 1,000 titles — narrow the filters or search to find more.</span>';
  } else {
    s.innerHTML = '';
  }
  refreshLoadMore();
}
const regionName = (code) => state.allRegions.find(r => r.iso_3166_1 === code)?.english_name || code || 'your region';

function sectionHeading() {
  if (state.query) return `Results for “${state.query}”`;
  if (isLanding()) return 'Trending this week';
  return state.type === 'all' ? 'Discover' : (TYPE_LABELS[state.type] || 'Discover');
}

function renderResults({ append = false } = {}) {
  els.sectionTitle.textContent = sectionHeading();
  if (state.query) {
    // "+" only while there are pages left; once paging is done the count is exact.
    const n = state.cache.length;
    els.sectionMeta.textContent = n ? `${n}${state.exhausted ? '' : '+'} ${n === 1 ? 'title' : 'titles'}` : '';
  } else {
    els.sectionMeta.textContent = !isLanding() && state.sort !== DEFAULT_SORT ? `Sorted by ${SORT_LABELS[state.sort].toLowerCase()}` : '';
  }

  // People strip (search-mode only, on first page)
  if (!append && state.personCache.length > 0) {
    els.peopleStrip.hidden = false;
    const preview = state.personCache.slice(0, PEOPLE_PREVIEW_MAX);
    els.peopleGrid.innerHTML = preview.map(p => renderPerson(p)).join('');
    staggerIn(Array.from(els.peopleGrid.children));
    els.seeMorePeople.hidden = state.personCache.length <= PEOPLE_PREVIEW_MAX;
    els.gridSubTitle.hidden = false;
  } else if (!append) {
    els.peopleStrip.hidden = true;
    els.gridSubTitle.hidden = true;
  }

  // Grid
  if (!append) els.grid.innerHTML = '';
  const showRibbon = !state.query && state.sort === 'vote_average.desc';
  const startIdx = append ? els.grid.children.length : 0;
  const newItems = state.cache.slice(startIdx);
  /* The first row is the LCP element; don't lazy-load it. */
  const html = newItems.map((it, i) => renderCard(it, {
    idx: startIdx + i, ribbon: showRibbon, eager: !append && i < 6, showType: state.type === 'all' || state.type === 'anime',
  })).join('');
  els.grid.insertAdjacentHTML('beforeend', html);
  /* Bind only the cards just inserted. Re-walking the whole grid made every
     append O(total), so infinite scroll degraded quadratically. */
  const added = Array.from(els.grid.children).slice(startIdx);
  staggerIn(added);
  attachImageLoaders(added);
  enrichNsfwBadges(newItems);

  if (!append) attachImageLoaders(els.peopleGrid);

  refreshStatus();
}

/* Pick the grid status from the current state. Exported so commitResults can
   re-run it once emptyStreak (which decides "still looking" vs "use Load
   more") has been updated for the page just rendered. */
function refreshStatus() {
  setStatus(
    state.fetchFailed          ? 'error'
    : state.appendFailed       ? 'append-error'
    : state.capped             ? 'cap'
    : state.cache.length       ? (state.exhausted ? 'end' : '')
    : state.exhausted          ? 'empty'
                               : 'searching'
  );
}

/* Entrance stagger, set through the CSSOM rather than a style="" attribute
   (the CSP has no 'unsafe-inline' for styles). Capped so a page's last cards
   don't wait behind the first ones. */
const STAGGER_MAX = 8;
function staggerIn(elements) {
  elements.forEach((el, i) => el.style.setProperty('--i', String(Math.min(i, STAGGER_MAX))));
}

const userLang = (navigator.language || 'en').slice(0, 2).toLowerCase();

/* "Movie", "Show", or one anime token ("Anime film" / "Anime series"), so the
   meta row's separators never split one fact into two. */
function typeLabel(item, mt) {
  if (isAnime(item)) return mt === 'movie' ? 'Anime film' : 'Anime series';
  return mt === 'movie' ? 'Movie' : mt === 'tv' ? 'Show' : '';
}

/* Line 2 of a card: year · ★ rating · type · language. Type only when the
   grid mixes types; language only when it's informative. */
function cardMeta(item, mt, showType) {
  const parts = [];
  const year = yearOf(dateOf(item));
  if (year !== '-') parts.push(`<span class="num">${escapeHtml(year)}</span>`);
  const rating = Number(item.vote_average) || 0;
  if (rating > 0) parts.push(`<span class="star">${ICONS.star}<span class="num">${rating.toFixed(1)}</span></span>`);
  if (showType) { const t = typeLabel(item, mt); if (t) parts.push(`<span>${t}</span>`); }
  const lang = (item.original_language || '').toLowerCase();
  if (lang && (state.language || lang !== userLang)) {
    parts.push(`<span class="card-lang" title="${escapeAttr(LANG_NAME_MAP[lang] || lang.toUpperCase())}">${escapeHtml(lang.toUpperCase())}</span>`);
  }
  return parts.join('<span class="sep" aria-hidden="true">·</span>');
}

/* Touch devices: the six list buttons stay visible on every card (intended).
   Hover devices: one bookmark that opens the list menu, visible at rest only
   when the title is saved (it then shows the saved state's icon). */
function listControls(entry, title) {
  if (!hoverDevice()) {
    const btns = COLLECTION_ACTIONS.map(({ key, label }) => {
      const on = isActionActive(entry, key);
      return `<button type="button" class="card-quick-btn quick-${key}${on ? ' is-active' : ''}" data-coll-action="${key}" aria-label="${escapeAttr(label + ': ' + title)}" aria-pressed="${on ? 'true' : 'false'}">${ICONS[key]}</button>`;
    }).join('');
    return `<div class="card-quick" role="group" aria-label="${escapeAttr('List: ' + title)}">${btns}</div>`;
  }
  const saved = isSaved(entry);
  return `<button type="button" class="card-list-btn${saved ? ' is-saved' : ''}" data-state="${entryState(entry)}" aria-label="${escapeAttr('Add to list: ' + title)}" aria-haspopup="true" aria-expanded="false">${entryIcon(entry)}</button>`;
}

/* A card is a plain <article>; the title is the one real button that opens
   it, stretched over the whole card in CSS. The list controls are sibling
   buttons above that layer — a role="button" card containing buttons was
   unreadable to screen readers and cost 7 tab stops per title. */
function renderCard(item, { idx = 0, ribbon = false, eager = false, showType = true } = {}) {
  const title = item.title || item.name || '';
  const mt    = getMediaType(item);
  const entry = getEntry(item.id, mt) || {};
  const nsfw  = isExplicit(item);
  const showRib = ribbon && idx < 10;
  return `
    <article class="card${nsfw ? ' is-nsfw' : ''}" data-id="${Number(item.id) || 0}" data-type="${escapeAttr(mt)}">
      <div class="card-poster">
        ${showRib ? `<div class="ribbon" aria-hidden="true"><span class="ribbon-tag">Top</span><span class="ribbon-num">${String(idx + 1).padStart(2, '0')}</span></div>` : ''}
        ${state.lowData ? `<span class="poster-fallback" aria-hidden="true">${escapeHtml(title)}</span>` : posterImg(item.poster_path, '', { eager })}
        ${nsfw && state.adultOnly ? '<span class="card-adult">18+</span>' : ''}
        ${isNewlyReleased(entry) ? newTag(title) : ''}
        ${!isNewlyReleased(entry) && isUnreleased(item) ? `<span class="card-upcoming" title="${escapeAttr('Out ' + formatDate(dateOf(item)))}">${mt === 'tv' ? 'Upcoming series' : 'Unreleased'}</span>` : ''}
        ${listControls(entry, title)}
      </div>
      <h3 class="card-title"><button type="button" class="card-open">${escapeHtml(title)}</button></h3>
      <div class="card-meta">${cardMeta(item, mt, showType)}</div>
    </article>`;
}

/* "Newly released": saved before release, out now. Removable — the ×
   dismisses it for good. */
const newTag = (title) => `<button type="button" class="card-new" aria-label="${escapeAttr(`Newly released. Remove this tag from ${title}`)}">Newly released<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"></path></svg></button>`;

const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();

function renderPerson(p, role = '') {
  const name = p.name || '';
  return `
    <article class="person-card" data-id="${Number(p.id) || 0}" tabindex="0" role="button" aria-label="${escapeAttr(role ? `${name}, ${role}` : name)}">
      <div class="person-photo">${state.lowData ? `<span class="poster-fallback" aria-hidden="true">${escapeHtml(initials(name))}</span>` : profileImg(p.profile_path, '')}</div>
      <span class="person-name">${escapeHtml(name)}</span>
      ${role ? `<span class="person-role">${escapeHtml(role)}</span>` : ''}
    </article>`;
}

/* Accepts a container or a list of freshly-inserted elements, so callers that
   only added a page of cards don't pay to re-scan the ones already bound. */
function attachImageLoaders(root) {
  if (!root) return;
  const imgs = Array.isArray(root) ? root.flatMap(el => qsa('img', el)) : qsa('img', root);
  imgs.forEach(img => {
    /* Key the bind by the current src, not a boolean - the detail overlay
       reuses the same <img> elements across opens, so a boolean flag would
       prevent re-binding when src changes, leaving the new image stuck at
       opacity 0. Property handlers (onload/onerror) replace each other on
       rebind instead of stacking listeners. */
    if (img.dataset.loadBoundFor === img.src) return;
    img.dataset.loadBoundFor = img.src;
    delete img.dataset.errored;

    const done = () => img.classList.add('loaded');
    const onError = () => {
      if (img.dataset.errored) { done(); return; }
      img.dataset.errored = '1';
      const fallback = img.closest('.person-photo') ? NO_PROFILE : NO_POSTER;
      img.src = fallback;
      img.dataset.loadBoundFor = fallback;
      img.onload  = done;
      img.onerror = done;
    };

    /* The browser may already be done with this src by the time we hook up
       (img tags start loading at parse time). complete means "done";
       naturalWidth tells success from failure. */
    if (img.complete) {
      img.naturalWidth > 0 ? done() : onError();
    } else {
      img.onload  = done;
      img.onerror = onError;
    }
  });
}

/* Lazy NSFW keyword enrichment. Search/discover responses don't carry
   keywords, so for plausible candidates (anime — where soft-NSFW slips
   through) we fetch /keywords, cache the verdict, and mark the live card.
   Run when the browser is idle, a few at a time, so it never competes with
   the paint that just happened or with the poster images. */
const onIdle = (fn) => (window.requestIdleCallback || ((f) => setTimeout(f, 200)))(fn);

function enrichNsfwBadges(items) {
  if (!Array.isArray(items) || !items.length) return;
  const pending = [];
  items.forEach(item => {
    if (!item || !item.id) return;
    const key = collectionKey(item.id, getMediaType(item));
    if (hasNsfwText(item) || item.adult || nsfwKeywordCache.get(key) === true) {
      paintNsfwOnCard(item);
      return;
    }
    if (nsfwKeywordCache.has(key)) return;            // cached as not-NSFW
    if (nsfwLookupInFlight.has(key)) return;
    if (!isAnime(item)) return;
    nsfwLookupInFlight.add(key);
    pending.push([key, item]);
  });
  if (!pending.length) return;
  onIdle(() => runNsfwLookups(pending));
}

const NSFW_LOOKUP_CONCURRENCY = 4;
function runNsfwLookups(queue) {
  let i = 0;
  const next = () => {
    if (i >= queue.length) return;
    const [key, item] = queue[i++];
    const mt = getMediaType(item);
    tmdbJson(`${TMDB}/${mt}/${item.id}/keywords?api_key=${API_KEY}`)
      .then(d => {
        const list = (mt === 'movie' ? d.keywords : d.results) || [];
        const flagged = list.some(k => NSFW_KEYWORD_IDS.has(k.id));
        nsfwKeywordCache.set(key, flagged);
        if (flagged) paintNsfwOnCard(item);
        /* With NSFW off the result set is meant to exclude these; the fetch-time
           filter couldn't know yet, so drop it now. Cache and grid are removed
           together so append indices (grid.children ↔ cache) stay aligned. */
        if (flagged && !state.adultOnly) removeFromGrid(item);
      })
      .catch(() => {})
      .finally(() => { nsfwLookupInFlight.delete(key); next(); });
  };
  for (let n = 0; n < Math.min(NSFW_LOOKUP_CONCURRENCY, queue.length); n++) next();
}

function removeFromGrid(item) {
  const mt = getMediaType(item);
  const idx = state.cache.findIndex(x => x.id === item.id && getMediaType(x) === mt);
  if (idx === -1) return;
  const card = els.grid.children[idx];
  if (!card || Number(card.dataset.id) !== item.id || card.dataset.type !== mt) return;  // out of sync: leave it
  state.cache.splice(idx, 1);
  card.remove();
  // Top-rated ribbons are positional; close the gap the removal left.
  qsa('.ribbon-num', els.grid).forEach(el => {
    const rank = Array.prototype.indexOf.call(els.grid.children, el.closest('.card')) + 1;
    el.textContent = String(rank).padStart(2, '0');
    if (rank > 10) el.closest('.ribbon').remove();
  });
}

/* Mark a card NSFW, and show the 18+ badge when the NSFW filter is on.
   Idempotent; createElement/textContent only. */
function paintNsfwOnCard(item) {
  const mt = getMediaType(item);
  qsa(`.card[data-id="${CSS.escape(String(item.id))}"][data-type="${CSS.escape(mt)}"]`).forEach(card => {
    card.classList.add('is-nsfw');
    if (!state.adultOnly) return;
    const poster = qs('.card-poster', card);
    if (!poster || qs('.card-adult', poster)) return;
    const badge = document.createElement('span');
    badge.className = 'card-adult';
    badge.textContent = '18+';
    poster.appendChild(badge);
  });
}


/* Look up a TMDB-shaped item by id+type from any source: current grid cache,
   detail-override map, or the saved collection (rebuilt as a sparse stub).
   Used by the card list controls since cards can come from anywhere. */
function findItem(id, mt) {
  const fromCache = state.cache.find(x => x.id === id && getMediaType(x) === mt);
  if (fromCache) return fromCache;
  const e = getEntry(id, mt);
  return state.detailOverrides[collectionKey(id, mt)] || (e ? itemFromEntry(e) : null);
}

/* Click handler for a card's list controls (six quick buttons on touch, the
   bookmark on hover devices). Returns true if it handled the event so the
   caller skips opening the card. */
function handleCollectionActionClick(e) {
  const btn = e.target.closest('.card-quick-btn, .card-list-btn, .card-new');
  if (!btn) return false;
  e.stopPropagation();
  e.preventDefault();
  const card = btn.closest('.card');
  if (!card) return true;
  if (btn.classList.contains('card-new')) {
    patchEntry(collectionKey(Number(card.dataset.id), card.dataset.type), { newDismissed: true });
    return true;
  }
  const item = findItem(Number(card.dataset.id), card.dataset.type);
  if (!item) return true;
  if (btn.classList.contains('card-list-btn')) openListMenu(btn, item);
  else applyCollectionAction(item, btn.dataset.collAction);
  return true;
}

/* Re-sync list controls on cards after a collection mutation, in place.
   `key` limits the walk to the one entry that changed (`${mediaType}:${id}`);
   without it every card ever loaded was touched (and its aria state dirtied)
   on each click. Callers omit it for wholesale changes (import, cross-tab). */
function refreshCardStates(root = document, key = null) {
  let cards;
  if (key) {
    const sep = key.indexOf(':');
    const sel = `.card[data-type="${CSS.escape(key.slice(0, sep))}"][data-id="${CSS.escape(key.slice(sep + 1))}"]`;
    cards = qsa(sel, root);
  } else {
    cards = qsa('.card', root);
  }
  cards.forEach(card => {
    const entry = getEntry(Number(card.dataset.id), card.dataset.type) || {};
    qsa('.card-quick-btn', card).forEach(btn => {
      const on = isActionActive(entry, btn.dataset.collAction);
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (!isNewlyReleased(entry)) qs('.card-new', card)?.remove();
    const listBtn = qs('.card-list-btn', card);
    if (listBtn) {
      listBtn.classList.toggle('is-saved', isSaved(entry));
      listBtn.dataset.state = entryState(entry);
      listBtn.innerHTML = entryIcon(entry);
    }
  });
}

export {
  setStatus, refreshStatus, renderResults, renderCard, renderPerson, staggerIn, attachImageLoaders,
  enrichNsfwBadges, paintNsfwOnCard, findItem, handleCollectionActionClick, refreshCardStates
};
