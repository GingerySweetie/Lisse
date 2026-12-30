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

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
