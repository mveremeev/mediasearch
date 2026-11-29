import { fetchMedia } from './api.js';
import { autoPagingActive, els, state } from './state.js';

/* ---------- 14. INFINITE SCROLL ---------- */
const io = new IntersectionObserver((entries) => {
  entries.forEach(e => {
    if (!e.isIntersecting) return;
    if (!autoPagingActive()) return; // gated - Load More button handles it instead
    if (state.loading || state.exhausted) return;
    /* Was `cache.length === 0`, meaning "initial load not done yet". That also
       froze paging whenever a client-side filter emptied the grid while TMDB
       still had pages left, leaving no way to reach the later matches. */
    if (!state.hasFetched) return;
    state.page++;
    fetchMedia(true);
  });
}, { rootMargin: '600px 0px' });

/* Re-observing makes the observer report the sentinel's current state, which
   is how paging continues when a page finished without pushing it out of
   view. */
function recheckSentinel() {
  if (!autoPagingActive() || state.loading || state.exhausted) return;
  io.unobserve(els.sentinel);
  io.observe(els.sentinel);
}

export {
  io, recheckSentinel
};
