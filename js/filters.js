import { fetchMedia } from './api.js';
import {
  DEFAULT_SORT, LANGUAGES, LANG_NAME_MAP, SERVICES, SORT_LABELS, TYPE_LABELS
} from './config.js';
import { fetchRegions } from './geo.js';
import { savePrefs } from './prefs.js';
import { setSearchUrl } from './router.js';
import { els, qs, qsa, state } from './state.js';
import { escapeAttr, escapeHtml } from './util.js';

/* Set while a filter/query change is in flight: the browser can scroll the
   page on its own then (results swap, a sticky bar un-sticks), and that
   synthetic scroll must not dismiss the panel the user is still picking from. */
let suppressDismissUntil = 0;
let lastPillKeys = new Set();

/* Phones: the chip rail lives in a bottom sheet and panels open inline. */
const sheetMq = window.matchMedia('(max-width: 760px)');
const sheetMode = () => sheetMq.matches;

const regionLabel = (code) => state.allRegions.find(r => r.iso_3166_1 === code)?.english_name || code || '…';

/* ---------- 8. PILLS ---------- */
function activeFilters() {
  const pills = [];
  if (state.type !== 'all') pills.push({ key:'type', label:`Type: ${TYPE_LABELS[state.type]}` });
  if (!state.query && !state.servicesAll && state.serviceVals.length) {
    state.serviceVals.forEach(v => {
      const svc = SERVICES.find(s => s.v === v);
      if (svc) pills.push({ key:`service:${v}`, label:svc.name });
    });
  }
  if (!state.query && state.language) {
    pills.push({ key:'language', label:`Language: ${LANG_NAME_MAP[state.language] || state.language.toUpperCase()}` });
  }
  const cy = new Date().getFullYear();
  if (state.yearMin > 0 || state.yearMax < cy) pills.push({ key:'year', label: yearLabel() });
  if (!state.query && (state.ratingMin > 0 || state.ratingMax < 10)) {
    pills.push({ key:'rating', label:`Rating ${state.ratingMin}–${state.ratingMax}` });
  }
  if (!state.query && state.sort !== DEFAULT_SORT) pills.push({ key:'sort', label:`Sort: ${SORT_LABELS[state.sort]}` });
  if (state.locationOnly) pills.push({ key:'location', label:`Streaming in ${regionLabel(state.userRegion)}` });
  if (state.releasedOnly) pills.push({ key:'released', label:'Released only' });
  if (state.adultOnly)    pills.push({ key:'adult', label:'NSFW on' });
  return pills;
}

function updatePills() {
  const pills = activeFilters();
  /* Only pills that weren't already shown animate in; rebuilding used to
     replay the entrance on every pill for any filter change. */
  const prevKeys = lastPillKeys;
  lastPillKeys = new Set(pills.map(p => p.key));
  els.pills.innerHTML = pills.map(p => `
    <span class="pill${prevKeys.has(p.key) ? '' : ' is-new'}" data-key="${escapeAttr(p.key)}">
      ${escapeHtml(p.label)}
      <button type="button" aria-label="${escapeAttr('Remove filter: ' + p.label)}">
        <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"></path></svg>
      </button>
    </span>`).join('');
  if (pills.length > 0) {
    els.pills.insertAdjacentHTML('beforeend', `<button type="button" class="pill-clear" data-action="clear-all">Clear all</button>`);
  }
  // Phones show the count on the Filters button instead of a sticky pill row.
  els.filtersCount.hidden = !pills.length;
  els.filtersCount.textContent = String(pills.length);
  els.filtersToggle.setAttribute('aria-label', pills.length ? `Filters, ${pills.length} active` : 'Filters');
}

function clearOnePill(key) {
  if (key === 'type') setType('all');
  else if (key.startsWith('service:')) {
    const v = key.split(':')[1];
    const cb = qs(`#services-panel input[type="checkbox"][value="${CSS.escape(v)}"]`);
    if (cb) cb.checked = false;
    syncServicesFromUI();
  }
  else if (key === 'year')     setYearRange(0, new Date().getFullYear());
  else if (key === 'rating')   setRatingRange(0, 10);
  else if (key === 'sort')     setSort(DEFAULT_SORT);
  else if (key === 'language') setLanguage('');
  else if (key === 'location') { els.locationOnly.checked = false; state.locationOnly = false; syncRegionUI(); }
  else if (key === 'adult')    { els.adultOnly.checked = false; state.adultOnly = false; }
  else if (key === 'released') { els.releasedOnly.checked = false; state.releasedOnly = false; }
  onFilterChange();
}

