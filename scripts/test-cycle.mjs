/**
 * Cycle records: period rows, derived ovulation rows, and which
 * phase is "today" for 理理酱 / Rhema酱.
 * Run: node --experimental-strip-types --test scripts/test-cycle.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addDays,
  buildOvulationRecords,
  buildPeriodRecords,
  formatCyclePrompt,
  formatQuietCycle,
  phaseVoiceLines,
  previewPeriodEntries,
  resolveActivePhase,
} from '../src/lib/cycle.ts';

function entry(id, startDate, endDate) {
  return { id, startDate, endDate, createdAt: 1 };
}

test('open period is one ongoing row, day 3', () => {
  const today = '2026-12-09';
  const entries = [entry('a', '2026-12-07')];
  const phase = resolveActivePhase(entries, today);
  assert.equal(phase.kind, 'period');
  assert.equal(phase.day, 3);
  const rows = buildPeriodRecords(entries, today, phase.summary.avgPeriod);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ongoing, true);
  assert.equal(rows[0].todayDay, 3);
  assert.equal(rows[0].end, '');
});

test('closed period uses the logged end, and a later cycle does not stay open', () => {
  const today = '2026-12-09';
  const entries = [
    entry('a', '2026-10-01', '2026-10-05'),
    entry('b', '2026-11-01', '2026-11-06'),
  ];
  const rows = buildPeriodRecords(entries, today, 5);
  assert.equal(rows[0].start, '2026-11-01');
  assert.equal(rows[0].ongoing, false);
  assert.equal(rows[0].dayCount, 6);
  assert.equal(rows[0].todayDay, 0);
  assert.equal(rows[1].dayCount, 5);
  const phase = resolveActivePhase(entries, today);
  assert.equal(phase.kind, 'none');
});

test('ovulation peak is 14 days before the next period', () => {
  const today = '2026-12-09';
  const entries = [
    entry('a', '2026-10-01', '2026-10-05'),
    entry('b', '2026-11-05', '2026-11-09'),
  ];
  const rows = buildOvulationRecords(entries, today);
  const past = rows.find((r) => r.cycleStart === '2026-10-01');
  assert.ok(past);
  assert.equal(past.predicted, false);
  assert.equal(past.peak, '2026-10-22');
  assert.equal(past.start, '2026-10-20');
  assert.equal(past.end, '2026-10-23');

  const open = rows.find((r) => r.cycleStart === '2026-11-05');
  assert.ok(open);
  assert.equal(open.predicted, true);
  assert.equal(open.peak, addDays('2026-11-05', 35 - 14));
});

test('today inside the fertile window is ovulation, not period', () => {
  const today = '2026-12-09';
  // One logged start. avg cycle 28 → next = 2026-12-23, peak = 2026-12-09.
  const entries = [entry('a', '2026-11-25', '2026-11-29')];
  const phase = resolveActivePhase(entries, today);
  assert.equal(phase.kind, 'ovulation');
  assert.equal(phase.record.peak, '2026-12-09');
  assert.equal(phase.day, 3);
  const prompt = formatCyclePrompt(phase);
  assert.match(prompt, /排卵期/);
  assert.match(prompt, /情欲/);
  const lines = phaseVoiceLines(phase, today);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].personaId, 'persona_ririchan');
  assert.equal(lines[1].personaId, 'persona_rhema');
  assert.equal(phaseVoiceLines(phase, today)[0].text, lines[0].text);
});

test('one 1-day end date does not shrink other unclosed periods', () => {
  const today = '2026-12-09';
  const entries = [
    entry('a', '2026-11-25'),
    entry('b', '2026-12-09', '2026-12-09'),
  ];
  const phase = resolveActivePhase(entries, today);
  assert.equal(phase.summary.avgPeriod, 5);
  const rows = buildPeriodRecords(entries, today, phase.summary.avgPeriod);
  const older = rows.find((r) => r.start === '2026-11-25');
  assert.ok(older);
  assert.equal(older.end, '2026-11-29');
  assert.equal(older.dayCount, 5);
  const todayRow = rows.find((r) => r.start === '2026-12-09');
  assert.equal(todayRow.end, '2026-12-09');
  assert.equal(todayRow.dayCount, 1);
  assert.equal(todayRow.ongoing, false);
});

test('a long bleed swallows an ovulation window that would land inside it', () => {
  const today = '2026-12-09';
  const entries = [entry('a', '2026-12-01', '2026-12-16')];
  const ovs = buildOvulationRecords(entries, today);
  assert.equal(ovs.length, 0);
  const phase = resolveActivePhase(entries, today);
  assert.equal(phase.kind, 'period');
  assert.match(formatCyclePrompt(phase), /经期第/);
});

test('quiet days stay quiet unless she asks', () => {
  const today = '2026-12-09';
  const entries = [
    entry('a', '2026-10-01', '2026-10-05'),
    entry('b', '2026-11-01', '2026-11-05'),
  ];
  const phase = resolveActivePhase(entries, today);
  assert.equal(phase.kind, 'none');
  assert.equal(formatCyclePrompt(phase), '');
  assert.equal(phaseVoiceLines(phase, today).length, 0);
  const quiet = formatQuietCycle(entries, today);
  assert.match(quiet, /不在经期/);
  assert.match(quiet, /排卵期/);
});

test('no log produces no phase', () => {
  const phase = resolveActivePhase([], '2026-12-09');
  assert.equal(phase.kind, 'none');
  assert.equal(formatQuietCycle([], '2026-12-09'), '');
});

test('preview fixture is day 3 of an open period with ovulation rows behind it', () => {
  const today = '2026-12-09';
  const entries = previewPeriodEntries(today);
  const phase = resolveActivePhase(entries, today);
  assert.equal(phase.kind, 'period');
  assert.equal(phase.day, 3);
  const ovs = buildOvulationRecords(entries, today, phase.summary);
  assert.ok(ovs.length >= 2);
  assert.equal(ovs.some((r) => r.todayDay > 0), false);
});
