import { db } from '../../db';
import ReaderWidget, {
  readerWidgetAvailable,
  writeWidgetFile,
  type WidgetProgressRow,
} from '../native/reader-widget';
import { catalogFromBooks, mergeProgress } from './widget-model';

export { catalogFromBooks, mergeProgress };

export async function pullWidgetProgress(): Promise<void> {
  if (!readerWidgetAvailable()) return;
  try {
    const snap = await ReaderWidget.getProgressSnapshot();
    for (const row of snap.progress ?? []) {
      const book = await db.books.get(row.bookId);
      if (!book) continue;
      const merged = mergeProgress(
        { position: book.lastPosition ?? 0, updatedAt: book.updatedAt },
        { position: row.position, updatedAt: row.updatedAt },
      );
      if (merged.position !== (book.lastPosition ?? 0) || merged.updatedAt !== book.updatedAt) {
        await db.books.update(book.id, {
          lastPosition: Math.max(0, merged.position),
          updatedAt: merged.updatedAt,
        });
      }
    }
  } catch {
    // Older APKs have no widget plugin.
  }
}

export async function pushCatalog(): Promise<void> {
  if (!readerWidgetAvailable()) return;
  const books = await db.books.toArray();
  await ReaderWidget.syncCatalog({ books: catalogFromBooks(books) });
}

export async function exportBoundBooks(extraIds: string[] = []): Promise<void> {
  if (!readerWidgetAvailable()) return;
  const snap = await ReaderWidget.getProgressSnapshot();
  const ids = new Set([...(snap.boundBookIds ?? []), ...extraIds]);
  for (const id of ids) {
    await exportBook(id);
  }
}

export async function exportBook(bookId: string): Promise<void> {
  if (!readerWidgetAvailable()) return;
  const book = await db.books.get(bookId);
  if (!book || book.format === 'dict') return;
  if (book.format === 'pdf') {
    const record = await db.pdfFiles.get(bookId);
    if (!record) return;
    const buf = new Uint8Array(await record.file.arrayBuffer());
    await writeWidgetFile(bookId, 'pdf', buf);
    return;
  }
  const bytes = new TextEncoder().encode(book.content ?? '');
  await writeWidgetFile(bookId, book.format, bytes);
}

export async function pushBookProgress(bookId: string, position: number): Promise<void> {
  if (!readerWidgetAvailable()) return;
  try {
    const row: WidgetProgressRow = {
      bookId,
      position: Math.max(0, position),
      updatedAt: Date.now(),
    };
    await ReaderWidget.putProgress(row);
  } catch {
    // Ignore missing plugin.
  }
}

export async function dropWidgetBook(bookId: string): Promise<void> {
  if (!readerWidgetAvailable()) return;
  try {
    await ReaderWidget.dropBook({ bookId });
  } catch {
    // Ignore missing plugin.
  }
}

export async function syncReaderWidgets(extraIds: string[] = []): Promise<void> {
  if (!readerWidgetAvailable()) return;
  try {
    await pullWidgetProgress();
    await pushCatalog();
    await exportBoundBooks(extraIds);
    await ReaderWidget.refresh();
  } catch {
    // Widget sync must never break the reader.
  }
}
