import { recheckSentinel } from './scroll.js';
import { refreshDetailImages } from './detail.js';
import { savePrefs } from './prefs.js';
import { renderResults } from './render.js';
import { autoPagingActive, els, qsa, state } from './state.js';

/* ---------- 15. THEME (System / Light / Dark) ---------- */
const lightMq = window.matchMedia('(prefers-color-scheme: light)');
function applyTheme(pref) {
  state.theme = (pref === 'light' || pref === 'dark') ? pref : 'system';
  const light = state.theme === 'light' || (state.theme === 'system' && lightMq.matches);
  if (light) document.documentElement.setAttribute('data-theme', 'light');
  else       document.documentElement.removeAttribute('data-theme');
  qsa('input[name="theme"]').forEach(r => { r.checked = r.value === state.theme; });
}
// Follow the OS live while on "System".
lightMq.addEventListener('change', () => { if (state.theme === 'system') applyTheme('system'); });

/* ---------- Settings menu (theme, auto-load, low-data) ---------- */
function setSettingsOpen(open) {
  els.settingsMenu.hidden = !open;
  els.settingsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) qs0('input:checked, input', els.settingsMenu)?.focus();
}
const qs0 = (sel, root) => root.querySelector(sel);
function wireSettings() {
  els.settingsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setSettingsOpen(els.settingsMenu.hidden);
  });
  document.addEventListener('click', (e) => {
    if (!els.settingsMenu.hidden && !e.target.closest('.settings')) setSettingsOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !els.settingsMenu.hidden) {
      setSettingsOpen(false);
      els.settingsBtn.focus();
    }
  });
  qsa('input[name="theme"]').forEach(r => r.addEventListener('change', () => {
    applyTheme(r.value);
    // Defer the storage write so the repaint is the only synchronous work.
    setTimeout(savePrefs, 0);
  }));
  els.autoloadToggle.addEventListener('change', () => setAutoLoad(els.autoloadToggle.checked));
  els.lowdataToggle.addEventListener('change', () => setLowData(els.lowdataToggle.checked));
  els.notifyToggle.checked = state.notifyReleases;
  els.notifyToggle.addEventListener('change', () => { state.notifyReleases = els.notifyToggle.checked; savePrefs(); });
}

/* Auto-load: the switch, the [data-autoload] hook and Load more visibility. */
function applyAutoLoadUI() {
  document.documentElement.dataset.autoload = state.autoLoad ? 'on' : 'off';
  els.autoloadToggle.checked = state.autoLoad;
  refreshLoadMore();
}
function setAutoLoad(on) {
  state.autoLoad = on;
  applyAutoLoadUI();
  savePrefs();
  // Turning it on with the sentinel in view should load the next page now.
  if (state.autoLoad) {
    state.emptyStreak = 0;
    recheckSentinel();
  }
  refreshLoadMore();
}

/* ---------- 15b. LOW-DATA MODE ----------
   No <img> anywhere (cards show their title on a plain tile instead), and
   auto-load is forced off so each further page is an explicit click. The
   auto-load setting from before is remembered and restored when low-data
   is turned off again. */
function applyLowDataUI() {
  if (state.lowData) document.documentElement.dataset.lowData = 'on';
  else delete document.documentElement.dataset.lowData;
  els.lowdataToggle.checked = state.lowData;
  refreshLoadMore();
}
function setLowData(on) {
  if (on === state.lowData) return;
  state.lowData = on;
  if (on) {
    state.autoLoadBeforeLowData = state.autoLoad;
    state.autoLoad = false;
  } else if (state.autoLoadBeforeLowData != null) {
    state.autoLoad = state.autoLoadBeforeLowData;
    state.autoLoadBeforeLowData = null;
  }
  applyAutoLoadUI();
  applyLowDataUI();
  savePrefs();
  // Re-render so <img> tags vanish (or come back). Cheaper than patching each.
  if (state.cache.length) renderResults({ append: false });
  refreshDetailImages();
}

function refreshLoadMore() {
  if (!els.loadMoreBtn) return;
  /* hasFetched rather than cache.length: an empty grid with pages still left
     (client-side filtering removed everything on this page) must stay loadable.
     Stays visible while loading, aria-disabled rather than disabled: Chromium
     blurs a focused button when it becomes disabled. */
  const shouldShow = !autoPagingActive() && !state.exhausted && state.hasFetched && !state.fetchFailed;
  els.loadMoreBtn.hidden = !shouldShow;
  els.loadMoreBtn.setAttribute('aria-disabled', state.loading ? 'true' : 'false');
}

export {
  applyTheme, wireSettings, applyAutoLoadUI, applyLowDataUI, setLowData, setAutoLoad,
  refreshLoadMore
};
