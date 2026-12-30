import { db } from '../../db';
import ReaderWidget, {
  MAX_WIDGET_BOOK_BYTES,
  readerWidgetAvailable,
  writeWidgetBlob,
  writeWidgetFile,
  type WidgetProgressRow,
} from '../native/reader-widget';
import {
  catalogFromBooks,
  mergeProgress,
  pdfContentRevision,
  progressPayload,
  SerialQueue,
  shouldExportBook,
  textContentRevision,
} from './widget-model';

export {
  catalogFromBooks,
  mergeProgress,
  shouldExportBook,
  textContentRevision,
  pdfContentRevision,
};

const progressQueue = new SerialQueue();
let inflight: Promise<void> | null = null;
let queuedExtra: string[] | null = null;

async function sliceBytes(blob: Blob, start: number, end: number): Promise<Uint8Array> {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

export async function revisionForBook(bookId: string): Promise<string | null> {
  const book = await db.books.get(bookId);
  if (!book || book.format === 'dict') return null;
  if (book.format === 'pdf') {
    const record = await db.pdfFiles.get(bookId);
    if (!record) return null;
    const size = record.file.size;
    const head = await sliceBytes(record.file, 0, Math.min(size, 64 * 1024));
    const tailStart = Math.max(0, size - 64 * 1024);
    const tail = await sliceBytes(record.file, tailStart, size);
    return pdfContentRevision(size, head, tail, book.contentRevision);
  }
  return textContentRevision(book.content ?? '', book.contentRevision);
}

export async function pullWidgetProgress(): Promise<void> {
  if (!readerWidgetAvailable()) return;
  await progressQueue.run(async () => {
    try {
      const snap = await ReaderWidget.getProgressSnapshot();
      for (const row of snap.progress ?? []) {
        await db.transaction('rw', db.books, async () => {
          const book = await db.books.get(row.bookId);
          if (!book) return;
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
        });
      }
    } catch {
      // Older APKs have no widget plugin.
    }
  });
}

export async function applyLocalProgress(
  bookId: string,
  position: number,
  updatedAt: number,
): Promise<void> {
  await progressQueue.run(async () => {
    await db.transaction('rw', db.books, async () => {
      const book = await db.books.get(bookId);
      if (!book) return;
      const merged = mergeProgress(
        { position: book.lastPosition ?? 0, updatedAt: book.updatedAt },
        { position, updatedAt },
      );
      await db.books.update(bookId, {
        lastPosition: Math.max(0, merged.position),
        updatedAt: merged.updatedAt,
      });
    });
    await pushBookProgress(bookId, position, updatedAt);
  });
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
    const revision = (await revisionForBook(bookId)) ?? pdfContentRevision(size, new Uint8Array(), new Uint8Array());
    if (book.contentRevision !== revision) {
      await db.books.update(bookId, { contentRevision: revision });
    }
    if (!shouldExportBook(revision, cache, size, maxBytes)) return;
    if (size > maxBytes) {
      await ReaderWidget.beginWrite({
        bookId,
        format: 'pdf',
        revision,
        expectedBytes: size,
      }).catch(() => {});
      return;
    }
    await writeWidgetBlob(bookId, 'pdf', record.file, revision);
    return;
  }
  const content = book.content ?? '';
  const revision = textContentRevision(content, book.contentRevision);
  if (book.contentRevision !== revision) {
    await db.books.update(bookId, { contentRevision: revision });
  }
  const bytes = new TextEncoder().encode(content);
  if (!shouldExportBook(revision, cache, bytes.byteLength, maxBytes)) return;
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

export async function pushBookProgress(
  bookId: string,
  position: number,
  updatedAt: number,
): Promise<void> {
  if (!readerWidgetAvailable()) return;
  try {
    const row: WidgetProgressRow = progressPayload(bookId, position, updatedAt);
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
