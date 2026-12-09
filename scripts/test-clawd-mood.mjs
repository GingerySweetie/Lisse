/**
 * Reply text → Clawd emote. Dev Life stickers should win their situations;
 * the older daily poses stay for everything else.
 * Run: node --experimental-strip-types --test scripts/test-clawd-mood.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  moodFromCalendar,
  moodFromMessage,
  moodFromRoute,
  moodOnAbort,
  moodOnError,
  moodWhileWaiting,
} from '../src/lib/clawd/mood.ts';

const RIRI = 'persona_ririchan';

test('route moods keep the daily crab, clawd page says hello', () => {
  assert.equal(moodFromRoute('/music'), 'listening');
  assert.equal(moodFromRoute('/workshop'), 'coding');
  assert.equal(moodFromRoute('/clawd'), 'dl-hello');
  assert.equal(moodFromRoute('/home'), 'coffee');
});

test('plain affection does not invent a dev sticker', () => {
  assert.equal(moodFromMessage('今天风好软'), null);
  assert.equal(moodFromMessage('想你，贴贴'), 'valentine');
});

test('dev-life lines pick the matching sticker', () => {
  assert.equal(moodFromMessage('我先把上下文压缩一下'), 'dl-compact');
  assert.equal(moodFromMessage('清空上下文再继续'), 'dl-clear');
  assert.equal(moodFromMessage('额度用完了，明天再说'), 'dl-limit');
  assert.equal(moodFromMessage('别把库删了，rm -rf 太吓人'), 'dl-rmrf');
  assert.equal(moodFromMessage('这里有个 bug，我去抓虫'), 'dl-bug');
  assert.equal(moodFromMessage('你说得对，就这么办'), 'dl-right');
  assert.equal(moodFromMessage('测试通过，全绿了'), 'dl-passed');
  assert.equal(moodFromMessage('在我电脑上能跑啊'), 'dl-works');
  assert.equal(moodFromMessage('晚安，去睡吧'), 'dl-sleep');
  assert.equal(moodFromMessage('先去泡杯咖啡续命'), 'dl-coffee');
  assert.equal(moodFromMessage('找不到这个页面，404'), 'dl-notfound');
});

test('a specific sticker beats a generic coding pose', () => {
  assert.equal(
    moodFromMessage('这段代码有 bug，编译也过不了'),
    'dl-bug',
  );
});

test('festivals and daily life still use the svg crab', () => {
  assert.equal(moodFromMessage('生日快乐呀'), 'birthday');
  assert.equal(moodFromMessage('我去洗澡'), 'shower');
  assert.equal(moodFromMessage('今晚想弹吉他'), 'guitar');
});

test('waiting, stop, and failure have their own poses', () => {
  assert.equal(
    moodWhileWaiting({ personaId: RIRI, phase: 'send' }),
    'dl-thinking',
  );
  assert.equal(
    moodWhileWaiting({ personaId: RIRI, phase: 'send', deepThink: true }),
    'dl-ultrathink',
  );
  assert.equal(
    moodWhileWaiting({ personaId: RIRI, phase: 'thinking' }),
    'dl-ultrathink',
  );
  assert.equal(
    moodWhileWaiting({ personaId: 'persona_rhema', phase: 'stream' }),
    'coding',
  );
  assert.equal(
    moodWhileWaiting({ personaId: 'persona_rhema', phase: 'send' }),
    'listening',
  );
  assert.equal(moodOnAbort(), 'dl-esc');
  assert.equal(moodOnError(), 'dl-error');
});

test('calendar festivals are unchanged', () => {
  assert.equal(moodFromCalendar(new Date(2026, 1, 14)), 'valentine');
  assert.equal(moodFromCalendar(new Date(2026, 5, 15)), null);
});
