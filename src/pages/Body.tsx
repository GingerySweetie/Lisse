import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { Capacitor } from '@capacitor/core';
import {
  Activity,
  Bed,
  Droplet,
  Footprints,
  Plus,
  Scale,
  Trash2,
  X,
} from 'lucide-react';
import { db } from '../db';
import StepCounter from '../lib/native/step-counter';
import Sleep, { type SleepSession } from '../lib/native/sleep';
import {
  checkHealthAuth,
  inspectHealthConnect,
  isHealthAvailable,
  requestHealthPermissions,
  type HcDiagReport,
  type SleepSummary,
} from '../services/health-connect';
import {
  cachedHeartRate,
  cachedHeartRateSeries,
  cachedLastNightSleep,
  cachedTodaySteps,
  cachedWeeklySteps,
} from '../services/health-cache';
import {
  ensureTodayRoast,
  putDailySnapshot,
  type DailyHealthSummary,
} from '../services/health-roast';
import { schedulePeriodReminders } from '../lib/native/notifications';
import {
  buildOvulationRecords,
  buildPeriodRecords,
  formatSpan,
  isoDate,
  phaseVoiceLines,
  previewPeriodEntries,
  resolveActivePhase,
  shortDate,
  addPeriodStart,
  deletePeriodEntry,
  setPeriodEnd,
  summarizeCycle,
  type OvulationRecord,
  type PeriodRecord,
  type PhaseVoiceLine,
} from '../lib/period';
import { addWeight } from '../lib/weight';
import type { HealthComment, PeriodEntry, Persona, WeightEntry } from '../types';

/**
 * Body / 健康 — preview implementation following the Lavender DS health
 * mockup. Four cards: 步数 / 睡眠 / 经期 / 体重.
 *
 * No real data source yet. Top toggle flips between "示例" (hardcoded
 * demo numbers so you can preview the layout) and "空" (empty state —
 * what the page will look like before any data sync is wired up).
 *
 * Real persistence + Google Fit / 手环 / 手动日志 inputs land later
 * when there's an actual source feeding numbers in.
 */

/** Build a weight.* shape from persisted entries. Latest entry is the
 *  current; the last 7 (oldest→newest) become the sparkline. Delta vs
 *  last week = current - the reading from ~7 days ago, or first reading
 *  if there aren't 7 days of history yet. */
function mergeWeight(entries: WeightEntry[]): typeof DEMO.weight {
  const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date));
  const recent = sorted.slice(-7);
  const current = recent[recent.length - 1].kg;
  const baseline =
    sorted.length >= 8
      ? sorted[sorted.length - 8].kg
      : sorted[0].kg;
  return {
    current,
    history: recent.map((e) => e.kg),
    deltaKgVsLastWeek: +(current - baseline).toFixed(1),
  };
}

/** One segment in the sleep bar. `stage` is HC sleep-stage data when the
 *  band provided it; otherwise undefined. `deep` is kept for backward
 *  compat — true ↔ stage === 'deep' so renderers that ignore stage still
 *  pick the right color. */
interface SleepSeg {
  o: number;
  d: number;
  deep: boolean;
  stage?: string;
}
interface SleepData {
  startHHMM: string;
  endHHMM: string;
  totalH: number;
  totalM: number;
  /** -1 sentinel: no stage data available → renderer hides "深睡" line. */
  deepH: number;
  deepM: number;
  deltaMinVsYesterday: number;
  segs: SleepSeg[];
  windowH: number;
}

/** Build a sleep.* shape from the native sleep estimate. The native
 *  source is just "longest screen-off span overnight" — no sleep-stage
 *  data is available at all. We deliberately set deepH/deepM to -1 so
 *  the renderer can hide the 深睡 line instead of showing a fabricated
 *  number (the previous impl wrote `totalMin * 0.45`, which always
 *  disagreed with any wearable / Health Connect source — confusing,
 *  not informative). Segments are a single non-deep block. */
function mergeSleep(s: SleepSession): SleepData {
  const start = new Date(s.startTime);
  const end = new Date(s.endTime);
  const fmt = (d: Date) =>
    `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const totalMin = Math.max(0, s.durationMinutes);
  const totalH = Math.floor(totalMin / 60);
  const totalM = totalMin % 60;
  const windowH = Math.max(8.5, totalMin / 60 + 0.5);
  return {
    startHHMM: fmt(start),
    endHHMM: fmt(end),
    totalH,
    totalM,
    deepH: -1,
    deepM: -1,
    deltaMinVsYesterday: 0,
    segs: [{ o: 0, d: totalMin / 60, deep: false }],
    windowH,
  };
}

/** Sleep summary from Health Connect (band-recorded). If the band emits
 *  per-stage data, we surface deep-sleep minutes and split the segments
 *  bar into deep / non-deep blocks. If no stages, falls back to one
 *  block + -1 sentinel (renderer hides "深睡" line, same as estimate). */
function mergeHcSleep(s: SleepSummary): SleepData {
  const start = new Date(s.startDate);
  const end = new Date(s.endDate);
  const fmt = (d: Date) =>
    `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const totalMin = Math.max(0, s.durationMinutes);
  const totalH = Math.floor(totalMin / 60);
  const totalM = totalMin % 60;
  const windowH = Math.max(8.5, totalMin / 60 + 0.5);

  const hasStages = s.stages.length > 0;
  let deepH = -1;
  let deepM = -1;
  let segs: { o: number; d: number; deep: boolean; stage?: string }[] = [
    { o: 0, d: totalMin / 60, deep: false },
  ];
  if (hasStages) {
    const deepMin = s.totalsByStage.deep;
    deepH = Math.floor(deepMin / 60);
    deepM = deepMin % 60;
    // Build segments relative to the session start, in hours.
    const sessionStartMs = start.getTime();
    segs = s.stages.map((st) => {
      const o = (new Date(st.startDate).getTime() - sessionStartMs) / 3_600_000;
      const d = st.durationMinutes / 60;
      return {
        o: Math.max(0, o),
        d,
        deep: st.stage === 'deep',
        stage: st.stage,
      };
    });
  }

  return {
    startHHMM: fmt(start),
    endHHMM: fmt(end),
    totalH,
    totalM,
    deepH,
    deepM,
    deltaMinVsYesterday: 0,
    segs,
    windowH,
  };
}

const DEMO = {
  steps: { today: 6420, goal: 8000, week: [5200, 7100, 6800, 9200, 4300, 8800, 6420] },
  sleep: {
    startHHMM: '23:00',
    endHHMM: '06:48',
    totalH: 7,
    totalM: 48,
    deepH: 3,
    deepM: 30,
    deltaMinVsYesterday: 12,
    segs: [
      { o: 0.2, d: 0.6, deep: false },
      { o: 0.8, d: 1.9, deep: true },
      { o: 2.7, d: 1.2, deep: false },
      { o: 3.9, d: 1.6, deep: true },
      { o: 5.5, d: 2.1, deep: false },
    ],
    windowH: 8.5,
  },
  weight: {
    current: 61.5,
    history: [62.4, 62.1, 62.3, 61.8, 61.9, 61.6, 61.5],
    deltaKgVsLastWeek: -0.9,
  },
};

