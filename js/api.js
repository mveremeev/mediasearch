import {
  ANIME_GENRE_ID, ANIME_LANG, API_KEY, DEFAULT_SORT, DISCOVER_TYPES, MAX_GRID_CARDS, MAX_PAGE,
  NSFW_BLOCK_KEYWORDS, SERVICES, SORT_COMPARATORS, TMDB
} from './config.js';
import { refreshStatus, renderResults, setStatus } from './render.js';
import { recheckSentinel } from './scroll.js';
import { els, isLanding, state } from './state.js';
import { dateOf, yearOf } from './fields.js';
import { isAnime, isExplicit, isUnreleased, tmdbJson, todayIso } from './util.js';

/* ---------- 6. FETCH DISPATCH ---------- */
function buildDiscoverParams(mediaType) {
  const p = new URLSearchParams();
  p.set('api_key', API_KEY);
  p.set('page', state.page);
  p.set('include_adult', state.adultOnly);
  p.set('sort_by', discoverSort(mediaType));

  // NSFW off → block known explicit-content keywords at the API layer.
  if (!state.adultOnly) p.set('without_keywords', NSFW_BLOCK_KEYWORDS);

  // Anime mode injects genres + lang regardless of underlying mediaType
  if (state.type === 'anime') {
    p.set('with_genres', String(ANIME_GENRE_ID));
    p.set('with_original_language', ANIME_LANG);
  }

  // Original-language filter - set/overrides anime's 'ja' default when chosen.
  if (state.language) p.set('with_original_language', state.language);

  // Year range (segment 0 means "All", skip .gte)
  if (state.yearMin > 0) {
    if (mediaType === 'movie') p.set('primary_release_date.gte', `${state.yearMin}-01-01`);
    else                       p.set('first_air_date.gte', `${state.yearMin}-01-01`);
  }
  const cy = new Date().getFullYear();
  const dateLte = mediaType === 'movie' ? 'primary_release_date.lte' : 'first_air_date.lte';
  if (state.yearMax < cy) p.set(dateLte, `${state.yearMax}-12-31`);
  /* Newest with no upper bound surfaces placeholder records dated years ahead
     (2099, 2035…), so cap it at today. */
  else if (state.sort === 'primary_release_date.desc' || state.releasedOnly) p.set(dateLte, todayIso());

  // Rating range
  if (state.ratingMin > 0)  p.set('vote_average.gte', state.ratingMin);
  if (state.ratingMax < 10) p.set('vote_average.lte', state.ratingMax);
  /* A minimum rating without a vote floor fills the grid with titles that
     have one or two 10/10 votes. Top rated needs a much higher floor, or its
     "Top 01" ribbons go to obscure titles with a few dozen votes; shows get
     far fewer votes than films, so their floor is lower. */
  if (state.sort === 'vote_average.desc') p.set('vote_count.gte', mediaType === 'movie' ? '500' : '200');
  else if (state.ratingMin > 0)           p.set('vote_count.gte', '20');

  // Providers + region
  const expandedProviders = state.servicesAll ? '' : expandProviders(state.serviceVals);
  if (expandedProviders) {
    // Services are always looked up in the selected region (was: US unless "My location").
    p.set('watch_region', state.userRegion || 'US');
    p.set('with_watch_providers', expandedProviders);
    p.set('with_watch_monetization_types', 'flatrate|free|ads|rent|buy');
  } else if (state.locationOnly && state.userRegion) {
    p.set('watch_region', state.userRegion);
    p.set('with_watch_monetization_types', 'flatrate|free|ads|rent|buy');
  }

  return p.toString();
}
/* /discover/tv has no primary_release_date or revenue sort and silently falls
   back to popularity for them, so translate the shared sort keys per endpoint. */
