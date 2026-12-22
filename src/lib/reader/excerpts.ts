import type { Book, BookAnnotation, TocEntry } from '../../types';
import { chapterAt } from './search.ts';

export function sortAnnotations(items: BookAnnotation[]): BookAnnotation[] {
  return [...items].sort((a, b) => {
    if (a.position !== b.position) return a.position - b.position;
    const ay = a.y ?? a.rects?.[0]?.y ?? 0;
    const by = b.y ?? b.rects?.[0]?.y ?? 0;
    if (ay !== by) return ay - by;
    return a.createdAt - b.createdAt;
  });
}

export function annotationLocationLabel(
  book: Pick<Book, 'format' | 'toc'>,
  item: BookAnnotation,
): string {
  if (book.format === 'pdf') {
    const page = item.page ?? item.position + 1;
    return `第 ${page} 页`;
  }
  return chapterAt(book.toc as TocEntry[] | undefined, item.start ?? item.position) ?? `位置 ${item.position}`;
}

export function exportAnnotationsMarkdown(
  book: Pick<Book, 'title' | 'format' | 'toc'>,
  items: BookAnnotation[],
): string {
  const lines = [`# ${book.title}`, '', '摘录与批注', ''];
  const sorted = sortAnnotations(items);
  if (sorted.length === 0) {
    lines.push('（还没有划线或批注）', '');
    return lines.join('\n');
  }
  for (const item of sorted) {
    lines.push(`## ${annotationLocationLabel(book, item)}`);
    if (item.quote) {
      lines.push('', `> ${item.quote.replace(/\n+/g, ' ')}`, '');
    } else if (item.kind === 'pin') {
      lines.push('', '_图上笔记_', '');
    }
    if (item.note) lines.push(item.note, '');
    else if (item.kind === 'underline') lines.push('');
  }
  return lines.join('\n');
}
