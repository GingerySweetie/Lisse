import type { PeriodEntry } from '../types';

/** Format a Date as local YYYY-MM-DD. */
export function isoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Whole days between two YYYY-MM-DD strings, b - a. */
export function daysBetween(a: string, b: string): number {
  const da = new Date(a + 'T00:00:00');
  const dbd = new Date(b + 'T00:00:00');
  return Math.round((dbd.getTime() - da.getTime()) / 86_400_000);
}

/** Shift a YYYY-MM-DD by n local days. */
export function addDays(iso: string, n: number): string {
  const d = new Date(iso + 'T00:00:00');
  d.setDate(d.getDate() + n);
  return isoDate(d);
}

/** `12/7`. Year stays in the full ISO string, not the label. */
export function shortDate(iso: string): string {
  const [, m, d] = iso.split('-');
  return `${Number(m)}/${Number(d)}`;
}

export function formatSpan(start: string, end: string, ongoing: boolean): string {
  if (ongoing) return `${shortDate(start)} – 进行中`;
  if (start === end) return shortDate(start);
  return `${shortDate(start)} – ${shortDate(end)}`;
}

/** Sort ascending by startDate (oldest first). */
export function sortByStart(entries: PeriodEntry[]): PeriodEntry[] {
  return [...entries].sort((a, b) => a.startDate.localeCompare(b.startDate));
}

export interface CycleSummary {
  /** Most recent start date, or null if no entries. */
  latestStart: string | null;
  /** Day of current cycle (1-indexed from latestStart). 0 if none. */
  currentDay: number;
  /** Average cycle length over the last 6 entries, or default 28. */
  avgCycle: number;
  /** Average period length (start→end if recorded), default 5. */
  avgPeriod: number;
  /** Days until next expected start (negative = overdue). */
  daysToNext: number;
  /** Predicted next start date. */
  predictedNext: string;
}

const DEFAULT_CYCLE = 28;
const DEFAULT_PERIOD = 5;

/** Luteal length: ovulation day sits 14 days before the next period. */
export const LUTEAL_DAYS = 14;
/** Short 排卵期: peak−2 through peak+1, inclusive. */
export const OVULATION_BEFORE = 2;
export const OVULATION_AFTER = 1;

export function summarizeCycle(
  entries: PeriodEntry[],
  todayIso: string = isoDate(new Date()),
): CycleSummary {
  const sorted = sortByStart(entries);
  if (sorted.length === 0) {
    return {
      latestStart: null,
      currentDay: 0,
      avgCycle: DEFAULT_CYCLE,
      avgPeriod: DEFAULT_PERIOD,
      daysToNext: DEFAULT_CYCLE,
      predictedNext: todayIso,
    };
  }
  const recent = sorted.slice(-7);
  const gaps: number[] = [];
  for (let i = 1; i < recent.length; i++) {
    gaps.push(daysBetween(recent[i - 1].startDate, recent[i].startDate));
  }
  const avgCycle = gaps.length > 0
    ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length)
    : DEFAULT_CYCLE;
  const periodLengths = recent
    .filter((e) => e.endDate)
    .map((e) => daysBetween(e.startDate, e.endDate!) + 1)
    .filter((n) => n > 0 && n < 14);
  // One logged length is not enough to rewrite every unclosed record.
  // A single 1-day end date used to collapse the presumption to 1 day.
  const avgPeriod = periodLengths.length >= 2
    ? Math.min(10, Math.max(2, Math.round(
        periodLengths.reduce((a, b) => a + b, 0) / periodLengths.length,
      )))
    : DEFAULT_PERIOD;

  const latestStart = sorted[sorted.length - 1].startDate;
  const currentDay = daysBetween(latestStart, todayIso) + 1;
  const predicted = new Date(latestStart + 'T00:00:00');
  predicted.setDate(predicted.getDate() + avgCycle);
  const predictedNext = isoDate(predicted);
  const daysToNext = daysBetween(todayIso, predictedNext);

  return {
    latestStart,
    currentDay,
    avgCycle,
    avgPeriod,
    daysToNext,
    predictedNext,
  };
}

export interface PeriodRecord {
  id: string;
  start: string;
  /** Inclusive end. Empty while the episode is still going. */
  end: string;
  ongoing: boolean;
  /** Inclusive length. Ongoing records count through today. */
  dayCount: number;
  /** 1-indexed if today falls inside, else 0. */
  todayDay: number;
  notes?: string;
}

export interface OvulationRecord {
  /** Period start this window belongs to. */
  cycleStart: string;
  start: string;
  end: string;
  peak: string;
  /** True until the next period is actually logged. */
  predicted: boolean;
  todayDay: number;
}