function discoverSort(mediaType) {
  if (mediaType !== 'tv') return state.sort;
  if (state.sort.startsWith('primary_release_date.')) return state.sort.replace('primary_release_date', 'first_air_date');
  if (state.sort === 'revenue.desc') return DEFAULT_SORT;
  return state.sort;
}
function expandProviders(vals) {
  const set = new Set();
  vals.forEach(v => {
    const svc = SERVICES.find(s => s.v === v);
    const raw = svc?.p || v;
    raw.split('|').forEach(x => x && set.add(x.trim()));
  });
  return Array.from(set).join('|');
}
function buildSearchParams(page = state.page) {
  const p = new URLSearchParams();
  p.set('api_key', API_KEY);
  p.set('page', page);
  p.set('include_adult', state.adultOnly);
  p.set('query', state.query);
  /* No year param. TMDB's search endpoints cannot express a range: `year` is an
     exact match (search/movie?query=freefall&year=1994 returns only the 1994
     title, not everything up to it), and /search/multi — what Type:All uses —
     ignores it outright. The range is applied client-side in applySearchFilters
     instead. The old code sent `year=yearMax` only when yearMax < the current
     year, so "2025-Now" sent nothing and yearMin was never sent at all. */
  if (state.locationOnly && state.userRegion) p.set('region', state.userRegion);
  return p.toString();
}

const currentYear = () => new Date().getFullYear();
/* A range covering everything is not a filter — skip the work and keep
   undated titles visible. */
const yearFilterActive = () => state.yearMin > 0 || state.yearMax < currentYear();
function inYearRange(item) {
  const y = Number(yearOf(dateOf(item)));
  /* yearOf returns '-' for a missing date, so this is NaN. Drop undated titles
     while a range is active, matching discover: TMDB's date.gte/lte exclude
     null-dated records server-side too. */
  if (!Number.isFinite(y)) return false;
  return y >= state.yearMin && y <= state.yearMax;
}

/* `fetchGen` identifies the result set currently on screen. Every reset (new
   query or filter) bumps it, and each request carries the generation it was
   started under, so a response for the previous query/filters that lands late
   is dropped instead of being painted into — or appended onto — the new grid. */
let lastFetchAt = 0, pendingTimer = null, pendingAppend = true, fetchGen = 0;
function fetchMedia(append=false) {
  // Throttle: at most one request per 400ms
  const now = Date.now();
  const wait = Math.max(0, 400 - (now - lastFetchAt));
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    /* A pending reset must win over a later append, or the new filters' page 1
       is never requested. */
    if (append && !pendingAppend) { append = false; state.page = 1; }
  }
  if (!append) fetchGen++;
  // Dim the old results right away, not after the throttle delay.
  if (!append && els.grid.children.length) setStale(true);
  pendingAppend = append;
  state.appendFailed = false;
  /* Mark loading as soon as a fetch is scheduled, not when it starts, so the
     scroll observer and Load more can't queue a second one inside the
     throttle window. */
  state.loading = true;
  const gen = fetchGen;
  pendingTimer = setTimeout(() => { lastFetchAt = Date.now(); pendingTimer = null; runFetch(append, gen); }, wait);
}

/* While a new query/filter loads, the old results stay on screen, dimmed and
   inert, with a thin progress bar — instead of blanking the grid (and
   collapsing the page) for a spinner. The first load has nothing to dim and
   keeps the spinner. */
function setStale(on) {
  els.grid.classList.toggle('is-stale', on);
  els.grid.inert = on;
  els.peopleStrip.inert = on;
  els.progress.classList.toggle('is-active', on);
}

function runFetch(append, gen) {
  if (state.page > MAX_PAGE) { state.exhausted = true; state.loading = false; setStatus(''); return; }
  if (!append && els.grid.children.length) { setStale(true); setStatus(''); }
  else setStatus('loading');

  if (state.query)      runSearch(append, gen);
  else if (isLanding()) runTrending(append, gen);
  else                  runDiscover(append, gen);
}

/* Landing page: TMDB's weekly trending list. It takes no filters, which is
   why it's only used when none are set (see isLanding). */
