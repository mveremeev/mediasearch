/* ---------- LOGO ----------
   The header mark cycles through the five logo variants once a minute,
   morphing between them (the shapes are shared and animated in CSS — see
   .logo-mark in styles.css). Clicking the mark morphs it straight away: a
   small easter egg.

   The favicon follows: during each morph it's animated at ~12 fps by
   snapshotting the mark's in-between state onto a canvas, then it settles
   on the variant's static file and isn't touched again until the next
   morph. Skipped (straight to the final icon) when the tab is hidden or the
   user prefers reduced motion. */
const VARIANTS = ['f1', 'b1', 'b2', 'b3', 'f2'];
const INTERVAL_MS = 60_000;
const FRAME_MS = 80;        // ~12 fps: smooth in Chrome/Firefox tab strips
const MORPH_MS = 800;       // a little longer than the CSS transition (0.7s)
const SIZE = 64;

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function wireLogo() {
  const mark = document.getElementById('logo-mark');
  const favicon = document.getElementById('favicon');
  if (!mark) return;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  let i = VARIANTS.indexOf(mark.dataset.variant);
  let timer = null;
  let animToken = 0;

  /* The mark's current (mid-transition) look as a standalone SVG string.
     CSS rules don't travel with a serialised image, so each shape's computed
     transform/opacity/fill is written as plain SVG attributes. (Not a style=""
     attribute: the CSP blocks inline styles, even on a detached clone.) The
     CSS transforms are around each shape's own centre (transform-box:
     fill-box), so the matrix is wrapped in translate(centre) … translate(-centre). */
  const GEOMETRY = ['x', 'y', 'width', 'height', 'rx', 'd'];
  function snapshot() {
    const shapes = Array.from(mark.children).map(el => {
      const cs = getComputedStyle(el);
      const attrs = GEOMETRY.filter(a => el.hasAttribute(a)).map(a => `${a}="${el.getAttribute(a)}"`);
      if (cs.transform && cs.transform !== 'none') {
        const b = el.getBBox(), cx = b.x + b.width / 2, cy = b.y + b.height / 2;
        attrs.push(`transform="translate(${cx} ${cy}) ${cs.transform} translate(${-cx} ${-cy})"`);
      }
      attrs.push(`opacity="${cs.opacity}"`, `fill="${cs.fill}"`);
      return `<${el.tagName} ${attrs.join(' ')}/>`;
    }).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${SIZE}" height="${SIZE}">${shapes}</svg>`;
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        ctx.clearRect(0, 0, SIZE, SIZE);
        ctx.drawImage(img, 0, 0, SIZE, SIZE);
        try { resolve(canvas.toDataURL('image/png')); } catch { resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    });
  }

  function animateFavicon(variant) {
    if (!favicon) return;
    const token = ++animToken;
    const finalHref = `icons/${variant}.svg`;
    if (document.hidden || reduceMotion.matches) { favicon.href = finalHref; return; }
    const start = performance.now();
    const step = () => {
      if (token !== animToken) return;                 // a newer morph took over
      if (performance.now() - start >= MORPH_MS) { favicon.href = finalHref; return; }
      snapshot().then(url => { if (url && token === animToken) favicon.href = url; });
      setTimeout(step, FRAME_MS);
    };
    step();
  }

  const show = (n) => {
    i = (n + VARIANTS.length) % VARIANTS.length;
    mark.dataset.variant = VARIANTS[i];
    animateFavicon(VARIANTS[i]);
  };
  const schedule = () => { clearInterval(timer); timer = setInterval(() => show(i + 1), INTERVAL_MS); };
  mark.addEventListener('click', () => { show(i + 1); schedule(); });
  schedule();
}

export { wireLogo };
