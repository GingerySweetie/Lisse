/**
 * Relative-time parsing anchored to the original message time, not "now".
 */

const DAY = 24 * 60 * 60 * 1000;

export function startOfLocalDay(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export interface ParsedTime {
  occurredAt?: number;
  label?: string;
  future?: boolean;
}

export function parseRelativeTime(
  text: string,
  anchorMs: number,
): ParsedTime {
  const t = text.trim();
  const day0 = startOfLocalDay(anchorMs);
  if (/昨天|昨日/.test(t)) return { occurredAt: day0 - DAY, label: '昨天' };
  if (/前天/.test(t)) return { occurredAt: day0 - 2 * DAY, label: '前天' };
  if (/今天|今日/.test(t)) return { occurredAt: day0, label: '今天' };
  if (/明天|明日/.test(t)) return { occurredAt: day0 + DAY, label: '明天', future: true };
  if (/后天/.test(t)) return { occurredAt: day0 + 2 * DAY, label: '后天', future: true };
  if (/上周/.test(t)) return { occurredAt: day0 - 7 * DAY, label: '上周' };
  if (/上个月|上月/.test(t)) return { occurredAt: day0 - 30 * DAY, label: '上个月' };
  if (/去年/.test(t)) return { occurredAt: day0 - 365 * DAY, label: '去年' };
  if (/下个月|下月/.test(t)) return { occurredAt: day0 + 30 * DAY, label: '下个月', future: true };
  const months = t.match(/(\d+)\s*个?月前/);
  if (months) {
    const n = Number(months[1]);
    return { occurredAt: day0 - n * 30 * DAY, label: `${n}个月前` };
  }
  if (/前几天|最近/.test(t)) return { occurredAt: day0 - 3 * DAY, label: '最近' };
  if (/以前|从前|曾经/.test(t)) return { label: '以前' };
  return {};
}

export function recencyWeight(
  layer: string | undefined,
  updatedAt: number,
  now: number,
): number {
  const ageDays = Math.max(0, (now - updatedAt) / DAY);
  if (layer === 'recent') return Math.exp(-ageDays / 5);
  if (layer === 'episodic') return Math.exp(-ageDays / 90);
  if (layer === 'archive') return 0.15;
  return Math.exp(-ageDays / 365);
}
