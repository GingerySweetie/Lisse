const ALLOWED = new Set([
  'a', 'abbr', 'b', 'big', 'blockquote', 'br', 'caption', 'center', 'code',
  'col', 'colgroup', 'dd', 'div', 'dl', 'dt', 'em', 'font', 'h1', 'h2', 'h3',
  'h4', 'h5', 'h6', 'hr', 'i', 'img', 'li', 'ol', 'p', 'pre', 'rp', 'rt',
  'ruby', 's', 'small', 'span', 'strong', 'sub', 'sup', 'table', 'tbody',
  'td', 'th', 'thead', 'tr', 'u', 'ul', 'wbr',
]);

const DROP = new Set([
  'base', 'button', 'embed', 'form', 'iframe', 'input', 'link', 'math',
  'meta', 'object', 'script', 'style', 'svg', 'textarea',
]);

export function lookupWordFromHref(href: string): string | null {
  const match = href.trim().match(/^(?:entry|bword):\/\/([^#]+)/i);
  if (!match?.[1]) return null;
  const raw = match[1].replace(/\/+$/, '');
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function rewriteAnchor(el: Element) {
  const href = el.getAttribute('href') ?? '';
  const lookup = lookupWordFromHref(href);
  if (lookup) {
    el.setAttribute('href', '#');
    el.setAttribute('data-lookup', lookup);
    return;
  }
  if (/^https?:\/\//i.test(href)) {
    el.setAttribute('rel', 'noreferrer');
    el.setAttribute('target', '_blank');
    return;
  }
  el.removeAttribute('href');
}

function scrub(el: Element) {
  for (const child of [...el.children]) {
    const tag = child.tagName.toLowerCase();
    if (DROP.has(tag)) {
      child.remove();
      continue;
    }
    if (!ALLOWED.has(tag)) {
      scrub(child);
      while (child.firstChild) el.insertBefore(child.firstChild, child);
      child.remove();
      continue;
    }
    scrub(child);
    for (const attr of [...child.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || name === 'style' || name === 'srcset') {
        child.removeAttribute(attr.name);
      }
    }
    if (tag === 'a') rewriteAnchor(child);
    if (tag === 'img') {
      const src = child.getAttribute('src') ?? '';
      if (!/^https?:/i.test(src) && !src.startsWith('data:image/')) child.remove();
    }
  }
}

/** Keep dictionary HTML readable and drop scripts, handlers, and local media. */
export function sanitizeDefinitionHtml(html: string): string {
  const doc = new DOMParser().parseFromString(
    `<div id="dict-root">${html}</div>`,
    'text/html',
  );
  const root = doc.getElementById('dict-root');
  if (!root) return '';
  scrub(root);
  return root.innerHTML;
}