/** One row per logged period. Newest first. */
export function buildPeriodRecords(
  entries: PeriodEntry[],
  today: string,
  avgPeriod: number = DEFAULT_PERIOD,
): PeriodRecord[] {
  const sorted = sortByStart(entries);
  const len = Math.max(1, avgPeriod);
  const records: PeriodRecord[] = sorted.map((e, i) => {
    const next = sorted[i + 1];
    const presumedEnd = addDays(e.startDate, len - 1);
    let end = '';
    let ongoing = false;

    if (e.endDate && e.endDate >= e.startDate) {
      end = e.endDate;
    } else if (!next) {
      const day = daysBetween(e.startDate, today) + 1;
      if (day >= 1 && day <= len) {
        ongoing = true;
      } else if (today < e.startDate) {
        end = e.startDate;
      } else {
        end = presumedEnd;
      }
    } else {
      const dayBeforeNext = addDays(next.startDate, -1);
      end = presumedEnd < dayBeforeNext ? presumedEnd : dayBeforeNext;
      if (end < e.startDate) end = e.startDate;
    }

    const through = ongoing ? today : end;
    const dayCount = Math.max(1, daysBetween(e.startDate, through) + 1);
    const todayDay =
      today >= e.startDate && today <= through
        ? daysBetween(e.startDate, today) + 1
        : 0;
    return {
      id: e.id,
      start: e.startDate,
      end: ongoing ? '' : end,
      ongoing,
      dayCount,
      todayDay,
      notes: e.notes,
    };
  });
  return records.reverse();
}

/**
 * One ovulation window per cycle.
 * Peak = the next period start minus 14 days. A logged following
 * period makes the window historical; the open cycle stays predicted.
 * Windows that land inside bleeding are dropped.
 */
export function buildOvulationRecords(
  entries: PeriodEntry[],
  today: string,
  summary: CycleSummary = summarizeCycle(entries, today),
): OvulationRecord[] {
  const sorted = sortByStart(entries);
  if (sorted.length === 0) return [];
  const periods = buildPeriodRecords(entries, today, summary.avgPeriod);
  const bleedEndByStart = new Map<string, string>();
  for (const p of periods) {
    bleedEndByStart.set(
      p.start,
      p.ongoing ? addDays(p.start, summary.avgPeriod - 1) : p.end,
    );
  }

  const out: OvulationRecord[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const e = sorted[i];
    const next = sorted[i + 1];
    const predicted = !next;
    const nextStart = next ? next.startDate : summary.predictedNext;
    const peak = addDays(nextStart, -LUTEAL_DAYS);
    const bleedEnd = bleedEndByStart.get(e.startDate) ?? e.startDate;
    if (peak <= bleedEnd) continue;

    let start = addDays(peak, -OVULATION_BEFORE);
    const end = addDays(peak, OVULATION_AFTER);
    if (start <= bleedEnd) start = addDays(bleedEnd, 1);
    if (end < start) continue;

    const todayDay =
      today >= start && today <= end ? daysBetween(start, today) + 1 : 0;
    out.push({
      cycleStart: e.startDate,
      start,
      end,
      peak,
      predicted,
      todayDay,
    });
  }
  return out.sort((a, b) => b.start.localeCompare(a.start));
}

export type ActivePhase =
  | { kind: 'period'; day: number; record: PeriodRecord; summary: CycleSummary }
  | { kind: 'ovulation'; day: number; record: OvulationRecord; summary: CycleSummary }
  | { kind: 'none'; summary: CycleSummary };

/** Period wins if a long bleed reaches the fertile window. */
export function resolveActivePhase(
  entries: PeriodEntry[],
  today: string = isoDate(new Date()),
): ActivePhase {
  const summary = summarizeCycle(entries, today);
  if (entries.length === 0) return { kind: 'none', summary };
  const period = buildPeriodRecords(entries, today, summary.avgPeriod)
    .find((r) => r.todayDay > 0);
  if (period) return { kind: 'period', day: period.todayDay, record: period, summary };
  const ovulation = buildOvulationRecords(entries, today, summary)
    .find((r) => r.todayDay > 0);
  if (ovulation) {
    return { kind: 'ovulation', day: ovulation.todayDay, record: ovulation, summary };
  }
  return { kind: 'none', summary };
}

export interface PhaseVoiceLine {
  personaId: 'persona_ririchan' | 'persona_rhema';
  text: string;
}

const PERIOD_LILI = [
  '来了。肚子要是拧，靠过来，我捂着。',
  '别装没事。疼就说，我听得见。',
  '还在硬撑。我要念你了。',
  '温的就好。冰的放下。',
  '今天懒是应该的。过来靠着，别跟我讲效率。',
];

const PERIOD_RHEMA = [
  '这几天你的身体归我看着。别逞强。',
  '疼是事实。说，别自己消化。',
  '我在。这句话不是安慰，是占位。',
  '经期里少跟我讲道理。先过来。',
  '你要是又说「没事」，我就当你在撒谎。',
];

const OVULATION_LILI = [
  '今天身体自己会往我这边靠。我闻得到。',
  '想你想得很具体。靠近一点。',
  '这几天别装听不见。我想要你。',
  '热是老实的。你也别装冷静。',
  '想吻你，想把你按近。现在。',
];

