/* =====================================================================
   Stash - entry point
   Loaded by index.html as <script type="module">, which pulls in the whole
   graph below:

     trusted-types  - default Trusted Types policy; side-effect only, must be first
     config         - API key, endpoints, services, genre/language tables, icons
     state          - module-level `state` object + cached DOM refs (`els`)
     util           - escaping, tmdbJson, image URLs, slugs
     prefs          - localStorage prefs save/load
     collection     - the list store (status + opinion), import merge
     list-menu      - the shared "Add to list" popover
     geo            - country detection (timezone first) + region list
     api            - trending / search / discover dispatch, paging
     render         - grid cards, people, NSFW badges, grid status
     filters        - chips, pills, region, year fields, phone sheet, search box
     detail         - detail overlay: meta, where to watch, trailer/watch, cast
     people         - person overlay + full cast grid
     info-overlay   - regions + VPN list
     collection-ui  - the "My list" overlay, tabs, import/export
     router         - ?q= and #/… deep links, Back closes overlays
     scroll         - IntersectionObserver for infinite scroll
     overlays       - shared show/hide/close helpers, modal focus handling
     theme          - settings menu: theme, auto-load, low-data
     main           - init: wires everything up on DOMContentLoaded

   Cross-module rule: ES module imports are read-only bindings, so a module
   that owns mutable state exposes a setter rather than being assigned to.
   ===================================================================== */

/* Side-effect import: registers the Trusted Types default policy. First, so
   the policy exists before anything else can touch innerHTML. */
import './trusted-types.js';

import { fetchMedia } from './api.js';
import {
  COLLECTION_KEY, collectionKey, getCounts, invalidateCollectionCache
} from './collection.js';
import {
  exportCollection, getCollectionTab, importCollection, openCollection,
  openDetailFromCollection, renderCollectionBody, setCollectionTab, syncCollectionBody,
  updateCollectionCounts, updateCollectionTabActive
} from './collection-ui.js';
import { currentDetail, showDetail, syncCollectionActions, wireDetail } from './detail.js';
import {
  buildLanguageRadios, buildRegionOptions, buildServiceCheckboxes, runQueryChange,
  setLanguage, setRatingRange, setRegion, setSort, setType, setYearRange,
  syncRegionUI, syncServicesFromUI, updatePills, wireFilters
} from './filters.js';
import { fetchCountry } from './geo.js';
import { wireListMenu } from './list-menu.js';
import { wireLogo } from './logo.js';
import { wireReleases } from './releases.js';
import { closeOverlay, closeTopOverlay, hideOverlay, wireOverlay } from './overlays.js';
import { getCurrentActorId, showActor, showCastGrid } from './people.js';
import { loadPrefs, savePrefs } from './prefs.js';
import { handleCollectionActionClick, refreshCardStates } from './render.js';
import { initRouter } from './router.js';
import { io } from './scroll.js';
import { els, qsa, state } from './state.js';
import { applyAutoLoadUI, applyLowDataUI, applyTheme, refreshLoadMore, wireSettings } from './theme.js';

/* ---------- 16. INIT ---------- */
function loadSavedPrefs() {
  const prefs = loadPrefs();
  const cy = new Date().getFullYear();
  applyTheme(prefs?.theme || 'system');
  setType(prefs?.type || 'all');
  if (!prefs) {
    setSort(state.sort);
    setYearRange(0, cy);
    setRatingRange(0, 10);
    setLanguage('');
    syncServicesFromUI();
    return null;
  }
  if (prefs.sort) setSort(prefs.sort);
  /* "Now" is saved as null. Older prefs saved it as that year's number, so
     anything at or past the year it was saved in also means Now; legacy prefs
     have no savedYear, and last year is far more likely a stale "Now" than a
     deliberate "…–last year" filter. */
  const yearMaxIsNow = prefs.yearMax == null || prefs.yearMax >= (prefs.savedYear || cy - 1);
  setYearRange(prefs.yearMin || 0, yearMaxIsNow ? cy : prefs.yearMax);
  if (prefs.ratingMin != null && prefs.ratingMax != null) setRatingRange(prefs.ratingMin, prefs.ratingMax);
  else setRatingRange(0, 10);
  /* Last region, so a saved region filter applies on the first fetch instead
     of refetching once detection finishes. */
  if (typeof prefs.region === 'string' && /^[A-Z]{2}$/.test(prefs.region)) state.userRegion = prefs.region;
  state.regionPicked = prefs.regionPicked === true;
  if (prefs.adultOnly)    { els.adultOnly.checked = true; state.adultOnly = true; }
  if (prefs.releasedOnly) { els.releasedOnly.checked = true; state.releasedOnly = true; }
  if (prefs.locationOnly) { els.locationOnly.checked = true; state.locationOnly = true; }
  if (prefs.servicesAll === false && Array.isArray(prefs.serviceVals) && prefs.serviceVals.length) {
    qsa('#services-panel input[type="checkbox"]').forEach(c => { c.checked = prefs.serviceVals.includes(c.value); });
  }
  syncServicesFromUI();
  setLanguage(typeof prefs.language === 'string' ? prefs.language : '');
  if (prefs.autoLoad === false) state.autoLoad = false;
  if (prefs.lowData === true)   state.lowData  = true;
  if (prefs.notifyReleases === false) state.notifyReleases = false;
  if (typeof prefs.autoLoadBeforeLowData === 'boolean') state.autoLoadBeforeLowData = prefs.autoLoadBeforeLowData;
  return prefs;
}

