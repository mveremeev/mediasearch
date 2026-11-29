import { clearCurrentDetail } from './detail.js';
import { closeListMenu } from './list-menu.js';
import { overlayClosed } from './router.js';
import { els, qs, qsa } from './state.js';

/* ---------- Overlay helpers ---------- */
/* Overlays are modal: everything else on the page goes inert while one is
   open, focus moves into it, and closing returns focus to whatever opened it.
   Without this, Tab walked the grid hidden behind the backdrop and Escape
   dropped focus onto <body>. */
const openers = new WeakMap();
const zOf = (el) => Number(getComputedStyle(el).zIndex) || 0;
const topOverlay = () => qsa('.overlay.active').reduce((top, el) => (!top || zOf(el) >= zOf(top)) ? el : top, null);
/* Make every top-level element except `active` inert (or none, when null). */
function setInertExcept(active) {
  Array.from(document.body.children).forEach(child => {
    // The list menu floats above overlays and must stay reachable.
    if (child.tagName === 'SCRIPT' || child.id === 'list-menu' || child.id === 'toast') return;
    child.inert = !!active && child !== active;
  });
}
function showOverlay(el) {
  const wasOpen = el.classList.contains('active');
  el.classList.add('active');
  el.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  if (wasOpen) {
    /* Content swapped in place (e.g. a credit picked from the actor overlay):
       the element that had focus may be gone, so put focus back inside. */
    if (!el.contains(document.activeElement)) qs('.overlay-close', el)?.focus({ preventScroll: true });
    return;
  }
  const opener = document.activeElement;
  if (opener && opener !== document.body && !el.contains(opener)) openers.set(el, opener);
  setInertExcept(el);
  const target = qs('.overlay-close', el) || qs('[role="dialog"]', el);
  if (target) target.focus({ preventScroll: true });
}
function hideOverlay(el) {
  if (!el.classList.contains('active')) return;
  el.classList.remove('active');
  el.setAttribute('aria-hidden', 'true');
  const next = topOverlay();
  setInertExcept(next);
  // restore scroll only if no overlay still active
  if (!next) document.body.style.overflow = '';
  const opener = openers.get(el);
  openers.delete(el);
  /* Only hand focus back when focus was inside the overlay being closed — if
     the close came from opening another overlay, that one already took it. */
  const focusWasInside = !document.activeElement || document.activeElement === document.body || el.contains(document.activeElement);
  if (!focusWasInside) return;
  if (opener && opener.isConnected && !opener.closest('[inert]')) opener.focus({ preventScroll: true });
  else if (next) (qs('.overlay-close', next) || next).focus({ preventScroll: true });
}
/* Single teardown path so the close button, a backdrop click and Escape can
   never drift apart. Detail also drops currentDetail, otherwise a later
   collection:change would keep re-rendering a row nobody is looking at. */
function closeOverlay(el, { fromRoute = false } = {}) {
  if (!el.classList.contains('active')) return;
  closeListMenu(false);
  hideOverlay(el);
  if (el === els.detailOverlay) clearCurrentDetail();
  // A user close steps history back over the entry its opening pushed.
  if (!fromRoute) overlayClosed(el);
}
/* Wire the two ways every overlay closes itself. */
function wireOverlay(overlay, closeBtn) {
  if (closeBtn) closeBtn.addEventListener('click', () => closeOverlay(overlay));
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeOverlay(overlay); });
}
/* Escape closes the top-most overlay only, so stacked popups unwind one at a
   time. Reads the same --overlay-z scale the stylesheet defines, so a new
   overlay participates just by having a z-index. */
function closeTopOverlay() {
  const top = topOverlay();
  if (top) closeOverlay(top);
}

export {
  showOverlay, hideOverlay, closeOverlay, wireOverlay, closeTopOverlay, topOverlay
};