/* Every chip has an optional radio group, a value shown in its summary only
   once it differs from the default, and an "active" outline. */
function syncChip(chip, { radios, value, label, active }) {
  if (radios) qsa(`input[name="${radios}"]`).forEach(r => { r.checked = (r.value === value); });
  const valueEl = qs(`[data-value-for="${chip}"]`);
  if (valueEl) valueEl.textContent = active || valueEl.classList.contains('chip-value-always') ? label : '';
  const chipEl = qs(`.chip[data-chip="${chip}"]`);
  if (chipEl) chipEl.classList.toggle('chip-active', active);
}

function setType(t) {
  state.type = t;
  syncChip('type', { radios:'media-type', value:t, label:TYPE_LABELS[t], active:t !== 'all' });
  document.body.classList.toggle('is-anime', t === 'anime');
  /* Revenue only exists for films: /discover/tv can't sort by it, so in any
     other mode it silently became popularity. */
  const revenue = qs('#sort-revenue-opt input');
  revenue.disabled = t !== 'movie';
  qs('#sort-revenue-opt').classList.toggle('is-disabled', t !== 'movie');
  if (t !== 'movie' && state.sort === 'revenue.desc') setSort(DEFAULT_SORT);
}

function setSort(s) {
  state.sort = s;
  syncChip('sort', { radios:'sort-by', value:s, label:SORT_LABELS[s] || 'Popularity', active:s !== DEFAULT_SORT });
}

function setLanguage(code) {
  state.language = code || '';
  const label = state.language ? (LANG_NAME_MAP[state.language] || state.language.toUpperCase()) : '';
  syncChip('language', { radios:'lang', value:state.language, label, active:!!state.language });
}

/* ---------- Year: From/To fields, blank = Any / Now ---------- */
function yearLabel() {
  const cy = new Date().getFullYear();
  const lo = state.yearMin || 0, hi = state.yearMax >= cy ? 0 : state.yearMax;
  if (!lo) return `Up to ${hi}`;
  if (!hi) return `${lo} – now`;
  return lo === hi ? String(lo) : `${lo}–${hi}`;
}
function setYearRange(min, max) {
  const cy = new Date().getFullYear();
  state.yearMin = min || 0;
  state.yearMax = Math.min(max || cy, cy);
  els.yearMin.value = state.yearMin ? String(state.yearMin) : '';
  els.yearMax.value = state.yearMax < cy ? String(state.yearMax) : '';
  els.yearMin.max = els.yearMax.max = String(cy);
  const active = state.yearMin > 0 || state.yearMax < cy;
  syncChip('year', { label: active ? yearLabel() : '', active });
  qsa('.decades [data-decade]').forEach(b => {
    const d = Number(b.dataset.decade);
    b.setAttribute('aria-pressed', state.yearMin === d && state.yearMax === Math.min(d + 9, cy) ? 'true' : 'false');
  });
}
/* Applied on commit (blur / Enter), never per keystroke — "19" mid-typing
   isn't a year. Reversed ranges are swapped rather than rejected. */
function applyYearFields() {
  const cy = new Date().getFullYear();
  const read = (el) => { const n = parseInt(el.value, 10); return Number.isFinite(n) ? Math.min(Math.max(n, 1874), cy) : 0; };
  let lo = read(els.yearMin), hi = read(els.yearMax) || cy;
  if (lo && lo > hi) [lo, hi] = [hi, lo];
  const changed = lo !== state.yearMin || hi !== state.yearMax;
  setYearRange(lo, hi);
  if (changed) onFilterChange();
}

function setRatingRange(min, max) {
  state.ratingMin = min; state.ratingMax = max;
  els.ratingMin.value = min;
  els.ratingMax.value = max;
  syncRatingDisplay();
}
function syncRatingDisplay() {
  els.ratingMinVal.textContent = state.ratingMin.toFixed(1).replace(/\.0$/,'');
  els.ratingMaxVal.textContent = state.ratingMax.toFixed(1).replace(/\.0$/,'');
  const active = state.ratingMin > 0 || state.ratingMax < 10;
  syncChip('rating', { label: `${state.ratingMin}–${state.ratingMax}`, active });
}

function syncServicesFromUI() {
  const checks = qsa('#services-panel input[type="checkbox"]');
  const checked = checks.filter(c => c.checked);
  state.serviceVals = checked.map(c => c.value);
  state.servicesAll = checked.length === 0;
  els.serviceAll.checked = state.servicesAll;
  const label = checked.length === 1 ? (SERVICES.find(s => s.v === state.serviceVals[0])?.name || '1 selected')
    : `${checked.length} selected`;
  syncChip('services', { label, active: !state.servicesAll });
}