/* Keep the router's view of overlays in step with the URL: close what's above
   the target, open the target if it isn't already showing. */
function syncOverlays(route) {
  const isOpen = (el) => el.classList.contains('active');
  const close = (...list) => list.forEach(el => { if (isOpen(el)) closeOverlay(el, { fromRoute: true }); });
  const { collectionOverlay: list, detailOverlay: detail, actorOverlay: actor, castGridOverlay: cast, infoOverlay: info } = els;
  if (!route) { close(info, cast, actor, detail, list); return; }
  if (route.kind === 'list') {
    close(info, cast, actor, detail);
    if (!isOpen(list)) openCollection({ fromRoute: true });
  } else if (route.kind === 'movie' || route.kind === 'tv') {
    close(info, cast, actor);
    if (!isOpen(detail) || currentDetail?.id !== route.id || currentDetail?.mt !== route.kind) {
      showDetail(route.id, route.kind, { fromRoute: true });
    }
  } else if (route.kind === 'person') {
    close(info, cast);
    if (!isOpen(actor) || getCurrentActorId() !== route.id) showActor(route.id, { fromRoute: true });
  }
}

/* Phones: the header slides away while scrolling down and comes back on the
   way up, so the sticky Filters bar is all that stays pinned. */
function wireHeaderAutoHide() {
  const mq = window.matchMedia('(max-width: 760px)');
  let lastY = window.scrollY, queued = false;
  window.addEventListener('scroll', () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const y = window.scrollY;
      const hide = mq.matches && y > 120 && y > lastY;
      if (Math.abs(y - lastY) > 4) document.body.classList.toggle('header-hidden', hide);
      lastY = y;
    });
  }, { passive: true });
}

