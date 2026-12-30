import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { bytesToBase64 } from '../reader/widget-model';

export interface WidgetCatalogBook {
  id: string;
  title: string;
  author?: string;
  format: string;
  lastPosition: number;
  totalChars: number;
  updatedAt: number;
}

export interface WidgetProgressRow {
  bookId: string;
  position: number;
  updatedAt: number;
}

export interface WidgetOpenPayload {
  eventId: string;
  bookId: string;
  prepare?: boolean;
  position: number;
  updatedAt: number;
  missing?: boolean;
  unbound?: boolean;
}

export interface WidgetCacheRow {
  bookId: string;
  revision: string;
  bytes: number;
  tooLarge: boolean;
}

export interface ReaderWidgetPlugin {
  getInitialOpen(): Promise<{ open: WidgetOpenPayload | null }>;
  syncCatalog(opts: { books: WidgetCatalogBook[] }): Promise<void>;
  getProgressSnapshot(): Promise<{
    progress: WidgetProgressRow[];
    boundBookIds: string[];
    cache: WidgetCacheRow[];
    maxBookBytes: number;
  }>;
  putProgress(opts: WidgetProgressRow): Promise<WidgetProgressRow>;
  beginWrite(opts: {
    bookId: string;
    format: string;
    revision: string;
    expectedBytes: number;
  }): Promise<{ sessionId: string }>;
  appendWrite(opts: { sessionId: string; data: string }): Promise<void>;
  finishWrite(opts: { sessionId: string; bookId: string }): Promise<void>;
  abortWrite(opts: { sessionId: string }): Promise<void>;
  dropBook(opts: { bookId: string }): Promise<void>;
  refresh(): Promise<void>;
  addListener(
    event: 'widgetOpen',
    cb: (data: WidgetOpenPayload) => void,
  ): Promise<PluginListenerHandle>;
}

const ReaderWidget = registerPlugin<ReaderWidgetPlugin>('ReaderWidget');

export function readerWidgetAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export { bytesToBase64 } from '../reader/widget-model';

export const MAX_WIDGET_BOOK_BYTES = 96 * 1024 * 1024;

export async function writeWidgetFile(
  bookId: string,
  format: string,
  bytes: Uint8Array,
  revision: string,
): Promise<void> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  await writeWidgetBlob(bookId, format, new Blob([copy.buffer]), revision);
}

export async function writeWidgetBlob(
  bookId: string,
  format: string,
  blob: Blob,
  revision: string,
): Promise<void> {
  if (blob.size > MAX_WIDGET_BOOK_BYTES) {
    throw new Error('book too large');
  }
  const { sessionId } = await ReaderWidget.beginWrite({
    bookId,
    format,
    revision,
    expectedBytes: blob.size,
  });
  try {
    const size = 192 * 1024;
    for (let offset = 0; offset < blob.size; offset += size) {
      const slice = blob.slice(offset, Math.min(blob.size, offset + size));
      const bytes = new Uint8Array(await slice.arrayBuffer());
      await ReaderWidget.appendWrite({
        sessionId,
        data: bytesToBase64(bytes),
      });
    }
    await ReaderWidget.finishWrite({ sessionId, bookId });
  } catch (err) {
    await ReaderWidget.abortWrite({ sessionId }).catch(() => {});
    throw err;
  }
}

export default ReaderWidget;