function runTrending(append, gen) {
  tmdbJson(`${TMDB}/trending/all/week?api_key=${API_KEY}&page=${state.page}`)
    .then(d => {
      const media = (d.results || [])
        .filter(x => x.media_type === 'movie' || x.media_type === 'tv')
        .filter(x => !isExplicit(x))
        .filter(x => !state.releasedOnly || !isUnreleased(x));
      commitResults(media, [], append, false, state.page < Math.min(d.total_pages || 1, MAX_PAGE), gen);
    })
    .catch(() => commitResults([], [], append, true, false, gen));
}

// For anime type: use multi search then post-filter
function searchUrl(t, page) {
  const params = buildSearchParams(page);
  if (t === 'movie') return `${TMDB}/search/movie?${params}`;
  if (t === 'tv')    return `${TMDB}/search/tv?${params}`;
  return `${TMDB}/search/multi?${params}`;
}

/* Everything TMDB's search endpoints can't do for us. */
function applySearchFilters(results, t) {
  let arr = results
    .filter(x => x.media_type !== 'person')
    .map(m => ({ ...m, media_type: m.media_type || (t === 'tv' ? 'tv' : 'movie') }));
  if (state.type === 'anime') arr = arr.filter(isAnime);
  if (!state.adultOnly)       arr = arr.filter(x => !isExplicit(x));
  if (state.releasedOnly)     arr = arr.filter(x => !isUnreleased(x));
  if (yearFilterActive())     arr = arr.filter(inYearRange);
  return arr;
}

/* How many extra pages to pull when filtering empties one completely. Bounded
   so a narrow year range on a broad query can't fan out into 500 requests. */
const SEARCH_SKIM_MAX_PAGES = 4;

/* Filtering client-side means a page can come back full from TMDB and still
   leave nothing to show. Reporting that as "no results" would be wrong, and
   infinite scroll can't recover it — the observer bails while the grid is
   empty. So skim forward until something survives or the budget runs out. */
async function collectSearchPages(t) {
  let media = [], page = state.page, more = false;
  for (let skims = 0; ; skims++) {
    const d = await tmdbJson(searchUrl(t, page));
    const totalPages = Math.min(d.total_pages || 1, MAX_PAGE);
    media = media.concat(applySearchFilters(d.results || [], t));
    more = page < totalPages;
    if (media.length || !more || skims >= SEARCH_SKIM_MAX_PAGES) break;
    page++;
  }
  /* Resume the next append after the last page actually consumed, not the
     first. Returned rather than written to state here, so a stale response
     can't move the paging of whatever query replaced it. */
  return { media, more, page };
}

function runSearch(append, gen) {
  const t = state.type;

  const personPromise = (state.page === 1 && !append)
    ? tmdbJson(`${TMDB}/search/person?api_key=${API_KEY}&query=${encodeURIComponent(state.query)}&page=1`)
        .then(d => d.results || [])
        .catch(() => [])
    : Promise.resolve([]);

  /* The media request is the one that decides success. A failed *person* lookup
     just means no people strip, which is not worth surfacing as an error. */
  let failed = false;
  const mediaPromise = collectSearchPages(t)
    .catch(() => { failed = true; return { media: [], more: false }; });

  Promise.all([personPromise, mediaPromise])
    .then(([people, res]) => commitResults(res.media, people, append, failed, res.more, gen, res.page));
}

function runDiscover(append, gen) {
  const mediaTypes = DISCOVER_TYPES[state.type] || DISCOVER_TYPES.all;
  /* 'all' fans out to movie + tv. Only call the page a failure when every leg
     failed — one surviving half is still a usable result set. */
  let failures = 0;
  Promise.all(mediaTypes.map(mt =>
    tmdbJson(`${TMDB}/discover/${mt}?${buildDiscoverParams(mt)}`)
      .then(d => (d.results || []).map(m => ({ ...m, media_type: mt })))
      .catch(() => { failures++; return []; })
  )).then(results => {
    // Interleaved movie+tv needs re-sorting; TMDB only ordered each half.
    let media = sortLocally(results.flat());
    // Belt-and-braces: client-side post-filter even with without_keywords on,
    // since TMDB's keyword tagging is incomplete.
    if (!state.adultOnly) media = media.filter(x => !isExplicit(x));
    commitResults(media, [], append, failures === mediaTypes.length, null, gen);
  });
}