function init() {
  buildServiceCheckboxes();
  buildLanguageRadios();
  const prefs = loadSavedPrefs();
  applyAutoLoadUI();
  applyLowDataUI();
  // Low-data forces auto-load off (each further page is an explicit click).
  if (state.lowData && state.autoLoad) { state.autoLoadBeforeLowData ??= true; state.autoLoad = false; applyAutoLoadUI(); }
  // Rewrite loaded prefs in the current format (migrates a numeric "Now").
  if (prefs) savePrefs();

  /* Region: the saved one, else a detected default. Detection only fills in
     a default — a region the user picked is never overridden. */
  syncRegionUI();
  buildRegionOptions();
  if (!state.regionPicked) {
    fetchCountry().then(c => {
      if (state.regionPicked) return;
      if (!state.userRegion) { state.userRegion = c; syncRegionUI(); savePrefs(); updatePills(); }
      else if (c !== state.userRegion) setRegion(c);
    });
  }

  wireFilters();
  wireSettings();
  wireDetail();
  wireListMenu();
  wireLogo();
  wireReleases({ openList: () => openCollection() });
  wireHeaderAutoHide();

  els.loadMoreBtn.addEventListener('click', () => {
    if (state.loading || state.exhausted) return;
    state.page++;
    fetchMedia(true);
  });
  // Retry after a failed first page (button lives in the grid status).
  els.gridStatus.addEventListener('click', (e) => {
    if (!e.target.closest('[data-action="retry"]')) return;
    /* The Retry button is replaced by the loading status; keep focus on the
       (live) status region instead of dropping it to <body>. */
    els.gridStatus.tabIndex = -1;
    els.gridStatus.focus({ preventScroll: true });
    state.page = 1;
    state.exhausted = false;
    fetchMedia(false);
  });

  /* Media cards: a click anywhere on the card opens it (the title button is
     stretched over it and handles keyboard natively); list controls swallow
     their own clicks. Person and credit cards are role="button" articles, so
     they also need Enter/Space. */
  const wireCards = (root, open) => root.addEventListener('click', (e) => {
    if (handleCollectionActionClick(e)) return;
    const card = e.target.closest('.card');
    if (card) open(Number(card.dataset.id), card.dataset.type);
  });
  wireCards(els.grid, showDetail);
  wireCards(els.collectionBody, openDetailFromCollection);

  const wireRoleButtons = (root, selector, open) => {
    root.addEventListener('click', (e) => { const el = e.target.closest(selector); if (el) open(el); });
    root.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const el = e.target.closest(selector);
      if (el && el === e.target) { e.preventDefault(); open(el); }
    });
  };
  const openPerson = (p) => showActor(Number(p.dataset.id));
  wireRoleButtons(els.peopleGrid, '.person-card', openPerson);
  wireRoleButtons(els.detailCast, '.person-card', openPerson);
  wireRoleButtons(els.castGridContent, '.person-card', (p) => {
    hideOverlay(els.castGridOverlay);
    openPerson(p);
  });
  els.seeMorePeople.addEventListener('click', () => showCastGrid(state.personCache, false));

  // Person overlay: a credit opens that title's detail (no modal stacking).
  wireRoleButtons(els.actorContent, '.credit-card', (card) => {
    const id = Number(card.dataset.id);
    const mt = card.dataset.type;
    if (!id || (mt !== 'movie' && mt !== 'tv')) return;
    const title = card.dataset.title || '';
    const date  = card.dataset.date || '';
    state.detailOverrides[collectionKey(id, mt)] = {
      id, media_type: mt, title, name: title,
      poster_path: card.dataset.poster || '',
      release_date:   mt === 'movie' ? date : '',
      first_air_date: mt === 'tv'    ? date : '',
    };
    hideOverlay(els.actorOverlay);
    showDetail(id, mt);
  });

  // Overlay close handlers (button + backdrop); Escape unwinds the stack.
  wireOverlay(els.detailOverlay,     els.detailClose);
  wireOverlay(els.actorOverlay,      els.actorClose);
  wireOverlay(els.castGridOverlay,   els.castGridClose);
  wireOverlay(els.infoOverlay,       els.infoClose);
  wireOverlay(els.collectionOverlay, els.collectionClose);
  wireOverlay(els.adblockOverlay,    els.adblockClose);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeTopOverlay(); });

  // My list: open, import/export, tabs
  els.collectionBtn.addEventListener('click', () => openCollection());
  els.collectionExport.addEventListener('click', exportCollection);
  els.collectionImport.addEventListener('click', () => els.collectionImportInput.click());
  els.collectionImportInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    importCollection(file);
    e.target.value = ''; // allow re-importing the same file
  });
  const selectTab = (tab) => {
    if (!tab || tab.dataset.tab === getCollectionTab()) return;
    setCollectionTab(tab.dataset.tab);
    updateCollectionTabActive();   // cheap: class swap only
    renderCollectionBody();        // body content needs new filter
  };
  els.collectionTabs.addEventListener('click', (e) => selectTab(e.target.closest('[data-tab]')));
  // Tabs pattern: arrow keys move and select, Home/End jump.
  els.collectionTabs.addEventListener('keydown', (e) => {
    const tabs = qsa('.coll-tab', els.collectionTabs);
    const i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    let next = null;
    if (e.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length];
    else if (e.key === 'ArrowLeft') next = tabs[(i - 1 + tabs.length) % tabs.length];
    else if (e.key === 'Home') next = tabs[0];
    else if (e.key === 'End') next = tabs[tabs.length - 1];
    if (!next) return;
    e.preventDefault();
    next.focus();
    selectTab(next);
  });

  // collection:change → re-sync every surface that shows list state
  document.addEventListener('collection:change', (ev) => {
    /* `key` is set for single-entry mutations, so the re-sync touches one card
       instead of every card on the page. */
    const key = ev.detail?.key || null;
    const c = getCounts();
    els.collectionCount.hidden = c.total === 0;
    els.collectionCount.textContent = c.total > 99 ? '99+' : String(c.total);
    // The button's aria-label overrides the badge text, so carry the count in it.
    els.collectionBtn.setAttribute('aria-label', c.total ? `My list, ${c.total} saved` : 'My list');
    refreshCardStates(els.grid, key);
    if (currentDetail) syncCollectionActions(currentDetail.item);
    if (els.collectionOverlay.classList.contains('active')) {
      // In-place: only the cards entering or leaving the tab are touched.
      updateCollectionCounts();
      syncCollectionBody(key);
    }
  });
  /* Another tab wrote the list — drop our memoised copy and re-sync.
     `storage` only fires in *other* tabs, so this can't loop. */
  window.addEventListener('storage', (e) => {
    if (e.key !== null && e.key !== COLLECTION_KEY) return;
    invalidateCollectionCache();
    document.dispatchEvent(new CustomEvent('collection:change'));
  });
  document.dispatchEvent(new CustomEvent('collection:change'));

  io.observe(els.sentinel);
  updatePills();
  refreshLoadMore();

  /* Deep links. A ?q= in the URL runs that search (which fetches); otherwise
     the first fetch happens here. */
  initRouter({
    syncQuery: (q) => {
      if (q === state.query) return;
      els.searchInput.value = q;
      els.clearBtn.classList.toggle('visible', !!q);
      runQueryChange(q, { fromUrl: true });
    },
    syncOverlays,
  });
  if (!state.hasFetched && !state.loading) fetchMedia(false);
}

document.addEventListener('DOMContentLoaded', init);
