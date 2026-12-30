import { db } from '../../db';
import ReaderWidget, {
  MAX_WIDGET_BOOK_BYTES,
  readerWidgetAvailable,
  writeWidgetFile,
  type WidgetProgressRow,
} from '../native/reader-widget';
import { bookRevision, catalogFromBooks, mergeProgress, shouldExportBook } from './widget-model';

export { bookRevision, catalogFromBooks, mergeProgress, shouldExportBook };

let inflight: Promise<void> | null = null;
let queuedExtra: string[] | null = null;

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
  const cache = new Map((snap.cache ?? []).map((row) => [row.bookId, row]));
  for (const id of ids) {
    await exportBook(id, cache.get(id), snap.maxBookBytes ?? MAX_WIDGET_BOOK_BYTES);
  }
}

export async function exportBook(
  bookId: string,
  cache?: { revision: string; tooLarge: boolean },
  maxBytes = MAX_WIDGET_BOOK_BYTES,
): Promise<void> {
  if (!readerWidgetAvailable()) return;
  const book = await db.books.get(bookId);
  if (!book || book.format === 'dict') return;
  if (book.format === 'pdf') {
    const record = await db.pdfFiles.get(bookId);
    if (!record) return;
    const size = record.file.size;
    const revision = bookRevision(book.updatedAt, size);
    if (!shouldExportBook(revision, cache, size, maxBytes) && size <= maxBytes) return;
    if (size > maxBytes) {
      await ReaderWidget.beginWrite({
        bookId,
        format: 'pdf',
        revision,
        expectedBytes: size,
      }).catch(() => {});
      return;
    }
    const buf = new Uint8Array(await record.file.arrayBuffer());
    await writeWidgetFile(bookId, 'pdf', buf, revision);
    return;
  }
  const bytes = new TextEncoder().encode(book.content ?? '');
  const revision = bookRevision(book.updatedAt, bytes.byteLength);
  if (!shouldExportBook(revision, cache, bytes.byteLength, maxBytes) && bytes.byteLength <= maxBytes) {
    return;
  }
  if (bytes.byteLength > maxBytes) {
    await ReaderWidget.beginWrite({
      bookId,
      format: book.format,
      revision,
      expectedBytes: bytes.byteLength,
    }).catch(() => {});
    return;
  }
  await writeWidgetFile(bookId, book.format, bytes, revision);
}

export async function pushBookProgress(bookId: string, position: number, updatedAt = Date.now()): Promise<void> {
  if (!readerWidgetAvailable()) return;
  try {
    const row: WidgetProgressRow = {
      bookId,
      position: Math.max(0, position),
      updatedAt,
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

async function runSync(extraIds: string[]): Promise<void> {
  await pullWidgetProgress();
  await pushCatalog();
  await exportBoundBooks(extraIds);
  await ReaderWidget.refresh();
}

export async function syncReaderWidgets(extraIds: string[] = []): Promise<void> {
  if (!readerWidgetAvailable()) return;
  if (inflight) {
    queuedExtra = [...new Set([...(queuedExtra ?? []), ...extraIds])];
    return inflight;
  }
  inflight = (async () => {
    try {
      await runSync(extraIds);
      while (queuedExtra) {
        const next = queuedExtra;
        queuedExtra = null;
        await runSync(next);
      }
    } catch {
      // Widget sync must never break the reader.
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