export default function BodyPage() {
  const navigate = useNavigate();
  const [filled, setFilled] = useState(true);
  const [weightDraft, setWeightDraft] = useState('');
  const [liveSteps, setLiveSteps] = useState<number | null>(null);
  /** HC 给的过去 7 天每天步数 (升序, 今天在末). 没接通 HC 则保持 null. */
  const [weeklySteps, setWeeklySteps] = useState<number[] | null>(null);
  const [liveSleep, setLiveSleep] = useState<SleepSession | null>(null);
  const [hcSleep, setHcSleep] = useState<SleepSummary | null>(null);
  const [sleepNeedsAuth, setSleepNeedsAuth] = useState(false);
  /** Health Connect 授权态. null = 还没问, true = 拿了 HC 读权限, false = 没拿
   *  (或者系统根本没装 HC). HC ready 时步数 / 睡眠都走 HC, 不再启动原生
   *  TYPE_STEP_COUNTER + SleepEstimate. */
  const [hcReady, setHcReady] = useState<boolean | null>(null);
  /** 今日心率: HC 直接读。null = 还没接通 / 没数据。 */
  const [hr, setHr] = useState<{
    latest: number | null;
    min: number | null;
    max: number | null;
    series: number[];
  }>({ latest: null, min: null, max: null, series: [] });
  const [periodSheet, setPeriodSheet] = useState(false);

  // Real period entries — when the user has logged at least one cycle,
  // we render that instead of the demo period card.
  const periodEntries = useLiveQuery(
    () => db.periodEntries.orderBy('startDate').toArray(),
    [],
    [],
  );
  const hasRealPeriod = (periodEntries ?? []).length > 0;

  const weightEntries = useLiveQuery(
    () => db.weightEntries.orderBy('date').toArray(),
    [],
    [],
  );

  // 今日 AI 健康吐槽 — 两个 persona 一人一条. ensureTodayRoast 把
  // pending row 写进去后这里 live-query 自动 re-render.
  const todayRoast = useLiveQuery(
    async () => {
      const today = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')}`;
      return db.healthComments.where('date').equals(today).toArray();
    },
    [],
    [],
  );
  const personas = useLiveQuery(() => db.personas.toArray(), [], []);

  // Probe Health Connect authorization on first mount. HC ready (read
  // grant for steps/sleep) → it's the data source. Otherwise we fall
  // through to the native plugins (TYPE_STEP_COUNTER + UsageEvents
  // sleep estimate) so we still have *something* on a fresh install
  // where the user hasn't connected HC yet.
  useEffect(() => {
    if (Capacitor.getPlatform() !== 'android') {
      setHcReady(false);
      return;
    }
    let cancelled = false;
    (async () => {
      const avail = await isHealthAvailable();
      if (!avail) {
        if (!cancelled) setHcReady(false);
        return;
      }
      const ok = await checkHealthAuth();
      if (!cancelled) setHcReady(ok);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // ─── HC data pull ──────────────────────────────────────────────────
  // Pulled out as a callback so it can fire from visibilitychange / focus
  // listeners AND from the manual pull-to-refresh gesture below. Each
  // sub-call goes through health-cache.ts: HC 给数据就刷缓存写盘,
  // HC 空就回退到上次盘上的值, 让 MIUI 杀后台导致 HC 蒸发那段时间
  // UI 不会突然出 0。
  const [cacheUpdatedAt, setCacheUpdatedAt] = useState<number | null>(null);
  const [anyFromCache, setAnyFromCache] = useState(false);
  const pullHc = useCallback(async () => {
    if (Capacitor.getPlatform() !== 'android') return;
    const [today, week, sleep, hrSummary, hrSeries] = await Promise.all([
      cachedTodaySteps(),
      cachedWeeklySteps(),
      cachedLastNightSleep(),
      cachedHeartRate(),
      cachedHeartRateSeries(),
    ]);
    setLiveSteps(Math.round(today.data));
    if (week.data.length === 7) setWeeklySteps(week.data.map((d) => d.steps));
    if (sleep.data) setHcSleep(sleep.data);
    setHr({
      latest: hrSummary.data.latest,
      min: hrSummary.data.min,
      max: hrSummary.data.max,
      series: hrSeries.data,
    });
    // 任意一项走缓存就标, banner 给 "缓存 · N 分钟前" 提示
    const fromCacheFlags = [today, week, sleep, hrSummary, hrSeries].map(
      (r) => r.fromCache,
    );
    setAnyFromCache(fromCacheFlags.some(Boolean));
    // updatedAt 取所有命中项里"最新"的一个 (最少陈旧的缓存)
    const cacheTimes = [today, week, sleep, hrSummary, hrSeries]
      .filter((r) => r.fromCache)
      .map((r) => r.updatedAt);
    setCacheUpdatedAt(cacheTimes.length > 0 ? Math.max(...cacheTimes) : null);

    // 每次 HC pull 后把今日快照落盘 (周/月/年报告 + 聊天 system
    // prompt 注入都从这张表读) + 触发 AI 吐槽 (同一天去重).
    const summary: DailyHealthSummary = {
      steps: Math.round(today.data),
      heartRate: {
        latest: hrSummary.data.latest,
        min: hrSummary.data.min,
        max: hrSummary.data.max,
      },
      sleep: sleep.data
        ? {
            totalMin: sleep.data.durationMinutes,
            deepMin: sleep.data.totalsByStage.deep,
            lightMin: sleep.data.totalsByStage.light,
            remMin: sleep.data.totalsByStage.rem,
            awakeMin: sleep.data.totalsByStage.awake,
          }
        : null,
    };
    void putDailySnapshot(summary);
    void ensureTodayRoast(summary);
  }, []);

  // When HC is authorized: pull today's steps + last 7-day daily totals
  // + last night's sleep + heart rate. Refresh on visibility so
  // backgrounding then returning gives fresh numbers (small bands write
  // to HC in batches).
  useEffect(() => {
    if (hcReady !== true) return;
    void pullHc();
    function onVis() {
      if (document.visibilityState === 'visible') void pullHc();
    }
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onVis);
    };
  }, [hcReady, pullHc]);

  // ─── Native fallback path ──────────────────────────────────────────
  // Only used when HC isn't connected. Once user grants HC we tear
  // down the sensor listener.
  useEffect(() => {
    if (hcReady !== false) return;
    if (Capacitor.getPlatform() !== 'android') return;
    let cleanup: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      try {
        await StepCounter.start();
        const initial = await StepCounter.getSteps();
        if (!cancelled) setLiveSteps(initial.steps);
        const listener = await StepCounter.addListener('stepUpdate', (data) => {
          if (!cancelled) setLiveSteps(data.steps);
        });
        cleanup = () => {
          void listener.remove();
          void StepCounter.stop();
        };
      } catch {
        // Permission denied / no sensor — leave demo number.
      }
    })();
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [hcReady]);

  // Sleep — also native fallback path. SleepEstimatePlugin reads the
  // screen-off span via UsageEvents and is "estimate, not real".
  useEffect(() => {
    if (hcReady !== false) return;
    if (Capacitor.getPlatform() !== 'android') return;
    let cancelled = false;
    async function refresh() {
      try {
        const perm = await Sleep.hasPermission();
        if (!perm.granted) {
          if (!cancelled) setSleepNeedsAuth(true);
          return;
        }
        if (!cancelled) setSleepNeedsAuth(false);
        const r = await Sleep.getLastSleep();
        if (!cancelled && r.session) setLiveSleep(r.session);
      } catch {
        // ignore
      }
    }
    void refresh();
    function onVis() {
      if (document.visibilityState === 'visible') void refresh();
    }
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onVis);
    };
  }, [hcReady]);

  async function handleConnectHc() {
    const ok = await requestHealthPermissions();
    setHcReady(ok);
  }

  // HC 诊断面板: HC 连上了但是数据全 0 时 (小米运动健康没共享 /
  // 共享了但只勾了一部分 type / 同步延迟没推过来), 打开能直接看
  // 到每个 dataType 在 HC 里有几条 / 最新一笔什么时候 / 谁在写,
  // 一眼诊断小米那边是不是真的把数据 share 出去了.
  const [hcDiagOpen, setHcDiagOpen] = useState(false);
  const [hcDiag, setHcDiag] = useState<HcDiagReport | null>(null);
  const [hcDiagLoading, setHcDiagLoading] = useState(false);
  async function openHcDiag() {
    setHcDiagOpen(true);
    setHcDiagLoading(true);
    try {
      const r = await inspectHealthConnect();
      setHcDiag(r);
    } finally {
      setHcDiagLoading(false);
    }
  }

  // ─── Pull-to-refresh ──────────────────────────────────────────────
  // Touch handlers on the scroll container. Detect a downward drag
  // while at scrollTop=0, show a small "正在同步…" indicator, and call
  // pullHc when the user crosses the trigger threshold + releases.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const touchStartY = useRef<number | null>(null);
  const [pullPx, setPullPx] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const PULL_TRIGGER = 70;
  const PULL_CAP = 100;

  function onTouchStart(e: React.TouchEvent) {
    if (refreshing) return;
    const el = scrollRef.current;
    if (!el || el.scrollTop > 0) {
      touchStartY.current = null;
      return;
    }
    touchStartY.current = e.touches[0].clientY;
  }
  function onTouchMove(e: React.TouchEvent) {
    if (touchStartY.current === null) return;
    const dy = e.touches[0].clientY - touchStartY.current;
    if (dy <= 0) {
      setPullPx(0);
      return;
    }
    // Rubber-band: scale beyond half the cap to ease the drag.
    const eased = dy <= PULL_CAP ? dy * 0.55 : PULL_CAP * 0.55;
    setPullPx(eased);
  }
  async function onTouchEnd() {
    if (touchStartY.current === null) return;
    touchStartY.current = null;
    if (pullPx >= PULL_TRIGGER * 0.5) {
      setRefreshing(true);
      setPullPx(36);
      try {
        await pullHc();
      } catch {
        // pullHc is already noisy on the console — swallow here.
      }
      setRefreshing(false);
      setPullPx(0);
    } else {
      setPullPx(0);
    }
  }

  async function handleConnectSleep() {
    try {
      await Sleep.requestPermission();
      // The user comes back from system Settings; the focus listener
      // above will re-poll on its own, but try once eagerly too.
      const perm = await Sleep.hasPermission();
      if (perm.granted) {
        setSleepNeedsAuth(false);
        const r = await Sleep.getLastSleep();
        if (r.session) setLiveSleep(r.session);
      }
    } catch {
      // ignore
    }
  }

  // Merge live data into the demo skeleton. Source priority for sleep:
  // HC (real, may include stages) > native estimate > DEMO. For steps:
  // HC weekly array > DEMO week. liveSteps already coalesces today.
  //
  // 关键: 当 HC 接通了但是手环没把数据共享出来时, hcSleep === null
  // (Health Connect 没 sleep 样本). 之前 fallthrough 到 DEMO.sleep
  // 显示 7时 48分 + 深睡 3时 30分 + 较昨日 +12 分 — 全是硬编演示数
  // 据, 用户看着以为同步成功了实际全是假的. 现在 HC ready 时直接
  // 给空状态结构, 让 SleepCard 渲染 "没有同步数据".
  const emptySleep: SleepData = {
    startHHMM: '—',
    endHHMM: '—',
    totalH: 0,
    totalM: 0,
    deepH: -1,
    deepM: -1,
    deltaMinVsYesterday: 0,
    segs: [],
    windowH: 8.5,
  };
  const mergedSleep: SleepData = hcSleep
    ? mergeHcSleep(hcSleep)
    : liveSleep
      ? mergeSleep(liveSleep)
      : hcReady === true
        ? emptySleep
        : DEMO.sleep;
  const data = filled
    ? {
        ...DEMO,
        steps: {
          ...DEMO.steps,
          today: liveSteps !== null ? liveSteps : DEMO.steps.today,
          week: weeklySteps ?? DEMO.steps.week,
        },
        sleep: mergedSleep,
      }
    : null;

  return (
    <div
      ref={scrollRef}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        background: 'var(--page)',
        fontFamily: "-apple-system,'PingFang SC',sans-serif",
        overflowY: 'auto',
        overflowX: 'hidden',
        WebkitOverflowScrolling: 'touch',
      }}
    >
      {/* Pull-to-refresh indicator */}
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: pullPx,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 11,
          color: 'var(--text-3)',
          letterSpacing: 1,
          pointerEvents: 'none',
          transition: refreshing ? 'none' : 'height 0.2s',
          overflow: 'hidden',
        }}
      >
        {pullPx > 0 && (
          <span>
            {refreshing
              ? '同步中…'
              : pullPx >= PULL_TRIGGER * 0.5
                ? '松开同步'
                : '下拉同步'}
          </span>
        )}
      </div>
      <div
        style={{
          transform: `translateY(${pullPx}px)`,
          transition: refreshing ? 'none' : 'transform 0.2s',
          willChange: 'transform',
        }}
      >
      <div
        className="topbar"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '14px 16px 12px',
          position: 'sticky',
          top: 0,
          zIndex: 5,
        }}
      >
        <button
          onClick={() => navigate('/home')}
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            color: 'var(--text-3)',
            padding: 4,
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            fontSize: 12,
            fontFamily: "'Crimson Pro','Noto Serif SC',serif",
            fontStyle: 'italic',
          }}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
            <path
              d="M10 3L5 8L10 13"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          玄関
        </button>
        <div
          style={{
            fontFamily: "'Cormorant Garamond', serif",
            fontStyle: 'italic',
            fontWeight: 500,
            fontSize: 18,
            color: 'var(--head)',
            letterSpacing: 1,
          }}
        >
          身体
        </div>
        <div style={{ width: 48 }} />
      </div>

      <div
        style={{
          maxWidth: 760,
          margin: '0 auto',
          padding: 'clamp(20px, 4vw, 36px) clamp(16px, 5vw, 32px) 80px',
        }}
      >
        <div className="wis-screen-eyebrow">健康 · 一间安静的诊室</div>
        <h1 className="wis-screen-title">今天的身体</h1>

        {/* HC connection prompt / preview toggle */}
        {hcReady === false && Capacitor.getPlatform() === 'android' ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              marginTop: 18,
              padding: '10px 14px',
              borderRadius: 'var(--r-card)',
              border: '1px dashed var(--line)',
              background: 'rgba(245,240,250,0.45)',
            }}
          >
            <div style={{ fontSize: 12, color: 'var(--text-3)', lineHeight: 1.5 }}>
              <strong style={{ color: 'var(--text-2)', fontWeight: 500 }}>
                连接 Health Connect
              </strong>
              <span style={{ marginLeft: 8 }}>
                授权后步数 / 心率 / 睡眠 / 体重从手环走 HC 同步
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleConnectHc()}
              className="btn-ghost"
              style={{ flexShrink: 0, fontSize: 12, padding: '4px 12px' }}
            >
              连接
            </button>
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              marginTop: 18,
              padding: '10px 14px',
              borderRadius: 'var(--r-card)',
              border: '1px dashed var(--line)',
              background: 'rgba(245,240,250,0.45)',
            }}
          >
            <div style={{ fontSize: 12, color: 'var(--text-3)', lineHeight: 1.5 }}>
              <strong style={{ color: 'var(--text-2)', fontWeight: 500 }}>
                {hcReady ? '已连接 Health Connect' : '预览模式'}
              </strong>
              <span style={{ marginLeft: 8 }}>
                {hcReady
                  ? anyFromCache && cacheUpdatedAt
                    ? `缓存 · ${fmtCacheAge(cacheUpdatedAt)}`
                    : '步数 / 睡眠走手环实时数据'
                  : '真实数据要等接入 Health Connect / 手动日志后才会有'}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
              {hcReady && (
                <button
                  type="button"
                  onClick={() => void openHcDiag()}
                  className="btn-ghost"
                  style={{ fontSize: 12, padding: '4px 10px' }}
                >
                  诊断
                </button>
              )}
              <button
                type="button"
                onClick={() => setFilled((v) => !v)}
                className="btn-ghost"
                style={{ fontSize: 12, padding: '4px 12px' }}
              >
                {filled ? '看空状态' : '看示例数据'}
              </button>
            </div>
          </div>
        )}

        {todayRoast && todayRoast.length > 0 && (
          <RoastStrip roast={todayRoast} personas={personas ?? []} />
        )}

        {data ? (
          <div className="wis-health-cards">
            <StepsCard data={data.steps} />
            <HeartRateCard data={hr} hcReady={hcReady === true} />
            <SleepCard
              data={data.sleep}
              needsAuth={sleepNeedsAuth}
              onConnect={handleConnectSleep}
            />
            <CycleCard
              entries={
                hasRealPeriod
                  ? (periodEntries ?? [])
                  : previewPeriodEntries(isoDate(new Date()))
              }
              preview={!hasRealPeriod}
              personas={personas ?? []}
              onAdd={() => setPeriodSheet(true)}
            />
            <WeightCard
              data={
                (weightEntries ?? []).length > 0
                  ? mergeWeight(weightEntries ?? [])
                  : data.weight
              }
              draft={weightDraft}
              onDraftChange={setWeightDraft}
              onSave={async () => {
                const v = parseFloat(weightDraft);
                if (!isFinite(v) || v <= 0 || v > 500) return;
                await addWeight(v);
                setWeightDraft('');
              }}
            />
          </div>
        ) : (
          <EmptyHealth />
        )}

        <button
          type="button"
          onClick={() => navigate('/screen-time')}
          style={{
            marginTop: 20,
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '14px 18px',
            background:
              'linear-gradient(135deg, rgba(212,229,238,0.85), rgba(191,213,228,0.85))',
            border: '1px solid rgba(31,58,74,0.08)',
            borderRadius: 16,
            cursor: 'pointer',
            fontFamily: "'Noto Sans SC', sans-serif",
            color: 'rgba(31,58,74,0.85)',
            boxShadow: '0 1px 6px rgba(31,58,74,0.06)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span
              style={{
                width: 32,
                height: 32,
                borderRadius: 8,
                background: 'rgba(255,255,255,0.55)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'rgba(31,58,74,0.7)',
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                <rect
                  x="5"
                  y="3"
                  width="14"
                  height="18"
                  rx="2"
                  stroke="currentColor"
                  strokeWidth="1.4"
                />
                <circle cx="12" cy="18" r="0.8" fill="currentColor" />
              </svg>
            </span>
            <div style={{ textAlign: 'left' }}>
              <div
                style={{
                  fontSize: 14,
                  fontWeight: 500,
                  letterSpacing: 1,
                }}
              >
                屏幕使用时间
              </div>
              <div
                style={{
                  fontSize: 11,
                  color: 'rgba(31,58,74,0.55)',
                  marginTop: 2,
                  fontStyle: 'italic',
                  fontFamily: "'Cormorant Garamond', serif",
                }}
              >
                今天用了多久 / 谁占的时间最多
              </div>
            </div>
          </div>
          <span style={{ color: 'rgba(31,58,74,0.4)', fontSize: 14 }}>→</span>
        </button>

        <button
          type="button"
          onClick={() => navigate('/health-report')}
          style={{
            marginTop: 10,
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '14px 18px',
            background:
              'linear-gradient(135deg, rgba(232,222,240,0.85), rgba(216,200,232,0.85))',
            border: '1px solid rgba(80,60,110,0.08)',
            borderRadius: 16,
            cursor: 'pointer',
            fontFamily: "'Noto Sans SC', sans-serif",
            color: 'rgba(80,60,110,0.85)',
            boxShadow: '0 1px 6px rgba(80,60,110,0.06)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span
              style={{
                width: 32,
                height: 32,
                borderRadius: 8,
                background: 'rgba(255,255,255,0.55)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'rgba(80,60,110,0.7)',
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                <path d="M3 17 L9 11 L13 15 L21 7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx="21" cy="7" r="1.4" fill="currentColor" />
              </svg>
            </span>
            <div style={{ textAlign: 'left' }}>
              <div style={{ fontSize: 14, fontWeight: 500, letterSpacing: 1 }}>
                健康报告
              </div>
              <div
                style={{
                  fontSize: 11,
                  color: 'rgba(80,60,110,0.55)',
                  marginTop: 2,
                  fontStyle: 'italic',
                  fontFamily: "'Cormorant Garamond', serif",
                }}
              >
                看周 / 月 / 年 趋势 + AI 总结
              </div>
            </div>
          </div>
          <span style={{ color: 'rgba(80,60,110,0.4)', fontSize: 14 }}>→</span>
        </button>
      </div>

      {periodSheet && createPortal(
        <PeriodSheet
          entries={periodEntries ?? []}
          onClose={() => setPeriodSheet(false)}
        />,
        document.body,
      )}
      {hcDiagOpen && createPortal(
        <HcDiagSheet
          report={hcDiag}
          loading={hcDiagLoading}
          onRefresh={() => void openHcDiag()}
          onClose={() => setHcDiagOpen(false)}
        />,
        document.body,
      )}
      </div>{/* /pull translate wrapper */}
    </div>
  );
}

function StepsCard({ data }: { data: typeof DEMO.steps }) {
  const days = ['一', '二', '三', '四', '五', '六', '日'];
  return (
    <div className="wis-hcard">
      <div className="wis-hcard-head">
        <span className="wis-hcard-ic">
          <Footprints size={16} strokeWidth={1.7} />
        </span>
        <span className="wis-hcard-label">步数</span>
        <span className="wis-hcard-aside">目标 {data.goal.toLocaleString()}</span>
      </div>
      <div className="wis-steps-row">
        <div className="wis-ring-wrap">
          <RingProgress value={data.today} max={data.goal} size={96} stroke={9} />
          <div className="wis-ring-center">
            <div className="wis-ring-num">{data.today.toLocaleString()}</div>
            <div className="wis-ring-unit">步</div>
          </div>
        </div>
        <div className="wis-steps-side">
          <div className="wis-steps-goal">
            还差 <b>{Math.max(0, data.goal - data.today).toLocaleString()}</b> 步达成今日目标
          </div>
          <div className="wis-spark">
            <Sparkline data={data.week} h={40} />
            <div className="wis-spark-days">
              {days.map((d, i) => (
                <span key={i}>{d}</span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 顶部 AI 健康吐槽条. 在 banner 下、卡片上方. 两 persona 一人一条 +
 *  pending / error 各自显态. 样式参考 OnlyCircle 评论行. */
function RoastStrip({
  roast,
  personas,
}: {
  roast: HealthComment[];
  personas: Persona[];
}) {
  const personaById = new Map(personas.map((p) => [p.id, p]));
  return (
    <div
      style={{
        marginTop: 12,
        padding: '12px 14px',
        borderRadius: 'var(--r-card)',
        background: 'rgba(255,255,255,0.55)',
        backdropFilter: 'blur(8px)',
        border: '1px solid rgba(157,110,189,0.06)',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}
    >
      {roast.map((r) => {
        const persona = personaById.get(r.personaId);
        const color = persona?.color ?? '#a090a8';
        const name = persona?.name ?? '?';
        return (
          <div
            key={r.id}
            style={{
              display: 'flex',
              alignItems: 'baseline',
              gap: 8,
              fontSize: 13,
              lineHeight: 1.5,
            }}
          >
            <span
              style={{
                flexShrink: 0,
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: color,
                alignSelf: 'center',
              }}
            />
            <span
              style={{
                flexShrink: 0,
                fontSize: 12,
                fontWeight: 500,
                color,
              }}
            >
              {name}
            </span>
            <span style={{ flex: 1, color: 'var(--text-2)', wordBreak: 'break-word' }}>
              {r.status === 'pending' && (
                <span style={{ opacity: 0.55, fontStyle: 'italic' }}>看了眼…</span>
              )}
              {r.status === 'done' && r.text}
              {r.status === 'error' && (
                <span style={{ color: '#c45858', fontSize: 12 }}>
                  没说出来 ({r.errorMessage ?? '未知错误'})
                </span>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function HeartRateCard({
  data,
  hcReady,
}: {
  data: {
    latest: number | null;
    min: number | null;
    max: number | null;
    series: number[];
  };
  hcReady: boolean;
}) {
  const empty = data.latest === null;
  return (
    <div className="wis-hcard">
      <div className="wis-hcard-head">
        <span className="wis-hcard-ic">
          <Activity size={16} strokeWidth={1.7} />
        </span>
        <span className="wis-hcard-label">心率</span>
        <span className="wis-hcard-aside">
          {empty ? (hcReady ? '今日暂无' : '需连接 HC') : 'BPM'}
        </span>
      </div>
      <div className="wis-steps-row">
        <div
          style={{
            flexShrink: 0,
            width: 96,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <div
            style={{
              fontSize: 34,
              fontWeight: 500,
              color: 'var(--head)',
              lineHeight: 1,
              letterSpacing: -1,
            }}
          >
            {empty ? '—' : data.latest}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 4 }}>
            最新
          </div>
        </div>
        <div className="wis-steps-side">
          <div className="wis-steps-goal">
            {empty ? (
              <span>戴上手环测一次就有了</span>
            ) : (
              <>
                范围 <b>{data.min}</b> – <b>{data.max}</b> BPM
              </>
            )}
          </div>
          {data.series.length >= 2 && (
            <div className="wis-spark" style={{ marginTop: 8 }}>
              <Sparkline data={data.series} h={40} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function SleepCard({
  data,
  needsAuth,
  onConnect,
}: {
  data: SleepData;
  needsAuth?: boolean;
  onConnect?: () => void;
}) {
  // "无数据" 视觉态: HC 接通了但是手环还没把 sleep 共享出来,
  // 我们给的是空 SleepData (totalH=0, segs=[]). 渲染时给一个
  // 友善的占位别让用户以为是 0 时 0 分.
  const noData =
    data.totalH === 0 && data.totalM === 0 && data.segs.length === 0;
  return (
    <div className="wis-hcard">
      <div className="wis-hcard-head">
        <span className="wis-hcard-ic">
          <Bed size={16} strokeWidth={1.7} />
        </span>
        <span className="wis-hcard-label">睡眠</span>
        {needsAuth ? (
          <button
            type="button"
            onClick={onConnect}
            className="wis-hcard-aside"
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              color: 'var(--lav-600)',
              textDecoration: 'underline',
            }}
          >
            开启用量访问
          </button>
        ) : (
          <span className="wis-hcard-aside">
            {data.startHHMM} — {data.endHHMM}
          </span>
        )}
      </div>
      <div className="wis-sleep-bars">
        <div className="wis-sleep-track">
          <svg
            width="100%"
            height="18"
            viewBox="0 0 340 18"
            preserveAspectRatio="none"
            style={{ display: 'block' }}
          >
            {data.segs.map((s, i) => {
              // 4-color stage palette (per brief): deep / light / rem / awake.
              // Falls back to the binary deep/light coloring when stage isn't
              // available (native estimate or band w/o stage data).
              const fill = s.stage
                ? s.stage === 'deep'
                  ? '#4a2d7a'
                  : s.stage === 'light'
                    ? '#9b7cc5'
                    : s.stage === 'rem'
                      ? '#b8cce8'
                      : '#e8e4ef'
                : s.deep
                  ? 'var(--lav-600)'
                  : 'var(--lav-300)';
              const isFullHeight = s.stage === 'deep' || s.deep;
              return (
                <rect
                  key={i}
                  x={(s.o / data.windowH) * 340}
                  y={isFullHeight ? 0 : 4}
                  width={Math.max(0, (s.d / data.windowH) * 340 - 2)}
                  height={isFullHeight ? 18 : 10}
                  rx="3"
                  fill={fill}
                />
              );
            })}
          </svg>
        </div>
        <div className="wis-sleep-scale">
          <span>23:00</span>
          <span>01:00</span>
          <span>03:00</span>
          <span>05:00</span>
          <span>07:00</span>
        </div>
      </div>
      <div className="wis-sleep-tot">
        {noData ? (
          <span
            className="wis-sleep-cap"
            style={{ fontSize: 13, opacity: 0.7 }}
          >
            还没有同步到睡眠数据
          </span>
        ) : (
          <>
            <span className="wis-sleep-big">
              {data.totalH}
              <span style={{ fontSize: 16, color: 'var(--text-3)' }}>时</span>
              {data.totalM}
              <span style={{ fontSize: 16, color: 'var(--text-3)' }}>分</span>
            </span>
            <span className="wis-sleep-cap">
              {data.deepH >= 0 ? (
                <>
                  深睡 {data.deepH} 时 {data.deepM} 分 ·{' '}
                </>
              ) : (
                <>估算·熄屏时长 · </>
              )}
              较昨日 {data.deltaMinVsYesterday >= 0 ? '+' : ''}
              {data.deltaMinVsYesterday} 分
            </span>
          </>
        )}
      </div>
      <div className="wis-legend">
        {data.segs.some((s) => s.stage) ? (
          <>
            <span>
              <i style={{ background: '#4a2d7a' }} />
              深睡
            </span>
            <span>
              <i style={{ background: '#9b7cc5' }} />
              浅睡
            </span>
            <span>
              <i style={{ background: '#b8cce8' }} />
              REM
            </span>
            <span>
              <i style={{ background: '#e8e4ef' }} />
              清醒
            </span>
          </>
        ) : data.deepH >= 0 ? (
          <>
            <span>
              <i style={{ background: 'var(--lav-600)' }} />
              深睡
            </span>
            <span>
              <i style={{ background: 'var(--lav-300)' }} />
              浅睡
            </span>
          </>
        ) : (
          <span style={{ opacity: 0.7 }}>
            <i style={{ background: 'var(--lav-300)' }} />
            没有分期数据
          </span>
        )}
      </div>
    </div>
  );
}

const CYCLE_ROW_CAP = 3;

function CycleCard({
  entries,
  preview,
  personas,
  onAdd,
}: {
  entries: PeriodEntry[];
  preview?: boolean;
  personas: Persona[];
  onAdd?: () => void;
}) {
  const today = isoDate(new Date());
  const phase = resolveActivePhase(entries, today);
  const summary = phase.summary;
  const periods = buildPeriodRecords(entries, today, summary.avgPeriod);
  const ovulations = buildOvulationRecords(entries, today, summary);
  const lines = phaseVoiceLines(phase, today);
  const stateLabel =
    phase.kind === 'period'
      ? `经期第 ${phase.day} 天`
      : phase.kind === 'ovulation'
        ? `排卵期第 ${phase.day} 天`
        : summary.latestStart
          ? summary.daysToNext <= 0
            ? `应来 · 超过 ${-summary.daysToNext} 天`
            : `周期第 ${summary.currentDay} 天`
          : '还没有记录';
  const nextLabel =
    summary.daysToNext >= 0
      ? `距下次约 ${summary.daysToNext} 天`
      : `已超 ${-summary.daysToNext} 天`;

  return (
    <div className="wis-hcard">
      <div className="wis-hcard-head">
        <span
          className="wis-hcard-ic"
          style={{ background: 'var(--amber-100)', color: 'var(--amber-text)' }}
        >
          <Droplet size={16} strokeWidth={1.7} />
        </span>
        <span className="wis-hcard-label">经期</span>
        <span className="wis-hcard-aside">
          {preview ? '示例' : `周期 ${summary.avgCycle} 天`}
        </span>
        {onAdd && (
          <button
            type="button"
            onClick={onAdd}
            className="icon-btn"
            style={{ marginLeft: 6 }}
            aria-label="记一笔"
            title="记一笔"
          >
            <Plus size={14} />
          </button>
        )}
      </div>
      <div className="wis-period">
        <div className="wis-period-badge">
          <span className="wis-period-day">
            {summary.currentDay > 0 ? summary.currentDay : '–'}
          </span>
          <span className="wis-period-lab">第 N 天</span>
        </div>
        <div className="wis-period-main">
          <div className="wis-period-state">{stateLabel}</div>
          <div className="wis-period-sub">
            {phase.kind === 'ovulation' ? (
              <>
                排卵日 {shortDate(phase.record.peak)} ·{' '}
                <b style={{ color: 'var(--amber-text)' }}>{nextLabel}</b>
              </>
            ) : summary.latestStart ? (
              <>
                最近开始 {shortDate(summary.latestStart)} ·{' '}
                <b style={{ color: 'var(--amber-text)' }}>{nextLabel}</b>
              </>
            ) : (
              '记下开始日之后，排卵期会按周期推出来'
            )}
          </div>
        </div>
      </div>
      <div className="wis-cycle-lists">
        <div className="wis-cycle-block">
          <div className="wis-cycle-label">经期记录</div>
          {periods.slice(0, CYCLE_ROW_CAP).map((r) => (
            <div
              key={r.id}
              className={`wis-cycle-row${r.todayDay > 0 ? ' now' : ''}`}
              title={`${r.start}${r.end ? ` → ${r.end}` : ''}`}
            >
              <span className="wis-cycle-dot" />
              <span className="wis-cycle-range">
                {formatSpan(r.start, r.end, r.ongoing)}
              </span>
              <span className="wis-cycle-meta">{periodMeta(r)}</span>
            </div>
          ))}
          {periods.length > CYCLE_ROW_CAP && (
            <div className="wis-cycle-more">还有 {periods.length - CYCLE_ROW_CAP} 条</div>
          )}
          {phase.kind === 'period' && (
            <PhaseVoices lines={lines} personas={personas} />
          )}
        </div>
        <div className="wis-cycle-block">
          <div className="wis-cycle-label">
            排卵期
            <span style={{ letterSpacing: 0, marginLeft: 8, fontStyle: 'italic' }}>
              下次经期前 14 天
            </span>
          </div>
          {ovulations.length === 0 ? (
            <div className="wis-cycle-empty">这次周期里推不出排卵期。</div>
          ) : (
            ovulations.slice(0, CYCLE_ROW_CAP).map((r) => (
              <div
                key={`${r.cycleStart}-${r.peak}`}
                className={`wis-cycle-row ov${r.todayDay > 0 ? ' now' : ''}`}
                title={`${r.start} → ${r.end}`}
              >
                <span className="wis-cycle-dot" />
                <span className="wis-cycle-range">{formatSpan(r.start, r.end, false)}</span>
                <span className="wis-cycle-meta">{ovulationMeta(r)}</span>
              </div>
            ))
          )}
          {ovulations.length > CYCLE_ROW_CAP && (
            <div className="wis-cycle-more">
              还有 {ovulations.length - CYCLE_ROW_CAP} 条
            </div>
          )}
          {phase.kind === 'ovulation' && (
            <PhaseVoices lines={lines} personas={personas} />
          )}
        </div>
      </div>
    </div>
  );
}

function periodMeta(r: PeriodRecord): string {
  if (r.todayDay > 0) return `第 ${r.todayDay} 天`;
  return `${r.dayCount} 天`;
}

function ovulationMeta(r: OvulationRecord): string {
  const when = r.todayDay > 0 ? `第 ${r.todayDay} 天` : r.predicted ? '预计' : '已过';
  return `${when} · 排卵日 ${shortDate(r.peak)}`;
}

function PhaseVoices({
  lines,
  personas,
}: {
  lines: PhaseVoiceLine[];
  personas: Persona[];
}) {
  const byId = new Map(personas.map((p) => [p.id, p]));
  const fallback: Record<string, { name: string; color: string }> = {
    persona_ririchan: { name: '理理酱', color: '#B8A3CC' },
    persona_rhema: { name: 'Rhema酱', color: '#7C69A0' },
  };
  return (
    <div className="wis-cycle-voices">
      {lines.map((line) => {
        const persona = byId.get(line.personaId);
        const fb = fallback[line.personaId];
        return (
          <div key={line.personaId} className="wis-cycle-voice">
            <span
              className="wis-cycle-voice-dot"
              style={{ background: persona?.color ?? fb.color }}
            />
            <span
              className="wis-cycle-voice-name"
              style={{ color: persona?.color ?? fb.color }}
            >
              {persona?.name ?? fb.name}
            </span>
            <span className="wis-cycle-voice-text">{line.text}</span>
          </div>
        );
      })}
    </div>
  );
}

function WeightCard({
  data,
  draft,
  onDraftChange,
  onSave,
}: {
  data: typeof DEMO.weight;
  draft: string;
  onDraftChange: (v: string) => void;
  onSave: () => void | Promise<void>;
}) {
  return (
    <div className="wis-hcard">
      <div className="wis-hcard-head">
        <span className="wis-hcard-ic">
          <Scale size={16} strokeWidth={1.7} />
        </span>
        <span className="wis-hcard-label">体重</span>
        <span className="wis-hcard-aside">近 7 天</span>
      </div>
      <div className="wis-weight-row">
        <span className="wis-weight-big">{data.current.toFixed(1)}</span>
        <span className="wis-weight-unit">kg</span>
        <span className="wis-weight-delta">
          较上周 {data.deltaKgVsLastWeek >= 0 ? '+' : ''}
          {data.deltaKgVsLastWeek.toFixed(1)} kg
        </span>
      </div>
      <div style={{ marginTop: 12 }}>
        <Sparkline data={data.history} h={44} />
      </div>
      <div className="wis-weight-input">
        <input
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          placeholder="记一笔今天的体重 / 备注…"
          inputMode="decimal"
        />
        <button
          type="button"
          className="wis-mini-btn"
          onClick={() => void onSave()}
        >
          记录
        </button>
      </div>
    </div>
  );
}

/** HC 诊断面板. 排查「HC 已连接但数据全 0」时直接看 HC 里每个
 *  dataType 在过去窗口里有什么. 不发请求, 不写数据, 只读。 */
function HcDiagSheet({
  report,
  loading,
  onRefresh,
  onClose,
}: {
  report: HcDiagReport | null;
  loading: boolean;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const labels: Record<string, string> = {
    steps: '步数',
    heartRate: '心率',
    sleep: '睡眠',
    weight: '体重',
  };
  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 120,
        background: 'rgba(40,30,55,0.4)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 600,
          maxHeight: '85vh',
          background: '#fff',
          borderRadius: '16px 16px 0 0',
          padding: '18px 20px calc(24px + env(safe-area-inset-bottom, 0px))',
          overflowY: 'auto',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 10,
          }}
        >
          <h3 style={{ fontSize: 15, fontWeight: 600, color: '#4a3550', margin: 0 }}>
            Health Connect 诊断
          </h3>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              style={{
                background: 'rgba(160,140,200,0.1)',
                border: 'none',
                color: '#7a5a88',
                fontSize: 12,
                cursor: 'pointer',
                padding: '4px 10px',
                borderRadius: 6,
              }}
            >
              {loading ? '查中…' : '刷新'}
            </button>
            <button
              type="button"
              onClick={onClose}
              style={{
                background: 'none',
                border: 'none',
                color: '#8a7090',
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              关
            </button>
          </div>
        </div>
        <p style={{ fontSize: 11, color: '#8a7090', margin: '0 0 14px', lineHeight: 1.6 }}>
          看每个 dataType 在 HC 里到底有什么. 「样本=0」+「来源=空」
          就是小米运动健康没把这一类共享出来 —— 去 小米运动健康 →
          设置 → 第三方接入 → Health Connect 把对应类型勾上.
        </p>
        {!report && loading && (
          <div style={{ fontSize: 12, color: '#a090a8' }}>读取中……</div>
        )}
        {report && !report.available && (
          <div style={{ fontSize: 12, color: '#a090a8' }}>
            Health Connect 不可用 (设备 / 系统不支持).
          </div>
        )}
        {report && report.available && (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {report.entries.map((e) => (
              <li
                key={e.dataType}
                style={{
                  marginBottom: 10,
                  padding: 12,
                  background: 'rgba(160,140,200,0.06)',
                  borderRadius: 10,
                  fontSize: 12,
                  lineHeight: 1.7,
                  color: '#4a3550',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 6,
                  }}
                >
                  <strong style={{ fontSize: 13, fontWeight: 500 }}>
                    {labels[e.dataType] ?? e.dataType}
                  </strong>
                  <span
                    style={{
                      fontSize: 10,
                      color: e.authorized ? '#5fa57e' : '#c45858',
                      letterSpacing: 1,
                    }}
                  >
                    {e.authorized ? '读权限 ✓' : '未授权'}
                  </span>
                </div>
                <div style={{ color: '#8a7090' }}>
                  样本 <b style={{ color: '#4a3550' }}>{e.sampleCount}</b> 条
                  {e.latestAt && (
                    <>
                      {' · '}最新{' '}
                      <b style={{ color: '#4a3550' }}>
                        {fmtRelative(e.latestAt)}
                      </b>
                    </>
                  )}
                </div>
                <div style={{ color: '#8a7090' }}>
                  来源:{' '}
                  <span style={{ color: e.sources.length > 0 ? '#4a3550' : '#c45858' }}>
                    {e.sources.length > 0 ? e.sources.join(', ') : '空（没人写）'}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
        {report && (
          <p style={{ fontSize: 10, color: '#a090a8', margin: '14px 0 0' }}>
            报告时间 {fmtRelative(report.generatedAt)}
          </p>
        )}
      </div>
    </div>
  );
}

function fmtRelative(iso: string): string {
  return fmtCacheAge(new Date(iso).getTime());
}

/** "刚刚 / N 分钟前 / N 小时前 / N 天前 / M/D HH:mm". 缓存条横幅用. */
function fmtCacheAge(ts: number): string {
  const dt = Date.now() - ts;
  if (dt < 60_000) return '刚刚';
  if (dt < 3_600_000) return `${Math.floor(dt / 60_000)} 分钟前`;
  if (dt < 86_400_000) return `${Math.floor(dt / 3_600_000)} 小时前`;
  if (dt < 7 * 86_400_000) return `${Math.floor(dt / 86_400_000)} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function EmptyHealth() {
  return (
    <div
      style={{
        marginTop: 40,
        padding: '40px 20px',
        textAlign: 'center',
        color: 'var(--text-3)',
        fontSize: 13,
        lineHeight: 1.8,
      }}
    >
      <div className="empty-state-flower" style={{ display: 'inline-block', marginBottom: 16 }}>
        <svg width="48" height="48" viewBox="0 0 64 64" fill="none">
          <circle cx="32" cy="32" r="20" stroke="var(--lav-300)" strokeWidth="1" opacity="0.6" />
          <circle cx="32" cy="32" r="3" fill="var(--lav-400)" />
        </svg>
      </div>
      <div>
        手环 / Google Fit / 手动健康日志 还没接上 ——
        <br />
        接好之后这里会显示心率、睡眠、步数和经期。
      </div>
    </div>
  );
}

// ─── Mini SVG primitives ──────────────────────────────────────────────

function RingProgress({
  value,
  max,
  size,
  stroke,
}: {
  value: number;
  max: number;
  size: number;
  stroke: number;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  // Min 3% arc so the ring never reads as fully empty even at 0 steps
  // (Anti-loneliness 强制保留一小段紫色, 跟 brief 一致). 0 步走到达
  // 目标都会被 clamp 到 [0.03, 1.0] 之间.
  const pct = Math.min(1, Math.max(0.03, value / Math.max(1, max)));
  const dash = c * pct;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="var(--accent-tint)"
        strokeWidth={stroke}
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="var(--accent)"
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={`${dash} ${c - dash}`}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  );
}

function Sparkline({ data, h }: { data: number[]; h: number }) {
  const w = 200;
  const max = Math.max(...data);
  const min = Math.min(...data);
  const span = Math.max(1, max - min);
  const stepX = w / Math.max(1, data.length - 1);
  const pts = data
    .map((v, i) => {
      const x = i * stepX;
      const y = h - 4 - ((v - min) / span) * (h - 8);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg
      width="100%"
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      style={{ display: 'block' }}
    >
      <polyline
        points={pts}
        fill="none"
        stroke="var(--accent)"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PeriodSheet({
  entries,
  onClose,
}: {
  entries: PeriodEntry[];
  onClose: () => void;
}) {
  const today = isoDate(new Date());
  const [draftDate, setDraftDate] = useState(today);
  const [busy, setBusy] = useState(false);

  async function handleAdd() {
    setBusy(true);
    try {
      await addPeriodStart(draftDate);
      // Re-schedule notifications: cancels previous reminders and queues
      // new ones based on the updated prediction. No-op on web.
      const all = await db.periodEntries.toArray();
      const s = summarizeCycle(all);
      await schedulePeriodReminders({
        predictedNext: s.predictedNext,
        avgCycle: s.avgCycle,
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: string) {
    if (!confirm('删除这一条？')) return;
    await deletePeriodEntry(id);
  }

  async function handleEnd(id: string, endDate: string) {
    if (!endDate || endDate > today) return;
    const entry = entries.find((e) => e.id === id);
    if (!entry || endDate < entry.startDate) return;
    await setPeriodEnd(id, endDate);
  }

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 120,
        background: 'rgba(60,30,50,0.25)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 480,
          background: 'rgba(255,247,250,0.96)',
          borderTopLeftRadius: 22,
          borderTopRightRadius: 22,
          padding: '18px 18px calc(22px + env(safe-area-inset-bottom, 0px))',
          maxHeight: '80vh',
          overflowY: 'auto',
          fontFamily: "-apple-system,'PingFang SC',sans-serif",
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 14,
          }}
        >
          <span
            style={{
              fontFamily: "'Cormorant Garamond', serif",
              fontStyle: 'italic',
              fontWeight: 500,
              fontSize: 18,
              color: '#9a5a76',
            }}
          >
            经期记录
          </span>
          <button
            type="button"
            onClick={onClose}
            className="icon-btn"
            aria-label="关掉"
          >
            <X size={14} />
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            gap: 8,
            alignItems: 'center',
            padding: '12px 14px',
            borderRadius: 14,
            background: 'rgba(255,236,232,0.6)',
            border: '1px solid rgba(232,161,75,0.25)',
          }}
        >
          <span style={{ fontSize: 13, color: '#9a5a76', fontWeight: 500 }}>
            开始日
          </span>
          <input
            type="date"
            value={draftDate}
            max={today}
            onChange={(e) => setDraftDate(e.target.value)}
            style={{
              flex: 1,
              fontSize: 14,
              padding: '6px 10px',
              border: '1px solid rgba(232,161,75,0.35)',
              borderRadius: 10,
              background: '#fff',
              fontFamily: 'inherit',
              outline: 'none',
              color: '#643040',
            }}
          />
          <button
            type="button"
            onClick={() => void handleAdd()}
            disabled={busy}
            style={{
              border: 0,
              borderRadius: 10,
              background: '#E8A14B',
              color: '#fff',
              fontSize: 13,
              fontWeight: 500,
              padding: '7px 14px',
              cursor: busy ? 'wait' : 'pointer',
            }}
          >
            {busy ? '记…' : '记下'}
          </button>
        </div>

        <div style={{ marginTop: 16 }}>
          <div
            style={{
              fontSize: 11,
              color: 'rgba(154,90,118,0.7)',
              letterSpacing: '0.1em',
              marginBottom: 8,
              padding: '0 4px',
            }}
          >
            历史 ({entries.length})
          </div>
          {entries.length === 0 ? (
            <div
              style={{
                padding: '20px 12px',
                textAlign: 'center',
                fontSize: 12,
                color: 'rgba(154,90,118,0.55)',
                fontStyle: 'italic',
              }}
            >
              还没有记录。
            </div>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {[...entries]
                .sort((a, b) => b.startDate.localeCompare(a.startDate))
                .map((e) => (
                  <li
                    key={e.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      padding: '10px 12px',
                      borderRadius: 12,
                      background: 'rgba(255,247,250,0.65)',
                      border: '1px solid rgba(232,161,75,0.15)',
                      marginBottom: 6,
                    }}
                  >
                    <span style={{ fontSize: 13, color: '#643040', flex: 1, minWidth: 0 }}>
                      {e.startDate}
                      {e.endDate ? (
                        <span
                          style={{
                            color: 'rgba(100,48,64,0.6)',
                            marginLeft: 6,
                            fontSize: 11,
                          }}
                        >
                          → {e.endDate}
                        </span>
                      ) : (
                        <input
                          type="date"
                          aria-label={`${e.startDate} 的结束日`}
                          min={e.startDate}
                          max={today}
                          defaultValue={today < e.startDate ? e.startDate : today}
                          onChange={(ev) => void handleEnd(e.id, ev.target.value)}
                          title="标上结束日"
                          style={{
                            marginLeft: 8,
                            fontSize: 12,
                            padding: '3px 6px',
                            border: '1px solid rgba(232,161,75,0.35)',
                            borderRadius: 8,
                            background: '#fff',
                            color: '#643040',
                            maxWidth: 148,
                          }}
                        />
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleDelete(e.id)}
                      className="icon-btn danger"
                      aria-label="删除"
                    >
                      <Trash2 size={12} />
                    </button>
                  </li>
                ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
