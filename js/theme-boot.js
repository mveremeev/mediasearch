/* Classic (non-module) script loaded in <head> so the theme is applied before
   first paint. main.js only runs after DOMContentLoaded, which left light-theme
   users looking at a dark page for a moment on every load. Keep the key in
   sync with PREFS_KEY in prefs.js. "system" (the default) follows the OS. */
try {
  const prefs = JSON.parse(localStorage.getItem('msearch-prefs-v2') || 'null');
  const pref = prefs && (prefs.theme === 'light' || prefs.theme === 'dark') ? prefs.theme : 'system';
  const light = pref === 'light' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: light)').matches);
  if (light) document.documentElement.setAttribute('data-theme', 'light');
} catch { /* storage unavailable: keep the default theme */ }