/* ---------- Region (shared with the detail view) ---------- */
function syncRegionUI() {
  syncChip('region', { label: regionLabel(state.userRegion), active: state.locationOnly });
  if (state.userRegion && els.regionSelect.value !== state.userRegion) els.regionSelect.value = state.userRegion;
  if (state.userRegion && els.detailRegion.value !== state.userRegion) els.detailRegion.value = state.userRegion;
}
/* Fill both region selects once TMDB's region list arrives. */
function buildRegionOptions() {
  return fetchRegions().then(regions => {
    const sorted = regions.slice().sort((a, b) => a.english_name.localeCompare(b.english_name));
    const html = (sorted.length ? sorted : [{ iso_3166_1: 'US', english_name: 'United States' }])
      .map(r => `<option value="${escapeAttr(r.iso_3166_1)}">${escapeHtml(r.english_name)}</option>`).join('');
    els.regionSelect.innerHTML = html;
    els.detailRegion.innerHTML = html;
    syncRegionUI();
    updatePills();
  });
}
/* One place that changes the region, whichever select it came from. The grid
   only refetches when the region actually affects it. */
function setRegion(code, { picked = false } = {}) {
  if (picked) state.regionPicked = true;
  if (!/^[A-Z]{2}$/.test(code || '') || code === state.userRegion) { syncRegionUI(); if (picked) savePrefs(); return; }
  state.userRegion = code;
  syncRegionUI();
  savePrefs();
  document.dispatchEvent(new CustomEvent('region:change'));
  if (state.locationOnly || !state.servicesAll) onFilterChange();
  else updatePills();
}


/* ---------- 9. CHIPS UI + filter wiring ---------- */
function buildServiceCheckboxes() {
  const html = SERVICES.map(s => `
    <label class="opt">
      <input type="checkbox" value="${s.v}">
      <span>${s.name}</span>
    </label>`).join('');
  els.servicesPanel.insertAdjacentHTML('beforeend', html);
}

function buildLanguageRadios() {
  const html = LANGUAGES.map(l => `
    <label class="opt">
      <input type="radio" name="lang" value="${l.v}">
      <span>${l.name}</span>
    </label>`).join('');
  els.languagePanel.insertAdjacentHTML('beforeend', html);
}

function setSheetOpen(open) {
  document.body.classList.toggle('filters-open', open);
  els.filtersToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) els.sheetDone.focus();
  else els.filtersToggle.focus({ preventScroll: true });
}

