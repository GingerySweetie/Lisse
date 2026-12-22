/** Map between rendered reader text and book.content offsets. */

export function renderedText(root: HTMLElement): string {
  return root.innerText ?? root.textContent ?? '';
}

export function offsetFromSelection(_root: HTMLElement, content: string, hint: number): number {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return hint;
  const selected = sel.toString();
  if (!selected.trim()) return hint;
  const around = Math.max(0, hint - 400);
  const windowText = content.slice(around, Math.min(content.length, hint + 800));
  const local = windowText.indexOf(selected);
  if (local >= 0) return around + local;
  const anywhere = content.indexOf(selected);
  return anywhere >= 0 ? anywhere : hint;
}

export function selectionOffsets(
  root: HTMLElement,
  content: string,
  hint: number,
): { start: number; end: number; text: string } | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const text = sel.toString();
  if (!text.trim()) return null;
  if (!root.contains(sel.anchorNode) && !root.contains(sel.focusNode)) return null;
  const start = offsetFromSelection(root, content, hint);
  return { start, end: start + text.length, text };
}

export function scrollChildIntoView(container: HTMLElement, child: HTMLElement | null): void {
  if (!child) return;
  const c = container.getBoundingClientRect();
  const r = child.getBoundingClientRect();
  container.scrollTop += r.top - c.top - 12;
}

export function findParagraphByOffset(root: HTMLElement, offset: number): HTMLElement | null {
  const nodes = [...root.querySelectorAll<HTMLElement>('[data-offset]')];
  let best: HTMLElement | null = null;
  for (const node of nodes) {
    const start = Number(node.dataset.offset ?? '0');
    if (start <= offset) best = node;
    else break;
  }
  return best ?? nodes[0] ?? null;
}

export function firstVisibleOffset(container: HTMLElement, root: HTMLElement, fallback: number): number {
  const nodes = [...root.querySelectorAll<HTMLElement>('[data-offset]')];
  if (nodes.length === 0) return fallback;
  const top = container.getBoundingClientRect().top + 8;
  for (const node of nodes) {
    const rect = node.getBoundingClientRect();
    if (rect.bottom >= top) return Number(node.dataset.offset ?? fallback);
  }
  return Number(nodes[nodes.length - 1]?.dataset.offset ?? fallback);
}
