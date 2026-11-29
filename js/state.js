import { DEFAULT_SORT } from './config.js';

/* ---------- 2. STATE + REFS ---------- */
const state = {
  page: 1,
  query: '',
  type: 'all',           // 'all' | 'movie' | 'tv' | 'anime'
  sort: DEFAULT_SORT,
  yearMin: 0,
  yearMax: new Date().getFullYear(),
  ratingMin: 0,
  ratingMax: 10,
  servicesAll: true,
  serviceVals: [],       // selected provider ids (raw, '|' splits expanded later)
  language: '',          // ISO 639-1 code or '' for any
  locationOnly: false,   // "Only titles streaming here"
  adultOnly: false,
  releasedOnly: false,   // hide titles whose release / first-air date is still in the future
  userRegion: '',        // the one region (ISO 3166-1) used by filters and "Where to watch"
  regionPicked: false,   // user chose the region; detection no longer overrides it
  allRegions: [],
  theme: 'system',
  notifyReleases: true,  // heads-up when a title saved before release comes out       // 'system' | 'light' | 'dark'
  cache: [],             // current media list
  personCache: [],       // current people (search only)
  loading: false,
  exhausted: false,
  fetchFailed: false,    // last fetch failed outright (network/HTTP), vs. legitimately returning nothing
  hasFetched: false,     // a fetch has completed at least once — gates paging without requiring a non-empty grid
  appendFailed: false,   // the last append failed; Load more doubles as retry
  emptyStreak: 0,        // consecutive fetches that added nothing; caps auto-paging through filtered-out pages
  capped: false,         // the grid hit MAX_GRID_CARDS; paging stops
  autoLoad: true,        // when off, show a Load More button instead of infinite scroll
  autoLoadBeforeLowData: null, // auto-load setting to restore when low-data is turned off
  lowData: false,        // when on, no <img> rendered anywhere; title tiles instead, autoLoad forced off
  detailOverrides: {},   // {`${mt}:${id}`: minimal item} - lets showDetail open items not in cache (e.g. from collection)
};

/* Infinite scroll is on and hasn't hit a run of empty pages. */
const EMPTY_STREAK_MAX = 3;
const autoPagingActive = () => state.autoLoad && state.emptyStreak < EMPTY_STREAK_MAX && !state.appendFailed;

/* The landing state: no search and every filter at its default. It shows
   TMDB's weekly trending list instead of Discover (trending takes no filters,
   and with none set, none are ignored). */
function isLanding() {
  return !state.query && state.type === 'all' && state.servicesAll && !state.language
    && state.yearMin === 0 && state.yearMax >= new Date().getFullYear()
    && state.ratingMin === 0 && state.ratingMax === 10
    && state.sort === DEFAULT_SORT && !state.locationOnly && !state.adultOnly;
}

const $  = (id) => document.getElementById(id);
const qs = (sel, root=document) => root.querySelector(sel);
const qsa = (sel, root=document) => Array.from(root.querySelectorAll(sel));

const els = {
  siteHeader:    $('site-header'),
  searchForm:    $('search-form'),
  searchInput:   $('search-input'),
  clearBtn:      $('clear-btn'),
  settingsBtn:   $('settings-btn'),
  settingsMenu:  $('settings-menu'),
  autoloadToggle:$('autoload-toggle'),
  lowdataToggle: $('lowdata-toggle'),
  notifyToggle:  $('notify-toggle'),
  toast:         $('toast'),
  toastText:     $('toast-text'),
  toastOpen:     $('toast-open'),
  toastClose:    $('toast-close'),
  loadMoreBtn:   $('load-more'),
  filters:       $('filters'),
  filtersToggle: $('filters-toggle'),
  filtersCount:  $('filters-count'),
  filtersSheet:  $('filters-sheet'),
  sheetDone:     $('sheet-done'),
  chipRail:      $('chip-rail'),
  scrollL:       $('scroll-l'),
  scrollR:       $('scroll-r'),
  pills:         $('pills'),
  yearMin:       $('year-min'),
  yearMax:       $('year-max'),
  yearReset:     $('year-reset'),
  ratingMin:     $('rating-min'),
  ratingMax:     $('rating-max'),
  ratingMinVal:  $('rating-min-val'),
  ratingMaxVal:  $('rating-max-val'),
  ratingReset:   $('rating-reset'),
  serviceAll:    $('service-all'),
  servicesPanel: $('services-panel'),
  languagePanel: $('language-panel'),
  regionSelect:  $('region-select'),
  locationOnly:  $('location-only'),
  adultOnly:     $('adult-only'),
  releasedOnly:  $('released-only'),
  progress:      $('progress'),
  sectionTitle:  $('section-title'),
  sectionMeta:   $('section-meta'),
  peopleStrip:   $('people-strip'),
  peopleGrid:    $('people-grid'),
  seeMorePeople: $('see-more-people'),
  gridSubTitle:  $('grid-sub-title'),
  grid:          $('grid'),
  gridStatus:    $('grid-status'),
  sentinel:      $('sentinel'),
  // overlays
  detailOverlay:    $('detail-overlay'),
  detailClose:      $('detail-close'),
  detailBackdropImg:$('detail-backdrop-img'),
  detailPoster:     $('detail-poster'),
  detailPosterFallback: $('detail-poster-fallback'),
  detailTitle:      $('detail-title'),
  detailMeta:       $('detail-meta'),
  detailOverview:   $('detail-overview'),
  detailRegion:     $('detail-region'),
  detailProviders:  $('detail-providers'),
  detailActions:    $('detail-actions'),
  adblockOverlay:   $('adblock-overlay'),
  adblockClose:     $('adblock-close'),
  adblockContinue:  $('adblock-continue'),
  adblockDontShow:  $('adblock-dont-show'),
  detailListBtn:    $('detail-list-btn'),
  detailListLabel:  $('detail-list-label'),
  detailCast:       $('detail-cast'),
  seeMoreCast:      $('see-more-cast'),
  detailFacts:      $('detail-facts'),
  detailFactsList:  $('detail-facts-list'),
  actorOverlay:     $('actor-overlay'),
  actorClose:       $('actor-close'),
  actorContent:     $('actor-content'),
  castGridOverlay:  $('cast-grid-overlay'),
  castGridClose:    $('cast-grid-close'),
  castGridContent:  $('cast-grid-content'),
  infoOverlay:      $('info-overlay'),
  infoClose:        $('info-close'),
  infoContent:      $('info-content'),
  collectionBtn:    $('collection-btn'),
  collectionCount:  $('collection-count'),
  collectionOverlay:$('collection-overlay'),
  collectionClose:  $('collection-close'),
  collectionTabs:   $('collection-tabs'),
  collectionStatus: $('collection-status'),
  collectionBody:   $('collection-body'),
  collectionImport: $('collection-import'),
  collectionExport: $('collection-export'),
  collectionImportInput: $('collection-import-input'),
  listMenu:         $('list-menu'),
};

/* Hover-capable pointer (mouse/trackpad). Cards on touch devices keep all six
   list buttons visible (intentional); hover devices get one bookmark button
   that opens the shared list menu. */
const hoverDevice = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches;

export {
  state, $, qs, qsa, els, autoPagingActive, isLanding, hoverDevice
};