function wireFilters() {
  qsa('input[name="media-type"]').forEach(r => r.addEventListener('change', () => {
    setType(r.value);
    onFilterChange();
  }));
  qsa('input[name="sort-by"]').forEach(r => r.addEventListener('change', () => {
    setSort(r.value);
    onFilterChange();
  }));
  els.languagePanel.addEventListener('change', (e) => {
    if (e.target.matches('input[name="lang"]')) {
      setLanguage(e.target.value);
      onFilterChange();
    }
  });

  // Year fields + decade shortcuts
  [els.yearMin, els.yearMax].forEach(el => {
    el.addEventListener('change', applyYearFields);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applyYearFields(); } });
  });
  qsa('.decades [data-decade]').forEach(b => b.addEventListener('click', () => {
    const d = Number(b.dataset.decade);
    setYearRange(d, Math.min(d + 9, new Date().getFullYear()));
    onFilterChange();
  }));
  els.yearReset.addEventListener('click', () => { setYearRange(0, new Date().getFullYear()); onFilterChange(); });

  /* Rating sliders: whichever thumb was dragged past the other gets pinned to
     it; the label updates live on `input`, and only `change` (release)
     refetches. */
  const onRatingInput = (moved) => {
    const lo = Number(els.ratingMin.value), hi = Number(els.ratingMax.value);
    if (lo > hi) { if (moved === els.ratingMin) els.ratingMin.value = hi; else els.ratingMax.value = lo; }
    state.ratingMin = parseFloat(els.ratingMin.value);
    state.ratingMax = parseFloat(els.ratingMax.value);
    syncRatingDisplay();
  };
  els.ratingMin.addEventListener('input', () => onRatingInput(els.ratingMin));
  els.ratingMax.addEventListener('input', () => onRatingInput(els.ratingMax));
  els.ratingMin.addEventListener('change', onFilterChange);
  els.ratingMax.addEventListener('change', onFilterChange);
  els.ratingReset.addEventListener('click', () => { setRatingRange(0, 10); onFilterChange(); });

  // Services + "All services"
  els.serviceAll.addEventListener('change', () => {
    if (els.serviceAll.checked) {
      qsa('#services-panel input[type="checkbox"]').forEach(c => c.checked = false);
      syncServicesFromUI();
      onFilterChange();
    } else {
      els.serviceAll.checked = true; // can't manually uncheck "all" - pick a service to deactivate
    }
  });
  els.servicesPanel.addEventListener('change', (e) => {
    if (e.target.matches('input[type="checkbox"]')) {
      syncServicesFromUI();
      onFilterChange();
    }
  });

  // Region
  els.regionSelect.addEventListener('change', () => setRegion(els.regionSelect.value, { picked: true }));
  els.locationOnly.addEventListener('change', () => {
    state.locationOnly = els.locationOnly.checked;
    syncRegionUI();
    onFilterChange();
  });
  els.adultOnly.addEventListener('change', () => {
    state.adultOnly = els.adultOnly.checked;
    onFilterChange();
  });
  els.releasedOnly.addEventListener('change', () => {
    state.releasedOnly = els.releasedOnly.checked;
    onFilterChange();
  });

  function doClearAll() {
    setType('all');
    setSort(DEFAULT_SORT);
    setYearRange(0, new Date().getFullYear());
    setRatingRange(0, 10);
    qsa('#services-panel input[type="checkbox"]').forEach(c => c.checked = false);
    syncServicesFromUI();
    setLanguage('');
    els.locationOnly.checked = false; state.locationOnly = false;
    els.adultOnly.checked = false; state.adultOnly = false;
    els.releasedOnly.checked = false; state.releasedOnly = false;
    syncRegionUI();
    onFilterChange();
  }
  els.pills.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="clear-all"]')) { doClearAll(); return; }
    const btn = e.target.closest('button');
    const pill = btn && btn.closest('.pill');
    if (pill) clearOnePill(pill.dataset.key);
  });

  // Phone bottom sheet
  els.filtersToggle.addEventListener('click', () => setSheetOpen(true));
  els.sheetDone.addEventListener('click', () => setSheetOpen(false));
  els.filtersSheet.addEventListener('click', (e) => { if (e.target === els.filtersSheet) setSheetOpen(false); });
  sheetMq.addEventListener('change', () => { if (!sheetMode()) document.body.classList.remove('filters-open'); });

  /* Desktop: one chip panel open at a time, positioned (fixed) under its
     chip. Reads first, then writes, to avoid a forced reflow. In the phone
     sheet panels are inline, so none of this applies. */
  const positionPanel = (d) => {
    if (sheetMode()) return;
    const summary = qs('summary', d);
    const panel = qs('.chip-panel', d);
    if (!summary || !panel) return;
    const r  = summary.getBoundingClientRect();
    const pw = panel.offsetWidth || 240;
    const vw = window.innerWidth;
    let left = r.left;
    if (left + pw > vw - 8) left = Math.max(8, vw - pw - 8);
    panel.style.left = `${left}px`;
    panel.style.top  = `${r.bottom + 8}px`;
  };
  const chips = qsa('.chip[data-chip]');
  const closeAllChips = () => chips.forEach(d => { d.open = false; });
  const openChip = () => chips.find(c => c.open);
  const closeOnScroll = () => {
    if (sheetMode()) return;
    if (performance.now() >= suppressDismissUntil) { closeAllChips(); return; }
    const d = openChip(); if (d) positionPanel(d);
  };
  /* Rail scrolls also come from focusing an off-screen chip, which scrolls it
     into view — follow the chip, and only close once it has left the rail's
     visible area after having been inside it. */
  let chipSeen = null;
  const onRailScroll = () => {
    const d = openChip(); if (!d || sheetMode()) return;
    const s = qs('summary', d).getBoundingClientRect(), r = els.chipRail.getBoundingClientRect();
    const outside = s.right <= r.left || s.left >= r.right;
    if (outside && chipSeen === d) { closeAllChips(); return; }
    if (!outside) chipSeen = d;
    positionPanel(d);
  };
  /* These listeners only exist while a panel is open; running them for the
     whole session was pure cost on a page built around scrolling. */
  const watchDismiss = (on) => {
    const fn = on ? addEventListener : removeEventListener;
    fn.call(window, 'scroll', closeOnScroll, { passive: true });
    fn.call(window, 'resize', closeAllChips);
    fn.call(els.chipRail, 'scroll', onRailScroll, { passive: true });
  };
  chips.forEach(d => {
    d.addEventListener('toggle', () => {
      if (d.open) {
        chips.forEach(o => { if (o !== d) o.open = false; });
        positionPanel(d);
      }
      watchDismiss(chips.some(c => c.open));
    });
  });
  document.addEventListener('click', (e) => {
    if (sheetMode()) return;
    if (!e.target.closest('.chip[data-chip]') && !e.target.closest('.chip-panel')) closeAllChips();
  });
  // Escape closes an open panel (back to its chip), then the phone sheet.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const open = openChip();
    if (open) { open.open = false; qs('summary', open)?.focus(); return; }
    if (document.body.classList.contains('filters-open')) setSheetOpen(false);
  });

  // Scroll arrows: only when the rail actually overflows, and not on touch.
  els.scrollL.addEventListener('click', () => els.chipRail.scrollBy({ left: -240, behavior:'smooth' }));
  els.scrollR.addEventListener('click', () => els.chipRail.scrollBy({ left:  240, behavior:'smooth' }));
  /* scrollWidth/clientWidth force layout, so coalesce to one read per frame. */
  let arrowsQueued = false;
  const updateArrows = () => {
    if (arrowsQueued) return;
    arrowsQueued = true;
    requestAnimationFrame(() => {
      arrowsQueued = false;
      const sl = els.chipRail.scrollLeft;
      const max = els.chipRail.scrollWidth - els.chipRail.clientWidth - 4;
      els.chipRail.parentElement.classList.toggle('has-overflow', max > 0);
      els.scrollL.toggleAttribute('disabled', sl <= 0);
      els.scrollR.toggleAttribute('disabled', sl >= max);
    });
  };
  els.chipRail.addEventListener('scroll', updateArrows, { passive: true });
  window.addEventListener('resize', updateArrows);
  // Chip values change width as filters are set.
  new ResizeObserver(updateArrows).observe(els.chipRail);

  /* ---------- Search: as you type ----------
     350 ms after typing stops, from 2 characters; Enter searches at once.
     Skipped while an IME is composing (the text isn't final yet). */
  let typeTimer = null;
  const runTyped = () => {
    typeTimer = null;
    const q = els.searchInput.value.trim();
    if (q.length === 0 || q.length >= 2) runQueryChange(q);
  };
  els.searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(typeTimer); typeTimer = null;
    runQueryChange(els.searchInput.value.trim());
  });
  /* Chrome clears a type=search field on Escape; the empty-input reset
     would then throw away the current results. */
  els.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && els.searchInput.value) e.preventDefault();
  });
  els.searchInput.addEventListener('input', (e) => {
    els.clearBtn.classList.toggle('visible', !!els.searchInput.value);
    if (e.isComposing) return;
    clearTimeout(typeTimer);
    typeTimer = setTimeout(runTyped, 350);
  });
  els.searchInput.addEventListener('compositionend', () => {
    clearTimeout(typeTimer);
    typeTimer = setTimeout(runTyped, 350);
  });
  els.clearBtn.addEventListener('click', () => {
    clearTimeout(typeTimer); typeTimer = null;
    els.searchInput.value = '';
    els.clearBtn.classList.remove('visible');
    runQueryChange('');
    els.searchInput.focus();
  });
}

