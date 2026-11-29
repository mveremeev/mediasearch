/* ---------- 0. TRUSTED TYPES ----------
   CSP ships with `require-trusted-types-for 'script'`, so every innerHTML /
   insertAdjacentHTML string passes through this default policy.

   Strings we build are escaped at the data boundaries (escapeHtml /
   escapeAttr / safeImgPath / sanitizeEntry). This policy is the backstop for
   anything that slips through: our own templates never contain the markup
   checked below, so a string that does is an injection and is dropped instead
   of being rendered. Script and script-URL sinks are never used by this site,
   so they are refused outright.

   The check walks real tags only. Escaping guarantees text content has no raw
   `<` and attribute values have no raw `"`, `<` or `>`, so anything inside a
   quoted value or between tags is data — a title like "Season One = Love" or
   an already-escaped `onerror=` must not trip it. (A regex over the whole
   string did, blanking entire result pages.) */
const BLOCKED_TAGS = new Set(['script', 'iframe', 'frame', 'object', 'embed', 'base', 'meta', 'link', 'style', 'form']);
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'srcset']);
const TAG_RE  = /<\s*\/?\s*([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const ATTR_RE = /([^\s=/>"']+)\s*(?:=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;

/* Decode numeric entities and drop whitespace/control characters, so
   `java&#115;cript:` or `java\tscript:` can't slip past the scheme check. */
const normalizeUrl = (v) => v
  .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&colon;/gi, ':')
  .replace(/[\s\u0000-\u001f]+/g, '')
  .toLowerCase();

function isUnsafeHtml(html) {
  for (const [, rawName, attrs] of html.matchAll(TAG_RE)) {
    if (BLOCKED_TAGS.has(rawName.toLowerCase())) return true;
    for (const [, rawAttr, rawVal] of attrs.matchAll(ATTR_RE)) {
      const name = rawAttr.toLowerCase();
      if (name.startsWith('on')) return true;
      if (rawVal && URL_ATTRS.has(name)) {
        const val = normalizeUrl(rawVal.replace(/^["']|["']$/g, ''));
        if (/^(?:javascript|vbscript):|^data:text\/html/.test(val)) return true;
      }
    }
  }
  return false;
}

if (window.trustedTypes && window.trustedTypes.createPolicy) {
  try {
    window.trustedTypes.createPolicy('default', {
      createHTML: (s) => {
        if (isUnsafeHtml(s)) {
          console.error('Trusted Types: blocked unsafe HTML', s.slice(0, 200));
          return '';
        }
        return s;
      },
      createScriptURL: () => null,
      createScript: () => null,
    });
  } catch { /* policy already exists (HMR / double-load) */ }
}
