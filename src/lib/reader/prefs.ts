import { db } from '../../db';
import type { ReaderPrefs } from '../../types';
import { clampTypeset, DEFAULT_TYPESET } from './typeset';

const KEY = 'reader_prefs';

export const DEFAULT_READER_PREFS: ReaderPrefs = {
  volumeKeys: false,
  lastDictId: null,
  typeset: { ...DEFAULT_TYPESET },
};

export async function getReaderPrefs(): Promise<ReaderPrefs> {
  const row = await db.kv.get(KEY);
  const value = (row?.value ?? {}) as Partial<ReaderPrefs>;
  return {
    volumeKeys: Boolean(value.volumeKeys),
    lastDictId: typeof value.lastDictId === 'string' ? value.lastDictId : null,
    typeset: clampTypeset(value.typeset),
  };
}

export async function saveReaderPrefs(patch: Partial<ReaderPrefs>): Promise<ReaderPrefs> {
  const current = await getReaderPrefs();
  const next: ReaderPrefs = {
    volumeKeys: patch.volumeKeys ?? current.volumeKeys,
    lastDictId: patch.lastDictId === undefined ? current.lastDictId : patch.lastDictId,
    typeset: clampTypeset(patch.typeset ?? current.typeset),
  };
  await db.kv.put({ key: KEY, value: next });
  return next;
}
