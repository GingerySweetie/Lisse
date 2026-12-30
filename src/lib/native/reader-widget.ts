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
  bookId: string;
  prepare?: boolean;
  position: number;
  updatedAt: number;
  missing?: boolean;
}

export interface ReaderWidgetPlugin {
  getInitialOpen(): Promise<{ open: WidgetOpenPayload | null }>;
  syncCatalog(opts: { books: WidgetCatalogBook[] }): Promise<void>;
  getProgressSnapshot(): Promise<{ progress: WidgetProgressRow[]; boundBookIds: string[] }>;
  putProgress(opts: WidgetProgressRow): Promise<WidgetProgressRow>;
  beginWrite(opts: { bookId: string; format: string }): Promise<void>;
  appendWrite(opts: { bookId: string; format: string; data: string }): Promise<void>;
  finishWrite(opts: { bookId: string; format: string }): Promise<void>;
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

export async function writeWidgetFile(
  bookId: string,
  format: string,
  bytes: Uint8Array,
): Promise<void> {
  await ReaderWidget.beginWrite({ bookId, format });
  const size = 192 * 1024;
  for (let i = 0; i < bytes.length; i += size) {
    await ReaderWidget.appendWrite({
      bookId,
      format,
      data: bytesToBase64(bytes.subarray(i, i + size)),
    });
  }
  await ReaderWidget.finishWrite({ bookId, format });
}

export default ReaderWidget;
