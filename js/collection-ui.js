import {
  COLLECTION_ACTIONS, COLLECTION_VER, collectionKey, getCounts, getEntry, isActionActive,
  itemFromEntry, loadCollection, mergeImport
} from './collection.js';
import { showDetail } from './detail.js';
import { showOverlay } from './overlays.js';
import { attachImageLoaders, refreshCardStates, renderCard, staggerIn } from './render.js';
import { overlayOpened } from './router.js';
import { els, qs, qsa, state } from './state.js';

/* ---------- 13b. COLLECTION OVERLAY + IMPORT/EXPORT ---------- */
let collectionTab = 'want';
/* Owned here; the tab click handler lives in the init wiring, so it goes
   through these rather than reaching across modules. */
function setCollectionTab(t) { collectionTab = t; }
const getCollectionTab = () => collectionTab;
/* Tabs: All, then status, then opinion — the same two groups as the list
   menu. Labels come from COLLECTION_ACTIONS except where a plural reads better. */
const TAB_LABEL_OVERRIDES = { favourite: 'Favourites' };
const COLLECTION_TABS = [
  { key: 'all', label: 'All' },
  ...['want', 'watching', 'watched', 'favourite', 'liked', 'disliked'].map(key => ({
    key,
    label: TAB_LABEL_OVERRIDES[key] || COLLECTION_ACTIONS.find(a => a.key === key).label,
  })),
];

/* Opens on "Want to watch" — what people come to their list for. If that
   tab is empty it falls back to All, so a list of only favourites doesn't
   open on "Nothing in this tab". */
function openCollection({ fromRoute = false } = {}) {
  setCollectionTab(getCounts().want > 0 ? 'want' : 'all');
  renderCollection();
  showOverlay(els.collectionOverlay);
  if (!fromRoute) overlayOpened(els.collectionOverlay);
}

/* Seed state.detailOverrides from a collection entry then open the detail
   overlay. The overlay's TMDB fetches will fill in overview/runtime/etc. */
function openDetailFromCollection(id, mt) {
  const e = getEntry(id, mt);
  if (!e) return;
  state.detailOverrides[collectionKey(id, mt)] = itemFromEntry(e);
  showDetail(id, mt);
}

/* Split rendering so a tab click only swaps the .is-active class on the
   tabs (cheap) and rebuilds the body. The full rebuild used to be the
   234ms input-delay flagged on button.coll-tab. */
function renderCollectionTabs() {
  const counts = getCounts();
  const countOf = (k) => k === 'all' ? counts.total : counts[k] || 0;
  /* Roving tabindex: one tab stop for the strip, arrow keys move within it
     (wired in main.js). The panel is labelled by the active tab. */
  els.collectionTabs.innerHTML = COLLECTION_TABS.map(t => {
    const on = t.key === collectionTab;
    return `
    <button type="button" class="coll-tab${on ? ' is-active' : ''}" id="coll-tab-${t.key}"
      data-tab="${t.key}" role="tab" aria-selected="${on}" aria-controls="collection-body" tabindex="${on ? 0 : -1}">
      <span class="coll-label">${t.label}</span>
      <span class="coll-tab-count">${countOf(t.key)}</span>
    </button>`;
  }).join('');
  els.collectionBody.setAttribute('aria-labelledby', `coll-tab-${collectionTab}`);
}
function updateCollectionTabActive() {
  qsa('.coll-tab', els.collectionTabs).forEach(t => {
    const active = t.dataset.tab === collectionTab;
    t.classList.toggle('is-active', active);
    t.setAttribute('aria-selected', active ? 'true' : 'false');
    t.tabIndex = active ? 0 : -1;
  });
  els.collectionBody.setAttribute('aria-labelledby', `coll-tab-${collectionTab}`);
}
/* Entries matching the active tab. Tab keys other than 'all' are
   collection-action keys, so one predicate covers them. */
function collectionItemsForTab() {
  const items = Object.values(loadCollection().items);
  return collectionTab === 'all' ? items.slice() : items.filter(e => isActionActive(e, collectionTab));
}
const entryKey = (e) => collectionKey(e.id, e.mediaType);

/* Keys currently in the DOM, in DOM order. syncCollectionBody diffs against
   this so a mutation only touches the cards that actually changed. */
let renderedKeys = [];

function collectionEmptyHtml() {
  const total = Object.keys(loadCollection().items).length;
  return total === 0
    ? `<strong>Your list is empty</strong><span>Use the bookmark on any movie or show to mark it as want to watch, watching or watched, or to rate it.</span>`
    : `<strong>Nothing in this tab</strong><span>Try another tab, or add something from a movie or show.</span>`;
}

/* Full rebuild. Only for opening the overlay and switching tabs, where the
   whole list legitimately changes. */
function renderCollectionBody() {
  const filtered = collectionItemsForTab().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  if (filtered.length === 0) {
    renderedKeys = [];
    els.collectionBody.innerHTML = `<div class="collection-empty">${collectionEmptyHtml()}</div>`;
    return;
  }

  renderedKeys = filtered.map(entryKey);
  const html = filtered.map(e => renderCard(itemFromEntry(e))).join('');
  els.collectionBody.innerHTML = `<div class="grid">${html}</div>`;
  staggerIn(Array.from(qs('.grid', els.collectionBody).children));
  attachImageLoaders(els.collectionBody);
}

