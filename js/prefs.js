import { state } from './state.js';

/* ---------- 4. PREFS (localStorage) ----------
   The storage keys keep their old "msearch-" names so existing users' prefs
   and lists carry over. */
const PREFS_KEY = 'msearch-prefs-v2';
function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({
      theme: state.theme,
      type: state.type,
      sort: state.sort,
      yearMin: state.yearMin,
      /* "Now" is stored as null, not as this year's number, or next year it
         would silently become a filter that excludes every new release. */
      yearMax: state.yearMax >= new Date().getFullYear() ? null : state.yearMax,
      savedYear: new Date().getFullYear(),
      region: state.userRegion || '',
      regionPicked: state.regionPicked,
      ratingMin: state.ratingMin,
      ratingMax: state.ratingMax,
      servicesAll: state.servicesAll,
      serviceVals: state.serviceVals,
      language: state.language,
      locationOnly: state.locationOnly,
      adultOnly: state.adultOnly,
      releasedOnly: state.releasedOnly,
      autoLoad: state.autoLoad,
      autoLoadBeforeLowData: state.autoLoadBeforeLowData,
      lowData: state.lowData,
      notifyReleases: state.notifyReleases,
    }));
  } catch {}
}
function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

export {
  PREFS_KEY, savePrefs, loadPrefs
};
