import { db } from '../../db';
import { findExactEntries, findEntry, foldKey } from '../dict/bands';
import { openDictionary } from '../dict/store';
import { readEntries } from '../dict/record';
import type { DictEntryView } from '../dict/types';
import type { Book } from '../../types';

export interface ShelfDictionary {
  id: string;
  title: string;
}

export interface DictLookupResult {
  status: 'no-dict' | 'missing' | 'empty' | 'hit';
  query: string;
  dictId?: string;
  dictTitle?: string;
  entries: DictEntryView[];
}

export async function listShelfDictionaries(): Promise<ShelfDictionary[]> {
  const books = await db.books.filter((book) => book.format === 'dict').toArray();
  return books
    .map((book: Book) => ({ id: book.id, title: book.title }))
    .sort((a, b) => a.title.localeCompare(b.title, 'zh'));
}

export async function lookupShelfDictionary(
  query: string,
  preferredId: string | null,
): Promise<DictLookupResult> {
  const dicts = await listShelfDictionaries();
  if (dicts.length === 0) return { status: 'no-dict', query, entries: [] };
  const chosen = dicts.find((item) => item.id === preferredId) ?? dicts[0]!;
  const opened = await openDictionary(chosen.id);
  if (!opened) return { status: 'missing', query, dictId: chosen.id, dictTitle: chosen.title, entries: [] };

  const exact = findExactEntries(opened, query);
  if (exact.length > 0) {
    const entries: DictEntryView[] = [];
    for (const index of exact) {
      const rows = await readEntries(opened, index, 1);
      if (rows[0]) entries.push(rows[0]);
    }
    return {
      status: entries.length ? 'hit' : 'empty',
      query,
      dictId: chosen.id,
      dictTitle: chosen.title,
      entries,
    };
  }

  const fuzzy = findEntry(opened, query);
  if (fuzzy?.exact) {
    const rows = await readEntries(opened, fuzzy.index, 1);
    return {
      status: rows.length ? 'hit' : 'empty',
      query,
      dictId: chosen.id,
      dictTitle: chosen.title,
      entries: rows,
    };
  }

  // Same spelling after folding, even when the stored headword kept punctuation.
  const folded = foldKey(query);
  if (folded && fuzzy && foldKey(opened.keys[fuzzy.index] ?? '') === folded) {
    const rows = await readEntries(opened, fuzzy.index, 1);
    return {
      status: rows.length ? 'hit' : 'empty',
      query,
      dictId: chosen.id,
      dictTitle: chosen.title,
      entries: rows,
    };
  }

  return { status: 'empty', query, dictId: chosen.id, dictTitle: chosen.title, entries: [] };
}
