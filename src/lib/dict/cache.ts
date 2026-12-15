import type { OpenDictionary } from './record.ts';

const sessions = new Map<string, OpenDictionary>();

export function getSession(bookId: string): OpenDictionary | undefined {
  return sessions.get(bookId);
}

export function putSession(bookId: string, dict: OpenDictionary): void {
  sessions.set(bookId, dict);
}

export function dropSession(bookId: string): void {
  sessions.delete(bookId);
}
