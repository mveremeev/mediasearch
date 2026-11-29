/* ---------- DEEP LINKS + BACK BUTTON ----------
   Searches live in the query string (?q=…), overlays in the hash:
     #/movie/<id>  #/tv/<id>  #/person/<id>  #/list
   so a title, a person or a search can be linked, a refresh keeps it, and
   Back closes the top overlay instead of leaving the site.

   History rules:
   - Opening an overlay pushes one entry; closing it from the UI goes back
     over that entry (so Back and the close button agree).
   - A search started from Discover pushes once; refining it as you type
     replaces, so Back returns to Discover rather than stepping through
     every keystroke.
   This module only reads and writes URLs; opening/closing is delegated to
   handlers main.js registers, which keeps it free of import cycles. */

let handlers = null;
let applying = false;   // true while the URL is driving the UI, so the UI doesn't write it back

const OVERLAY_ROUTES = {
  'detail-overlay': (ctx) => ctx && `#/${ctx.mt}/${ctx.id}`,
  'actor-overlay': (ctx) => ctx && `#/person/${ctx.id}`,
  'collection-overlay': () => '#/list',
};

function parseHash(hash = location.hash) {
  const m = /^#\/(movie|tv|person|list)(?:\/(\d+))?$/.exec(hash);
  if (!m) return null;
  if (m[1] === 'list') return { kind: 'list' };
  if (!m[2]) return null;
  return { kind: m[1], id: Number(m[2]) };
}

function urlWith({ q = currentQuery(), hash = location.hash } = {}) {
  const url = new URL(location.href);
  if (q) url.searchParams.set('q', q); else url.searchParams.delete('q');
  url.hash = hash || '';
  return url.pathname + url.search + url.hash;
}
const currentQuery = () => new URL(location.href).searchParams.get('q') || '';

/* Called by the search code with the new query. */
function setSearchUrl(q) {
  if (applying) return;
  const startingSearch = !!q && !currentQuery();
  const next = urlWith({ q, hash: '' });
  if (startingSearch) history.pushState({ stash: 'search' }, '', next);
  else history.replaceState(history.state, '', next);
}

/* Called right after an overlay is shown from the UI. */
function overlayOpened(el, ctx) {
  if (applying) return;
  const hash = OVERLAY_ROUTES[el.id]?.(ctx);
  if (!hash || location.hash === hash) return;
  history.pushState({ stash: 'overlay' }, '', urlWith({ hash }));
}

/* Called when the user closes an overlay (button, backdrop, Escape). */
function overlayClosed(el) {
  if (applying || !OVERLAY_ROUTES[el.id]) return;
  if (!location.hash) return;
  if (history.state && history.state.stash === 'overlay') history.back();
  else history.replaceState(history.state, '', urlWith({ hash: '' }));  // opened from a shared link
}

function applyRoute() {
  if (!handlers) return;
  applying = true;
  try {
    const q = currentQuery();
    handlers.syncQuery(q);
    handlers.syncOverlays(parseHash());
  } finally {
    applying = false;
  }
}

function initRouter(h) {
  handlers = h;
  window.addEventListener('popstate', applyRoute);
  applyRoute();
}

export { initRouter, setSearchUrl, overlayOpened, overlayClosed, parseHash };
