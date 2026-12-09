import { db } from '../db';
import { newId } from './id';
import type { PeriodEntry } from '../types';
import {
  formatCyclePrompt,
  formatQuietCycle,
  isoDate,
  resolveActivePhase,
} from './cycle';

export {
  addDays,
  buildOvulationRecords,
  buildPeriodRecords,
  daysBetween,
  formatCyclePrompt,
  formatQuietCycle,
  formatSpan,
  isoDate,
  phaseRoastNote,
  phaseVoiceLines,
  previewPeriodEntries,
  resolveActivePhase,
  shortDate,
  sortByStart,
  summarizeCycle,
} from './cycle';
export type {
  ActivePhase,
  CycleSummary,
  OvulationRecord,
  PeriodRecord,
  PhaseVoiceLine,
} from './cycle';

export async function addPeriodStart(startDate: string): Promise<PeriodEntry> {
  const entry: PeriodEntry = {
    id: newId(),
    startDate,
    createdAt: Date.now(),
  };
  await db.periodEntries.add(entry);
  return entry;
}

export async function setPeriodEnd(
  id: string,
  endDate: string,
): Promise<void> {
  await db.periodEntries.update(id, { endDate });
}

export async function deletePeriodEntry(id: string): Promise<void> {
  await db.periodEntries.delete(id);
}

/**
 * Chat context. In 经期 / 排卵期 the block is always included so the
 * persona can sound like it. On other days it stays empty unless she
 * asked (`quiet`), so idle turns don't pay for it.
 */
export async function formatCycleContextBlock(opts?: {
  today?: string;
  quiet?: boolean;
}): Promise<string> {
  const today = opts?.today ?? isoDate(new Date());
  const entries = await db.periodEntries.toArray();
  const phase = resolveActivePhase(entries, today);
  if (phase.kind === 'period' || phase.kind === 'ovulation') {
    return formatCyclePrompt(phase);
  }
  if (opts?.quiet) return formatQuietCycle(entries, today);
  return '';
}
