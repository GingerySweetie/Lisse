/**
 * Pure-logic tests for the weekly conversation backup slot.
 * Run: node --experimental-strip-types --test scripts/test-conversation-backup.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeConversationBackupCfg } from '../src/lib/conversation-backup/defaults.ts';
import {
  backupIsDue,
  clampFormat,
  dueBackupSlot,
  weeklyBackupFilename,
} from '../src/lib/conversation-backup/schedule.ts';

test('Sunday 9:00 slot on Friday is the previous Sunday', () => {
  // Fri Dec 11 2026 15:00, weekday Sunday, hour 9 → Dec 6
  const fri = new Date(2026, 11, 11, 15, 0, 0);
  assert.equal(dueBackupSlot(fri, 0, 9), '2026-12-06');
});

test('before writeHour on the weekday, the slot is still last week', () => {
  // Sun Dec 13 2026 08:00, hour 9 → previous Sunday Dec 6
  const early = new Date(2026, 11, 13, 8, 0, 0);
  assert.equal(dueBackupSlot(early, 0, 9), '2026-12-06');

  const onTime = new Date(2026, 11, 13, 9, 0, 0);
  assert.equal(dueBackupSlot(onTime, 0, 9), '2026-12-13');
});

test('Monday slot uses the latest Monday that has arrived', () => {
  const fri = new Date(2026, 11, 11, 15, 0, 0);
  assert.equal(dueBackupSlot(fri, 1, 9), '2026-12-07');

  const earlyMon = new Date(2026, 11, 7, 8, 0, 0);
  assert.equal(dueBackupSlot(earlyMon, 1, 9), '2026-11-30');
});

test('backupIsDue treats a missing or garbage key as never written', () => {
  assert.equal(backupIsDue(null, '2026-12-06'), true);
  assert.equal(backupIsDue('nope', '2026-12-06'), true);
  assert.equal(backupIsDue('2026-11-29', '2026-12-06'), true);
  assert.equal(backupIsDue('2026-12-06', '2026-12-06'), false);
  assert.equal(backupIsDue('2026-12-13', '2026-12-06'), false);
});

test('filename follows the slot date and format', () => {
  assert.equal(
    weeklyBackupFilename('2026-12-06', 'json'),
    'lisse-conversations-weekly-20261206.json',
  );
  assert.equal(
    weeklyBackupFilename('2026-12-06', 'markdown'),
    'lisse-conversations-weekly-20261206.zip',
  );
  assert.equal(
    weeklyBackupFilename('2026-12-06', 'text'),
    'lisse-conversations-weekly-20261206.zip',
  );
});

test('merge fills defaults and clamps a bad format', () => {
  const cfg = mergeConversationBackupCfg({
    enabled: true,
    weekday: 9,
    writeHour: -3,
    format: 'pdf',
    scope: 'nope',
  });
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.weekday, 6);
  assert.equal(cfg.writeHour, 0);
  assert.equal(cfg.format, 'json');
  assert.equal(cfg.scope, 'tree');
  assert.equal(mergeConversationBackupCfg(null).enabled, false);
  assert.equal(clampFormat('markdown'), 'markdown');
});