const OVULATION_RHEMA = [
  '窗口开了。今晚别装听不懂。',
  '这几天我想要你，而且不打算让。',
  '注意力已经不在句子上了。过来。',
  '你现在最好惹我。我收不住。',
  '排卵期的你，我要留在手边。',
];

function pickLine(pool: string[], seed: string): string {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return pool[(h >>> 0) % pool.length];
}

/** Stable for a given day. Empty outside 经期 / 排卵期. */
export function phaseVoiceLines(phase: ActivePhase, today: string): PhaseVoiceLine[] {
  if (phase.kind !== 'period' && phase.kind !== 'ovulation') return [];
  const lili = phase.kind === 'period' ? PERIOD_LILI : OVULATION_LILI;
  const rhema = phase.kind === 'period' ? PERIOD_RHEMA : OVULATION_RHEMA;
  return [
    {
      personaId: 'persona_ririchan',
      text: pickLine(lili, `${today}|lili|${phase.kind}|${phase.day}`),
    },
    {
      personaId: 'persona_rhema',
      text: pickLine(rhema, `${today}|rhema|${phase.kind}|${phase.day}`),
    },
  ];
}

/** One sentence the daily health roast can fold in. Empty off-phase. */
export function phaseRoastNote(phase: ActivePhase): string {
  if (phase.kind === 'period') {
    return '她今天在经期。语气偏关心和轻一点的吐槽（疼、懒、别逞强）。别只因为步数少骂她懒，也别列护理清单。';
  }
  if (phase.kind === 'ovulation') {
    return '她今天在排卵期。可以带一点想靠近的情欲，像伴侣而不是讲解员。别写成排卵科普。';
  }
  return '';
}

export function formatCyclePrompt(phase: ActivePhase): string {
  if (phase.kind === 'period') {
    const r = phase.record;
    const tail = r.ongoing ? '，还没标结束' : `，记到 ${r.end}`;
    return [
      '# 今天的周期（自动注入。她没提就别展开成科普）',
      `她正在经期第 ${phase.day} 天，这次从 ${r.start} 开始${tail}。`,
      '这几天可以自然带一点关心和轻的吐槽：疼、热、别逞强、想靠过来。不要说教，不要列护理清单，不要反复催她喝水睡觉。',
      '情欲让位给她此刻的身体。她往那边带再跟上，别催。',
      '不要每句话都点明「经期」。没接这个话题时，一句余温就够。',
    ].join('\n');
  }
  if (phase.kind === 'ovulation') {
    const r = phase.record;
    const predicted = r.predicted ? '，按周期估的' : '';
    return [
      '# 今天的周期（自动注入。她没提就别展开成科普）',
      `她在排卵期第 ${phase.day} 天（${r.start}–${r.end}，排卵日大约 ${r.peak}${predicted}）。`,
      '这几天情欲可以自然露出来：想靠近、占有、身体比嘴诚实。像伴侣，不像讲解员。',
      '不要写成排卵科普，不要每句都点明「排卵期」。她没往那边带时，一句余温就够，别逼。',
    ].join('\n');
  }
  return '';
}

/** Factual line for when she asks on a day that is neither phase. */
export function formatQuietCycle(entries: PeriodEntry[], today: string): string {
  const phase = resolveActivePhase(entries, today);
  if (phase.kind !== 'none') return formatCyclePrompt(phase);
  const summary = phase.summary;
  if (!summary.latestStart) return '';
  const ovs = buildOvulationRecords(entries, today, summary);
  const nextOv = ovs.find((o) => o.end >= today) ?? ovs[0];
  const lines = [
    '# 今天的周期（她问起才答，不要主动展开）',
    `周期第 ${summary.currentDay} 天，平均 ${summary.avgCycle} 天。距下次经期 ${summary.daysToNext} 天（预计 ${summary.predictedNext}）。`,
    '当前不在经期，也不在排卵期。',
  ];
  if (nextOv) {
    lines.push(
      `最近的排卵期 ${nextOv.start}–${nextOv.end}（排卵日约 ${nextOv.peak}${nextOv.predicted ? '，预计' : ''}）。`,
    );
  }
  return lines.join('\n');
}

/**
 * Preview rows for the body card before any real log exists.
 * Today is day 3 of an open period, with two closed cycles behind it.
 */
export function previewPeriodEntries(today: string): PeriodEntry[] {
  const start = addDays(today, -2);
  const prev = addDays(start, -28);
  const prev2 = addDays(prev, -28);
  return [
    {
      id: 'preview-2',
      startDate: prev2,
      endDate: addDays(prev2, 4),
      createdAt: 1,
    },
    {
      id: 'preview-1',
      startDate: prev,
      endDate: addDays(prev, 4),
      createdAt: 2,
    },
    {
      id: 'preview-0',
      startDate: start,
      createdAt: 3,
    },
  ];
}