/* Shared tail for both fetch paths: land the results, update the paging flags,
   repaint. `people` is ignored when appending — the strip is first-page only.
   `failed` distinguishes "TMDB is unreachable" from "TMDB returned nothing". */
function commitResults(media, people, append, failed = false, more = null, gen = fetchGen, page = null) {
  if (gen !== fetchGen) return;   // superseded by a newer query/filter change
  if (page != null) state.page = page;
  const wasStale = els.grid.classList.contains('is-stale');
  setStale(false);
  if (!append) state.capped = false;
  /* TMDB pages overlap when its ranking shifts between requests (trending
     especially), so the same title could appear twice in the grid. */
  const keyOf = (x) => `${x.media_type}:${x.id}`;
  const seen = new Set(append ? state.cache.map(keyOf) : []);
  media = media.filter(x => { const k = keyOf(x); if (seen.has(k)) return false; seen.add(k); return true; });
  if (append) {
    state.cache.push(...media);
  } else {
    state.cache = media;
    state.personCache = people;
  }
  /* Search passes `more` from TMDB's total_pages, because client-side filtering
     can zero out a page that wasn't the last one — keying off media.length there
     would stop paging early. Discover filters server-side, so it keeps the
     simple check. */
  state.exhausted = more === null ? media.length === 0 : !more;
  /* A failed append isn't the end of the list: roll the page back so Load
     more retries it, and pause auto-paging so it doesn't retry in a loop. */
  if (failed && append) { state.exhausted = false; state.page = Math.max(1, state.page - 1); state.appendFailed = true; }
  state.loading = false;
  state.hasFetched = true;
  /* Consecutive appends that turned up nothing. Auto-paging stops after a few
     so a narrow client-side filter can't walk hundreds of search pages on
     its own; Load more takes over (see autoPagingActive). */
  const before = append ? els.grid.children.length : 0;
  /* Don't strand the user on a half-loaded page: an append that failed keeps
     whatever is already on screen and just stops paging. */
  state.fetchFailed = failed && !state.cache.length;
  /* Past MAX_GRID_CARDS, stop: the page gets heavy and narrowing the filters
     is the better way to find something. */
  if (state.cache.length >= MAX_GRID_CARDS) {
    state.cache.length = MAX_GRID_CARDS;
    state.capped = true;
    state.exhausted = true;
  }
  renderResults({ append });
  /* New results replaced dimmed old ones: if the user had scrolled down the
     old list, bring the top of the new one into view. */
  if (wasStale) {
    const top = els.grid.getBoundingClientRect().top + window.scrollY - 160;
    if (window.scrollY > top) window.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
  }
  /* Count what actually reached the grid, not what TMDB returned: if a batch
     was filtered out or its markup was refused, the sentinel hasn't moved and
     re-checking would page on forever. */
  const gained = els.grid.children.length - before;
  if (!failed) state.emptyStreak = gained > 0 ? 0 : (append ? state.emptyStreak + 1 : 1);
  refreshStatus();
  /* The observer only fires when the sentinel crosses its margin. If this page
     left it inside the margin (few or no cards survived, or a tall screen),
     no further callback would ever come. */
  recheckSentinel();
}

const sortLocally = (arr) =>
  arr.sort(SORT_COMPARATORS[state.sort] || SORT_COMPARATORS[DEFAULT_SORT]);

export {
  buildDiscoverParams, expandProviders, buildSearchParams, currentYear, yearFilterActive,
  inYearRange, searchUrl, applySearchFilters, collectSearchPages, lastFetchAt, fetchMedia,
  runFetch, runSearch, runDiscover, runTrending, commitResults, sortLocally
};
