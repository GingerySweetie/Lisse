import type { Book } from '../../types';

export function catalogFromBooks(books: Book[]) {
  return books
    .filter((book) => book.format !== 'dict')
    .map((book) => ({
      id: book.id,
      title: book.title,
      author: book.author ?? '',
      format: book.format,
      lastPosition: book.lastPosition ?? 0,
      totalChars: book.totalChars,
      updatedAt: book.updatedAt,
    }));
}

export function mergeProgress(
  local: { position: number; updatedAt: number },
  incoming: { position: number; updatedAt: number },
): { position: number; updatedAt: number } {
  if (incoming.updatedAt > local.updatedAt) return incoming;
  if (incoming.updatedAt < local.updatedAt) return local;
  return incoming.position >= local.position ? incoming : local;
}

export function hashBytes(bytes: Uint8Array): string {
  let hash = 2166136261;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]!;
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

export function hashText(text: string): string {
  return hashBytes(new TextEncoder().encode(text));
}

export function textContentRevision(content: string, stored?: string): string {
  if (stored && stored.startsWith('t:') && stored.includes(`:${hashText(content)}:`)) {
    return stored;
  }
  return `t:${content.length}:${hashText(content)}`;
}

export function pdfImportRevision(bookId: string, createdAt: number, size: number): string {
  return `p:${bookId}:${createdAt}:${size}`;
}

export function pdfDigestRevision(size: number, digest: string): string {
  return `psha:${size}:${digest}`;
}

export async function digestBlob(
  blob: Blob,
  sliceSize = 192 * 1024,
): Promise<string> {
  let hash = 2166136261;
  for (let offset = 0; offset < blob.size; offset += sliceSize) {
    const bytes = new Uint8Array(await blob.slice(offset, Math.min(blob.size, offset + sliceSize)).arrayBuffer());
    for (let i = 0; i < bytes.length; i++) {
      hash ^= bytes[i]!;
      hash = Math.imul(hash, 16777619);
    }
  }
  return (hash >>> 0).toString(16);
}

export function bookRevision(updatedAt: number, size: number): string {
  // Kept for older tests; content identity must not use progress timestamps.
  return `legacy:${updatedAt}:${size}`;
}

export function shouldExportBook(
  revision: string,
  cache: { revision: string; tooLarge: boolean } | undefined,
  bytes: number,
  maxBytes = 96 * 1024 * 1024,
): boolean {
  if (bytes > maxBytes) {
    return !(cache?.tooLarge && cache.revision === revision);
  }
  if (!cache) return true;
  if (cache.tooLarge) return true;
  return cache.revision !== revision;
}

export function progressPayload(
  bookId: string,
  position: number,
  updatedAt: number,
): { bookId: string; position: number; updatedAt: number } {
  return { bookId, position: Math.max(0, position), updatedAt };
}

export class SerialQueue {
  private chain: Promise<void> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}

export class OpenEventConsumer {
  private readonly seen: string[] = [];
  private readonly limit: number;

  constructor(limit = 32) {
    this.limit = limit;
  }

  consume(eventId: string | undefined): boolean {
    if (!eventId) return false;
    if (this.seen.includes(eventId)) return false;
    this.seen.push(eventId);
    if (this.seen.length > this.limit) this.seen.shift();
    return true;
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
