/**
 * Pre-update backup must not refresh the page when the backup fails.
 * Run: node --experimental-strip-types scripts/test-update-apply.mjs
 */
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  beginChatStream,
  endChatStream,
  hasActiveWork,
} from '../src/lib/stream-activity.ts';
import {
  runBackupThenReload,
  waitUntilWritesIdle,
} from '../src/lib/update-apply.ts';

const bannerSrc = readFileSync(
  new URL('../src/components/UpdateBanner.tsx', import.meta.url),
  'utf8',
);

function io(overrides = {}) {
  return {
    waitUntilIdle: async () => true,
    touchSentinel: async () => {},
    downloadBackup: async () => ({ filename: 'lisse-backup.json' }),
    noteBackup: () => {},
    updateServiceWorker: async () => {},
    sleep: async () => {},
    onPhase: () => {},
    onBackupNote: () => {},
    onBackupError: () => {},
    ...overrides,
  };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('backupThenReload', () => {
  it('keeps the failure on screen and does not offer an automatic refresh', () => {
    assert.match(bannerSrc, /备份失败，已暂停自动更新/);
    assert.match(bannerSrc, /\{backupError\}/);
    assert.match(bannerSrc, /重试备份/);
    assert.match(bannerSrc, /仍然更新/);
    assert.match(bannerSrc, /continueWithoutBackup:\s*true/);
    assert.match(bannerSrc, /waitUntilWritesIdle\(hasActiveWork\)/);
    assert.match(bannerSrc, /if \(result === 'postponed'\) postponeUpdate\(\)/);
    assert.equal(bannerSrc.includes('仍将刷新'), false);
    const withoutDef = bannerSrc.replace('function postponeUpdate()', '');
    assert.deepEqual(withoutDef.match(/postponeUpdate\(\)/g), ['postponeUpdate()']);
  });

  it('stays put when the backup throws, and remembers the error', async () => {
    const trace = [];
    let error = '';
    let phase = '';
    const warn = console.warn;
    console.warn = () => {};
    try {
      const result = await runBackupThenReload(
        io({
          waitUntilIdle: async () => {
            trace.push('idle');
            return true;
          },
          downloadBackup: async () => {
            trace.push('backup');
            throw new Error('磁盘写入失败');
          },
          updateServiceWorker: async () => {
            trace.push('update');
          },
          sleep: async () => {
            trace.push('sleep');
          },
          onPhase: (next) => {
            phase = next;
          },
          onBackupError: (message) => {
            error = message;
          },
        }),
      );
      assert.equal(result, 'backup-failed');
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(trace, ['idle', 'backup']);
    assert.equal(phase, 'backup-failed');
    assert.equal(error, '磁盘写入失败');
  });

  it('applies the update on a successful retry, after another idle check', async () => {
    let attempts = 0;
    const trace = [];
    const warn = console.warn;
    console.warn = () => {};
    try {
      const shared = io({
        waitUntilIdle: async () => {
          trace.push('idle');
          return true;
        },
        downloadBackup: async () => {
          attempts += 1;
          trace.push('backup');
          if (attempts === 1) throw new Error('磁盘写入失败');
          return { filename: 'lisse-backup-retry.json' };
        },
        updateServiceWorker: async () => {
          trace.push('update');
        },
        sleep: async () => {
          trace.push('sleep');
        },
      });
      assert.equal(await runBackupThenReload(shared), 'backup-failed');
      assert.equal(await runBackupThenReload(shared), 'applied');
    } finally {
      console.warn = warn;
    }
    assert.equal(attempts, 2);
    assert.deepEqual(trace, [
      'idle',
      'backup',
      'idle',
      'backup',
      'sleep',
      'sleep',
      'idle',
      'update',
    ]);
  });

  it('waits out chat and consult writes on an explicit continue', async () => {
    let updated = false;
    let backups = 0;
    let idleChecks = 0;
    beginChatStream();
    beginChatStream();
    try {
      const pending = runBackupThenReload(
        io({
          waitUntilIdle: async () => {
            idleChecks += 1;
            return waitUntilWritesIdle(hasActiveWork, {
              timeoutMs: 2000,
              intervalMs: 15,
            });
          },
          downloadBackup: async () => {
            backups += 1;
            return { filename: 'should-not-run.json' };
          },
          updateServiceWorker: async () => {
            updated = true;
          },
        }),
        { continueWithoutBackup: true },
      );
      await delay(70);
      assert.equal(updated, false);
      assert.equal(backups, 0);
      assert.equal(hasActiveWork(), true);
      endChatStream();
      await delay(40);
      assert.equal(updated, false);
      endChatStream();
      assert.equal(await pending, 'applied');
      assert.equal(updated, true);
      assert.equal(backups, 0);
      assert.ok(idleChecks >= 2);
    } finally {
      while (hasActiveWork()) endChatStream();
    }
  });

  it('waits for a reply that starts during a successful backup', async () => {
    let updated = false;
    beginChatStream();
    try {
      const pending = runBackupThenReload(
        io({
          waitUntilIdle: () =>
            waitUntilWritesIdle(hasActiveWork, {
              timeoutMs: 2000,
              intervalMs: 15,
            }),
          downloadBackup: async () => {
            // First idle check has passed. A chat or consult reply starts
            // before reload, and the second check has to see it.
            beginChatStream();
            return { filename: 'lisse-backup.json' };
          },
          updateServiceWorker: async () => {
            updated = true;
          },
        }),
      );
      await delay(70);
      assert.equal(updated, false);
      endChatStream();
      await delay(40);
      assert.equal(updated, false);
      endChatStream();
      assert.equal(await pending, 'applied');
      assert.equal(updated, true);
    } finally {
      while (hasActiveWork()) endChatStream();
    }
  });
});
