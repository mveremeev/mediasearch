import { API_KEY, TMDB } from './config.js';
import { showOverlay } from './overlays.js';
import { attachImageLoaders, renderPerson, staggerIn } from './render.js';
import { overlayOpened } from './router.js';
import { els, qsa, state } from './state.js';
import { dateOf, yearOf } from './fields.js';
import { escapeAttr, escapeHtml, loadingHtml, noteHtml, posterImg, profileImg, tmdbJson } from './util.js';

/* ---------- 11. ACTOR OVERLAY ---------- */
const ACTOR_CREDITS_MAX = 18;
let actorToken = 0;
let currentActorId = null;   // for the router: which person #/person/<id> shows
const getCurrentActorId = () => currentActorId;
/* `fromRoute`: opened by a link or Back/Forward, so the URL is already right. */
function showActor(personId, { fromRoute = false } = {}) {
  const token = ++actorToken;
  currentActorId = personId;
  els.actorContent.innerHTML = loadingHtml('Loading…', true);
  showOverlay(els.actorOverlay);
  if (!fromRoute) overlayOpened(els.actorOverlay, { id: personId });
  Promise.all([
    tmdbJson(`${TMDB}/person/${personId}?api_key=${API_KEY}`),
    tmdbJson(`${TMDB}/person/${personId}/movie_credits?api_key=${API_KEY}`),
    tmdbJson(`${TMDB}/person/${personId}/tv_credits?api_key=${API_KEY}`),
  ]).then(([p, mc, tc]) => {
    if (token !== actorToken) return;
    /* TMDB returns credits unordered, and a show appears once per character
       played. De-duplicate and rank by popularity so the cap keeps the
       person's best-known work rather than an arbitrary slice. */
    const topCredits = (list) => [...new Map((list || []).map(c => [c.id, c])).values()]
      .sort((a, b) => (b.popularity || 0) - (a.popularity || 0))
      .slice(0, ACTOR_CREDITS_MAX);
    /* Directors, writers and so on have few or no cast credits — Nolan's list
       was making-of documentaries. Use their crew credits instead. */
    const dept = p.known_for_department;
    const asCrew = dept && dept !== 'Acting';
    // Only the department they're known for, or "thanks"/producer credits crowd in.
    const crewIn = (list) => { const own = (list || []).filter(c => c.department === dept); return own.length ? own : (list || []); };
    const movies = topCredits(asCrew && mc.crew?.length ? crewIn(mc.crew) : mc.cast);
    const tvs    = topCredits(asCrew && tc.crew?.length ? crewIn(tc.crew) : tc.cast);
    const creditCard = (c, mt) => {
      const title = (mt === 'movie' ? c.title : c.name) || '';
      const date  = dateOf(c);
      const year  = yearOf(date);
      const posterPath = c.poster_path || '';
      return `
        <article class="credit-card" data-id="${Number(c.id) || 0}" data-type="${mt}"
          data-title="${escapeAttr(title)}" data-date="${escapeAttr(date)}" data-poster="${escapeAttr(posterPath)}"
          tabindex="0" role="button" aria-label="${escapeAttr(year !== '-' ? `${title} (${year})` : title)}">
          <div class="credit-poster">
            ${state.lowData ? '' : posterImg(posterPath, '', { thumb: true })}
          </div>
          <div class="credit-info">
            <div class="credit-title" title="${escapeAttr(title)}">${escapeHtml(title)}</div>
            ${year !== '-' ? `<div class="credit-year">${escapeHtml(year)}</div>` : ''}
          </div>
        </article>`;
    };
    els.actorContent.innerHTML = `
      <div class="actor-header">
        <div class="actor-photo-lg">${profileImg(p.profile_path, '')}</div>
        <div>
          <h2 class="actor-name">${escapeHtml(p.name||'')}</h2>
          ${p.known_for_department ? `<div class="actor-known-for">Known for ${escapeHtml(p.known_for_department.toLowerCase())}</div>` : ''}
        </div>
      </div>
      ${movies.length ? `<section class="actor-section"><h3 class="section-label">Movies</h3><div class="credit-grid">${movies.map(c => creditCard(c, 'movie')).join('')}</div></section>` : ''}
      ${tvs.length ? `<section class="actor-section"><h3 class="section-label">Shows</h3><div class="credit-grid">${tvs.map(c => creditCard(c, 'tv')).join('')}</div></section>` : ''}
    `;
    qsa('.credit-grid', els.actorContent).forEach(g => staggerIn(Array.from(g.children)));
    attachImageLoaders(els.actorContent);
  }).catch(() => {
    if (token === actorToken) els.actorContent.innerHTML = noteHtml('Couldn’t load this person.', true);
  });
}


/* ---------- 12. CAST GRID ---------- */
function showCastGrid(list, withRole) {
  const html = list.map(p => renderPerson(p, withRole ? p.character : '')).join('');
  els.castGridContent.innerHTML = `
    <h2 class="overlay-heading">${withRole ? 'Cast' : 'People'}</h2>
    <div class="people-grid">${html}</div>
  `;
  staggerIn(Array.from(qsa('.people-grid', els.castGridContent)[0].children));
  attachImageLoaders(els.castGridContent);
  showOverlay(els.castGridOverlay);
}

export {
  ACTOR_CREDITS_MAX, showActor, showCastGrid, getCurrentActorId
};
