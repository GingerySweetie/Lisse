import type { BookAnnotation } from '../../types';
import { resolveTextAnchor } from './anchors';

/** Wrap annotation quotes in the rendered reader without changing layout flow. */
export function paintTextHighlights(root: HTMLElement, content: string, items: BookAnnotation[]): void {
  root.querySelectorAll('mark.reader-mark').forEach((node) => {
    const parent = node.parentNode;
    if (!parent) return;
    while (node.firstChild) parent.insertBefore(node.firstChild, node);
    parent.removeChild(node);
    parent.normalize();
  });

  for (const item of items) {
    if (!item.quote) continue;
    const range = resolveTextAnchor(content, {
      start: item.start ?? item.position,
      end: item.end ?? (item.start ?? item.position) + item.quote.length,
      quote: item.quote,
      prefix: item.prefix ?? '',
      suffix: item.suffix ?? '',
    });
    const needle = range ? content.slice(range.start, range.end) : item.quote;
    wrapFirst(root, needle, item.kind === 'note');
  }
}

function wrapFirst(root: HTMLElement, needle: string, noted: boolean): void {
  if (!needle.trim()) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const text = node.textContent ?? '';
    const at = text.indexOf(needle);
    if (at >= 0 && node.parentElement && !node.parentElement.closest('mark.reader-mark')) {
      const mark = document.createElement('mark');
      mark.className = noted ? 'reader-mark is-note' : 'reader-mark';
      const after = (node as Text).splitText(at);
      after.splitText(needle.length);
      mark.append(after);
      node.parentElement.insertBefore(mark, after.nextSibling);
      return;
    }
    node = walker.nextNode();
  }
}
