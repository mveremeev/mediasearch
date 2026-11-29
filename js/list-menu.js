import { applyCollectionAction, getEntry, isActionActive } from './collection.js';
import { ICONS } from './config.js';
import { els, qs, qsa } from './state.js';
import { getMediaType } from './util.js';

/* ---------- ADD-TO-LIST MENU ----------
   One shared popover for "where is this title in my list": a status
   (Want to watch / Watching / Watched) and an opinion on one scale
   (Dislike / Like / Favourite). Storage is unchanged — status and rating
   were already exclusive within themselves, and Favourite already cleared
   Like/Dislike — so this is the same six actions, grouped the way they
   actually behave. Opened from a card's bookmark (hover devices) and from
   the detail view's "Add to list" button. */
const STATUS_KEYS  = ['want', 'watching', 'watched'];
const OPINION_KEYS = ['disliked', 'liked', 'favourite'];
const LABELS = {
  want: 'To watch', watching: 'Watching', watched: 'Watched',
  disliked: 'Dislike', liked: 'Like', favourite: 'Favourite',
};

let menuItem = null;
let menuTrigger = null;

const rowHtml = (keys) => keys.map(key => `
  <button type="button" class="list-opt" data-coll-action="${key}" aria-pressed="false">
    <span class="list-opt-icon">${ICONS[key]}</span><span>${LABELS[key]}</span>
  </button>`).join('');

function syncListMenu() {
  if (!menuItem || els.listMenu.hidden) return;
  const entry = getEntry(menuItem.id, getMediaType(menuItem)) || {};
  qsa('.list-opt', els.listMenu).forEach(btn => {
    btn.setAttribute('aria-pressed', isActionActive(entry, btn.dataset.collAction) ? 'true' : 'false');
  });
}

/* Below the trigger, right-aligned to it, flipped above when there's no room
   and clamped to the viewport. Reads first, then writes, to avoid a forced
   reflow between them. */
function positionMenu() {
  const r = menuTrigger.getBoundingClientRect();
  const m = els.listMenu.getBoundingClientRect();
  const vw = window.innerWidth, vh = window.innerHeight;
  let left = Math.min(Math.max(8, r.right - m.width), vw - m.width - 8);
  let top = r.bottom + 6;
  if (top + m.height > vh - 8 && r.top - m.height - 6 > 8) top = r.top - m.height - 6;
  els.listMenu.style.left = `${Math.max(8, left)}px`;
  els.listMenu.style.top  = `${Math.max(8, top)}px`;
}

function openListMenu(trigger, item) {
  if (menuTrigger === trigger && !els.listMenu.hidden) { closeListMenu(); return; }
  if (!els.listMenu.hidden) closeListMenu(false);
  menuItem = item;
  menuTrigger = trigger;
  els.listMenu.hidden = false;
  syncListMenu();
  positionMenu();
  trigger.setAttribute('aria-expanded', 'true');
  (qs('.list-opt[aria-pressed="true"]', els.listMenu) || qs('.list-opt', els.listMenu)).focus({ preventScroll: true });
}

function closeListMenu(returnFocus = true) {
  if (els.listMenu.hidden) return;
  els.listMenu.hidden = true;
  if (menuTrigger) {
    menuTrigger.setAttribute('aria-expanded', 'false');
    if (returnFocus && menuTrigger.isConnected) menuTrigger.focus({ preventScroll: true });
  }
  menuItem = null;
  menuTrigger = null;
}

function wireListMenu() {
  qs('[data-group="status"]', els.listMenu).innerHTML = rowHtml(STATUS_KEYS);
  qs('[data-group="opinion"]', els.listMenu).innerHTML = rowHtml(OPINION_KEYS);

  els.listMenu.addEventListener('click', (e) => {
    const btn = e.target.closest('.list-opt');
    if (btn && menuItem) applyCollectionAction(menuItem, btn.dataset.collAction);
  });
  // Arrow keys move between options; Tab leaves the menu and closes it.
  els.listMenu.addEventListener('keydown', (e) => {
    const opts = qsa('.list-opt', els.listMenu);
    const i = opts.indexOf(document.activeElement);
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); opts[(i + 1) % opts.length].focus(); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); opts[(i - 1 + opts.length) % opts.length].focus(); }
    else if (e.key === 'Tab') closeListMenu(false);
  });
  /* Escape closes the menu only — captured first so it doesn't also close
     the overlay underneath. */
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !els.listMenu.hidden) {
      e.stopImmediatePropagation();
      closeListMenu();
    }
  }, true);
  document.addEventListener('pointerdown', (e) => {
    if (els.listMenu.hidden) return;
    if (els.listMenu.contains(e.target) || (menuTrigger && menuTrigger.contains(e.target))) return;
    closeListMenu(false);
  });
  // A fixed popover can't follow its trigger through a scroll.
  document.addEventListener('scroll', (e) => {
    if (!els.listMenu.hidden && !els.listMenu.contains(e.target)) closeListMenu(false);
  }, { capture: true, passive: true });
  window.addEventListener('resize', () => closeListMenu(false));
  document.addEventListener('collection:change', syncListMenu);
}

/* Short summary of an entry for the detail button: "Watching · Like". */
function listSummary(entry) {
  if (!entry) return '';
  const parts = [];
  if (entry.status) parts.push(LABELS[entry.status]);
  if (entry.favourite) parts.push(LABELS.favourite);
  else if (entry.rating) parts.push(LABELS[entry.rating]);
  return parts.join(' · ');
}

/* The icon a saved card shows on its bookmark: status first, then opinion. */
function entryIcon(entry) {
  if (!entry) return ICONS.want;
  if (entry.status) return ICONS[entry.status];
  if (entry.favourite) return ICONS.favourite;
  if (entry.rating) return ICONS[entry.rating];
  return ICONS.want;
}
const isSaved = (entry) => !!(entry && (entry.status || entry.favourite || entry.rating));
/* Which action's icon entryIcon shows, for styling (only the bookmark and
   heart are drawn filled). */
function entryState(entry) {
  if (!entry) return '';
  return entry.status || (entry.favourite ? 'favourite' : entry.rating || '');
}

export {
  openListMenu, closeListMenu, wireListMenu, listSummary, entryIcon, entryState, isSaved, LABELS as LIST_LABELS
};