/* Incremental update for `collection:change` while the overlay is open.
   renderCollectionBody() used to run here, replacing the entire grid's
   innerHTML on every click: one heart tap destroyed and recreated all ~800
   elements, restarted every card's `card-in` animation, and rebuilt all six
   backdrop-filter layers per card. Only the cards entering or leaving the
   current tab are touched now; the rest are updated in place by
   refreshCardStates.

   Order is deliberately left alone here. Sorting is by updatedAt, and every
   click bumps that, so re-sorting would make cards jump out from under the
   cursor mid-interaction. The list re-sorts on reopen and on tab switch. */
function syncCollectionBody(key = null) {
  const grid = els.collectionBody.querySelector('.grid');
  const present = new Map(collectionItemsForTab().map(e => [entryKey(e), e]));

  // No grid yet (empty state showing) or nothing left — fall back to a full render.
  if (!grid || present.size === 0) { renderCollectionBody(); return; }

  const rendered = new Set(renderedKeys);

  // Drop cards that no longer match the active tab.
  const gone = renderedKeys.filter(k => !present.has(k));
  gone.forEach(k => {
    // collectionKey is `${mediaType}:${id}` — cards carry those as separate attrs.
    const sep = k.indexOf(':');
    const card = qs(`.card[data-type="${CSS.escape(k.slice(0, sep))}"][data-id="${CSS.escape(k.slice(sep + 1))}"]`, grid);
    if (card) card.remove();
  });
  if (gone.length) renderedKeys = renderedKeys.filter(k => present.has(k));

  // Add cards that newly match. They were just actioned, so they lead.
  const added = [...present.keys()].filter(k => !rendered.has(k));
  if (added.length) {
    const html = added.map(k => renderCard(itemFromEntry(present.get(k)))).join('');
    grid.insertAdjacentHTML('afterbegin', html);
    renderedKeys = [...added, ...renderedKeys];
    attachImageLoaders(Array.from(grid.children).slice(0, added.length));
  }

  if (renderedKeys.length === 0) { renderCollectionBody(); return; }
  refreshCardStates(els.collectionBody, key);
}

/* Counts only — avoids rebuilding the tab strip (and losing focus) on every
   mutation. renderCollectionTabs stays for the initial build. */
function updateCollectionCounts() {
  const counts = getCounts();
  qsa('.coll-tab', els.collectionTabs).forEach(tab => {
    const k = tab.dataset.tab;
    const el = qs('.coll-tab-count', tab);
    if (el) el.textContent = String(k === 'all' ? counts.total : counts[k] || 0);
  });
}

function renderCollection() {
  renderCollectionTabs();
  renderCollectionBody();
}

function setCollectionStatus(text, kind = 'info') {
  if (!text) {
    els.collectionStatus.hidden = true;
    els.collectionStatus.removeAttribute('data-kind');
    els.collectionStatus.textContent = '';
    return;
  }
  els.collectionStatus.hidden = false;
  els.collectionStatus.dataset.kind = kind;
  els.collectionStatus.textContent = text;
  // auto-clear after a few seconds for non-error kinds
  if (kind !== 'error') setTimeout(() => {
    if (els.collectionStatus.textContent === text) setCollectionStatus('');
  }, 4000);
}

function exportCollection() {
  const col = loadCollection();
  const payload = { version: COLLECTION_VER, exportedAt: Date.now(), items: col.items };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `stash-list-${stamp}.json`;   // the importer accepts old msearch-* exports too
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  const n = Object.keys(col.items).length;
  setCollectionStatus(`Exported ${n} item${n === 1 ? '' : 's'}.`);
}

function importCollection(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(String(reader.result || ''));
      const result = mergeImport(data);
      if (!result.ok) { setCollectionStatus(result.reason || 'Could not import.', 'error'); return; }
      const parts = [`Imported ${result.total} item${result.total === 1 ? '' : 's'}`];
      if (result.added)   parts.push(`${result.added} new`);
      if (result.updated) parts.push(`${result.updated} updated`);
      if (result.skipped) parts.push(`${result.skipped} skipped`);
      setCollectionStatus(parts.join(', ') + '.', result.total ? 'info' : 'error');
    } catch {
      setCollectionStatus('That file is not valid JSON.', 'error');
    }
  };
  reader.onerror = () => setCollectionStatus('Could not read that file.', 'error');
  reader.readAsText(file);
}


export {
  collectionTab, setCollectionTab, getCollectionTab, TAB_LABEL_OVERRIDES,
  COLLECTION_TABS, openCollection, openDetailFromCollection, renderCollectionTabs,
  updateCollectionTabActive, renderCollectionBody, syncCollectionBody, updateCollectionCounts,
  collectionItemsForTab, renderCollection, setCollectionStatus,
  exportCollection, importCollection
};