/* `fromUrl`: the change came from Back/Forward or a shared link, so don't
   write the URL again. */
function runQueryChange(q, { fromUrl = false } = {}) {
  // Re-submitting the same query is a no-op, except as a retry after a failure.
  if (q === state.query && !state.fetchFailed) return;
  state.query = q;
  state.page  = 1;
  state.exhausted = false;
  suppressDismissUntil = performance.now() + 800;
  if (!fromUrl) setSearchUrl(q);
  document.body.classList.toggle('is-searching', !!q);
  qsa('.chip[data-chip][open]').forEach(d => d.open = false);
  /* Discover-only chips are greyed out by CSS; make them unreachable by
     keyboard too while searching. */
  qsa('[data-discover-only]').forEach(el => { el.inert = !!q; });
  updatePills();
  fetchMedia(false);
}

function onFilterChange() {
  suppressDismissUntil = performance.now() + 800;
  state.page = 1;
  state.exhausted = false;
  updatePills();
  savePrefs();
  fetchMedia(false);
}

export {
  updatePills, clearOnePill, syncChip, setType, setSort, setLanguage, setYearRange,
  setRatingRange, syncRatingDisplay, syncServicesFromUI, buildServiceCheckboxes,
  buildLanguageRadios, buildRegionOptions, syncRegionUI, setRegion, wireFilters,
  runQueryChange, onFilterChange
};
