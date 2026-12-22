import type { TocEntry } from '../../types';

export interface PdfOutlineNode {
  title: string;
  dest: string | unknown[] | null;
  items?: PdfOutlineNode[];
}

export interface PdfDestResolver {
  resolve(dest: string | unknown[] | null): Promise<number | null>;
}

/** Flatten a nested PDF outline into TOC rows. Unresolved destinations are skipped. */
export async function flattenPdfOutline(
  nodes: PdfOutlineNode[] | null | undefined,
  resolver: PdfDestResolver,
  level = 1,
): Promise<TocEntry[]> {
  if (!nodes || nodes.length === 0) return [];
  const out: TocEntry[] = [];
  for (const node of nodes) {
    const page = await resolver.resolve(node.dest);
    const title = (node.title || '').trim() || '未命名章节';
    if (page && page >= 1) {
      out.push({
        title,
        position: page - 1,
        level,
        page,
      });
    }
    if (node.items && node.items.length > 0) {
      const nested = await flattenPdfOutline(node.items, resolver, level + 1);
      out.push(...nested);
    }
  }
  return out;
}

export function tocIsEmpty(toc: TocEntry[] | undefined | null): boolean {
  return !toc || toc.length === 0;
}
