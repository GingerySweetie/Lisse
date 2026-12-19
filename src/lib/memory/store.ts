import { db } from '../../db';
import type { MemoryFact } from '../../types';

function normalize(text: string): string {
  return text.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ').replace(/[。.!！]+$/, '');
}

export async function insertNovelFacts(rows: MemoryFact[]) {
  return db.transaction('rw', db.memoryFacts, async () => {
    const results: { added: boolean; id: string }[] = [];
    for (const row of rows) {
      const key = normalize(row.text);
      const existing = await db.memoryFacts.where({ personaId: row.personaId })
        .filter(f => !f.archived && (normalize(f.text) === key ||
          (f.embeddingModel === row.embeddingModel && cosine(row.embedding, f.embedding) >= 0.92)))
        .first();
      if (existing) {
        results.push({ added: false, id: existing.id });
      } else {
        await db.memoryFacts.add(row);
        results.push({ added: true, id: row.id });
      }
    }
    return results;
  });
}

function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return -1;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}
