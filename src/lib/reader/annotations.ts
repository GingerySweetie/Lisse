import { db } from '../../db';
import type { BookAnnotation } from '../../types';
import { newId } from '../id';

export async function listAnnotations(bookId: string): Promise<BookAnnotation[]> {
  return db.bookAnnotations.where({ bookId }).sortBy('position');
}

export async function addAnnotation(
  input: Omit<BookAnnotation, 'id' | 'createdAt'> & { id?: string },
): Promise<BookAnnotation> {
  const row: BookAnnotation = {
    ...input,
    id: input.id ?? newId(),
    createdAt: Date.now(),
  };
  await db.bookAnnotations.add(row);
  return row;
}

export async function updateAnnotationNote(id: string, note: string): Promise<void> {
  await db.bookAnnotations.update(id, { note: note.trim() || undefined });
}

export async function deleteAnnotation(id: string): Promise<void> {
  await db.bookAnnotations.delete(id);
}
