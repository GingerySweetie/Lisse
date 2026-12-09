import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import {
  shimmerOpacity,
  type ShimmerKind,
} from '../lib/billing-shimmer';

/**
 * Billing — 极简日配额视图.
 *
 * 几何海面 = 今日花费 / 每日配给 的水位线. 沙滩淹没 = 今天没钱了.
 *
 * 设置页四个输入: 工资 / 储蓄 / 房租 / 今日已花. dailyBudget =
 * (工资 − 储蓄 − 房租) / 当月天数. 财务面三项存 localStorage.
 *
 * spent 来源是两合: Dexie 自动汇总今日 expense 总和作为 baseline,
 * 设置页里手动改的话写一个 "今日 override", 第二天 0:00 自动失效
 * 回到 Dexie auto.
 *
 * 性能: 几何面仍是约 300 个 polygon (没有 SVG filter). 闪点不再是
 * 几千个带 will-change 的 circle — 点进数字时整页卸掉会把主线程堵住.
 * 闪点改由一张 canvas 按原来的 keyframe 曲线画, 画面不变. 点进设置
 * 时海面组件不重绘, 设置层先盖住, 下一帧再把海面藏起来并停掉动画.
 */

const COLS = 10;
const ROWS = 15;
const W = 400;
const H = 700;
const JITTER = 0.55;

const FIN_KEY = 'wisteria-budget-finance';
const OVERRIDE_KEY = 'wisteria-budget-spent-override';

interface FinanceConfig {
  salary: number;
  savings: number;
  rent: number;
}
const DEFAULT_FIN: FinanceConfig = { salary: 5000, savings: 1000, rent: 1500 };

interface SpentOverride {
  value: number;
  date: string; // YYYY-MM-DD
}

function todayStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function loadFinance(): FinanceConfig {
  try {
    const raw = localStorage.getItem(FIN_KEY);
    if (!raw) return { ...DEFAULT_FIN };
    const parsed = JSON.parse(raw) as Partial<FinanceConfig>;
    return {
      salary: Number(parsed.salary) || DEFAULT_FIN.salary,
      savings: Number(parsed.savings) || 0,
      rent: Number(parsed.rent) || 0,
    };
  } catch {
    return { ...DEFAULT_FIN };
  }
}

function loadOverrideIfFresh(): SpentOverride | null {
  try {
    const raw = localStorage.getItem(OVERRIDE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SpentOverride;
    if (parsed.date !== todayStr()) return null;
    return parsed;
  } catch {
    return null;
  }
}

interface Pt {
  x: number;
  y: number;
}
interface Sparkle {
  x: number;
  y: number;
  delay: number;
  dur: number;
  size: number;
}
interface Triangle {
  id: number;
  points: string;
  cx: number;
  cy: number;
  depth: number;
  hueShift: number;
  lightShift: number;
  sparkles: Sparkle[];
}

function seededRandom(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 16807 + 0) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function buildMesh(seed: number): Triangle[] {
  const rand = seededRandom(seed);
  const cw = W / COLS;
  const ch = H / ROWS;
  const pts: Pt[] = [];

  for (let r = 0; r <= ROWS; r++) {
    for (let c = 0; c <= COLS; c++) {
      const edge = r === 0 || r === ROWS || c === 0 || c === COLS;
      pts.push({
        x: c * cw + (edge ? 0 : (rand() - 0.5) * cw * JITTER),
        y: r * ch + (edge ? 0 : (rand() - 0.5) * ch * JITTER),
      });
    }
  }

  const tris: number[][] = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const tl = r * (COLS + 1) + c;
      const tr = tl + 1;
      const bl = tl + (COLS + 1);
      const br = bl + 1;
      if (rand() > 0.5) {
        tris.push([tl, tr, bl]);
        tris.push([tr, br, bl]);
      } else {
        tris.push([tl, tr, br]);
        tris.push([tl, br, bl]);
      }
    }
  }

  return tris.map((idxs, i) => {
    const vs = idxs.map((j) => pts[j]);
    const cx = (vs[0].x + vs[1].x + vs[2].x) / 3;
    const cy = (vs[0].y + vs[1].y + vs[2].y) / 3;
    const depth = (cx / W + (1 - cy / H)) / 2 + (rand() - 0.5) * 0.12;

    // v5 sparkle count: 10..16 per triangle (was 16..26)
    const sparkles: Sparkle[] = Array.from(
      { length: 10 + Math.floor(rand() * 6) },
      () => {
        const a = rand(),
          b = rand();
        const s = a + b > 1 ? { a: 1 - a, b: 1 - b } : { a, b };
        return {
          x: vs[0].x + s.a * (vs[1].x - vs[0].x) + s.b * (vs[2].x - vs[0].x),
          y: vs[0].y + s.a * (vs[1].y - vs[0].y) + s.b * (vs[2].y - vs[0].y),
          delay: rand() * 16,
          dur: 0.8 + rand() * 3.7,
          size: 0.4 + rand() * 0.9,
        };
      },
    );

    return {
      id: i,
      points: vs.map((v) => `${v.x},${v.y}`).join(' '),
      cx,
      cy,
      depth,
      hueShift: rand() * 14 - 7,
      lightShift: rand() * 5 - 2.5,
      sparkles,
    };
  });
}

interface DrawSpark {
  x: number;
  y: number;
  delay: number;
  dur: number;
  size: number;
  kind: ShimmerKind;
}

/** Same membership and draw order as the old SVG circle layers. */
function collectSparkles(
  mesh: Triangle[],
  waterLine: number,
  isDrowned: boolean,
): DrawSpark[] {
  const out: DrawSpark[] = [];
  for (const tri of mesh) {
    if (tri.depth > waterLine + 0.02) continue;
    for (const sp of tri.sparkles) {
      out.push({
        x: sp.x,
        y: sp.y,
        delay: sp.delay,
        dur: sp.dur,
        size: sp.size,
        kind: 'dot',
      });
    }
  }
  if (isDrowned) return out;

  let accents = 0;
  for (const tri of mesh) {
    if (tri.depth >= waterLine - 0.03) continue;
    if (accents >= 30) break;
    accents++;
    out.push({
      x: tri.cx + tri.hueShift,
      y: tri.cy + tri.lightShift * 2,
      delay: tri.sparkles[0].delay,
      dur: 4.8 + tri.lightShift * 0.3,
      size: 1,
      kind: 'accent',
    });
  }
  for (const tri of mesh) {
    if (tri.depth >= waterLine) continue;
    let si = 0;
    for (let i = 0; i < tri.sparkles.length; i++) {
      if (i % 3 !== 0) continue;
      const sp = tri.sparkles[i];
      out.push({
        x: sp.x + si * 1.2,
        y: sp.y - si * 0.6,
        delay: sp.delay * 1.2,
        dur: 0.5 + sp.dur * 0.5,
        size: 0.25 + sp.size * 0.2,
        kind: 'dust',
      });
      si++;
    }
  }
  return out;
}

const POLY_STYLE = { transition: 'fill 0.7s ease' } as const;

const SeaPolygon = memo(function SeaPolygon({
  points,
  fill,
  stroke,
  strokeWidth,
}: {
  points: string;
  fill: string;
  stroke: string;
  strokeWidth: number;
}) {
  return (
    <polygon
      points={points}
      fill={fill}
      stroke={stroke}
      strokeWidth={strokeWidth}
      style={POLY_STYLE}
    />
  );
});

function SparkleCanvas({
  sparkles,
  pauseRef,
  resumeRef,
}: {
  sparkles: DrawSpark[];
  pauseRef: { current: boolean };
  resumeRef: { current: (() => void) | null };
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const sparksRef = useRef(sparkles);

  useEffect(() => {
    sparksRef.current = sparkles;
  }, [sparkles]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    const t0 = performance.now();
    let raf = 0;
    let stopped = false;

    const draw = (now: number) => {
      raf = 0;
      if (stopped || pauseRef.current || document.hidden) return;
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      // Same non-uniform stretch as the SVG's preserveAspectRatio="none".
      ctx.setTransform(w / W, 0, 0, h / H, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#fff';
      const elapsed = (now - t0) / 1000;
      const list = sparksRef.current;
      for (let i = 0; i < list.length; i++) {
        const sp = list[i];
        if (elapsed < sp.delay || sp.dur <= 0) continue;
        const progress = ((elapsed - sp.delay) % sp.dur) / sp.dur;
        const opacity = shimmerOpacity(sp.kind, progress);
        if (opacity < 0.015) continue;
        ctx.globalAlpha = opacity;
        ctx.beginPath();
        ctx.ellipse(sp.x, sp.y, sp.size, sp.size, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(draw);
    };

    const kick = () => {
      if (stopped || raf) return;
      raf = requestAnimationFrame(draw);
    };
    resumeRef.current = kick;
    kick();
    document.addEventListener('visibilitychange', kick);
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      if (resumeRef.current === kick) resumeRef.current = null;
      document.removeEventListener('visibilitychange', kick);
    };
  }, [pauseRef, resumeRef]);

  return (
    <canvas
      ref={ref}
      aria-hidden
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
      }}
    />
  );
}

const GeoSea = memo(function GeoSea({
  ratio,
  mesh,
  pauseRef,
  resumeRef,
}: {
  ratio: number;
  mesh: Triangle[];
  pauseRef: { current: boolean };
  resumeRef: { current: (() => void) | null };
}) {
  const waterLine = 1 - Math.min(ratio, 1.15) * 0.95;
  const isDrowned = ratio >= 0.95;
  const sparkles = useMemo(
    () => collectSparkles(mesh, waterLine, isDrowned),
    [mesh, waterLine, isDrowned],
  );

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        style={{ width: '100%', height: '100%', display: 'block' }}
      >
        {mesh.map((tri) => {
          const isSea = tri.depth > waterLine;
          const nearEdge = Math.abs(tri.depth - waterLine) < 0.06;

          let fill: string;
          if (isSea) {
            const d = Math.min(
              (tri.depth - waterLine) / Math.max(1 - waterLine, 0.01),
              1,
            );
            const h = 205 + tri.hueShift;
            const s = isDrowned ? 25 + d * 15 : 30 + d * 20;
            const l = isDrowned
              ? 72 + d * 8 + tri.lightShift
              : 78 - d * 12 + tri.lightShift;
            fill = `hsl(${h}, ${s}%, ${Math.max(60, Math.min(92, l))}%)`;
          } else {
            const d = Math.min(
              (waterLine - tri.depth) / Math.max(waterLine, 0.01),
              1,
            );
            const h = 275 + tri.hueShift * 0.4;
            const s = 18 + d * 8;
            const l = 88 + d * 4 + tri.lightShift * 0.3;
            fill = `hsl(${h}, ${s}%, ${Math.max(85, Math.min(96, l))}%)`;
          }

          return (
            <SeaPolygon
              key={tri.id}
              points={tri.points}
              fill={fill}
              stroke={
                nearEdge && !isDrowned
                  ? 'rgba(200,210,235,0.5)'
                  : isSea
                    ? 'rgba(190,215,240,0.15)'
                    : 'rgba(220,210,235,0.12)'
              }
              strokeWidth={nearEdge ? 1 : 0.4}
            />
          );
        })}
      </svg>
      <SparkleCanvas
        sparkles={sparkles}
        pauseRef={pauseRef}
        resumeRef={resumeRef}
      />
    </div>
  );
});

interface SettingsDraft {
  salary: string;
  savings: string;
  rent: string;
  spent: string;
}

function SettingsPage({
  finance,
  spentBaseline,
  onSave,
  onBack,
}: {
  finance: FinanceConfig;
  /** Today's spent value the main page is currently showing (Dexie sum or override). */
  spentBaseline: number;
  onSave: (
    finance: FinanceConfig,
    spentOverride: number | null,
  ) => void;
  onBack: () => void;
}) {
  const [vals, setVals] = useState<SettingsDraft>({
    salary: String(finance.salary),
    savings: String(finance.savings),
    rent: String(finance.rent),
    spent: String(spentBaseline),
  });
  const set = (k: keyof SettingsDraft, v: string) =>
    setVals((p) => ({ ...p, [k]: v }));

  const now = new Date();
  const daysInMonth = new Date(
    now.getFullYear(),
    now.getMonth() + 1,
    0,
  ).getDate();
  const salary = Math.max(0, Number(vals.salary) || 0);
  const savings = Math.max(0, Number(vals.savings) || 0);
  const rent = Math.max(0, Number(vals.rent) || 0);
  const pool = Math.max(0, salary - savings - rent);
  const daily = Math.round(pool / daysInMonth);

  const save = () => {
    const editedSpent = Math.max(0, Number(vals.spent) || 0);
    // Only persist as override if user actually moved it off baseline.
    const override =
      editedSpent === Math.round(spentBaseline) ? null : editedSpent;
    onSave({ salary, savings, rent }, override);
    onBack();
  };

  const serif = "'Cormorant Garamond',serif";
  const fields: Array<{ key: keyof SettingsDraft; label: string }> = [
    { key: 'salary', label: '工资' },
    { key: 'savings', label: '储蓄' },
    { key: 'rent', label: '房租' },
    { key: 'spent', label: '今日已花' },
  ];

  return (
    <div
      style={{
        width: '100%',
        minHeight: '100%',
        background: '#fbf9fd',
        fontFamily:
          "'Hiragino Sans','PingFang SC','Noto Sans SC',system-ui,sans-serif",
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <style>{`.min-input { border: none; outline: none; background: none; }`}</style>

      <div
        onClick={save}
        style={{
          padding: '16px 32px 0',
          paddingTop: 'calc(16px + env(safe-area-inset-top, 0px))',
          color: 'rgba(160,140,180,0.35)',
          fontSize: 16,
          cursor: 'pointer',
          fontWeight: 200,
          WebkitTapHighlightColor: 'transparent',
        }}
      >
        ‹
      </div>

      <div
        style={{
          flex: 1,
          padding: '48px 36px',
          display: 'flex',
          flexDirection: 'column',
          gap: 40,
        }}
      >
        {fields.map((f) => (
          <div key={f.key}>
            <div
              style={{
                fontSize: 10,
                letterSpacing: 3,
                color: 'rgba(140,120,170,0.35)',
                fontWeight: 300,
                marginBottom: 12,
              }}
            >
              {f.label}
            </div>
            <input
              type="number"
              className="min-input"
              value={vals[f.key]}
              onChange={(e) => set(f.key, e.target.value)}
              style={{
                width: '100%',
                fontSize: 36,
                fontWeight: 300,
                fontFamily: serif,
                color: 'rgba(80,60,110,0.7)',
                letterSpacing: -0.5,
                borderBottom: '1px solid rgba(200,185,220,0.15)',
                paddingBottom: 8,
              }}
            />
          </div>
        ))}
      </div>

      <div
        style={{
          padding: '28px 36px 60px',
          borderTop: '1px solid rgba(200,185,220,0.1)',
        }}
      >
        <div
          style={{
            fontSize: 10,
            letterSpacing: 3,
            color: 'rgba(140,120,170,0.3)',
            fontWeight: 300,
            marginBottom: 8,
          }}
        >
          每日配给
        </div>
        <div
          style={{
            fontSize: 32,
            fontWeight: 300,
            fontFamily: serif,
            color: 'rgba(80,60,110,0.65)',
          }}
        >
          {daily}
        </div>
        <div
          style={{
            fontSize: 10,
            color: 'rgba(140,120,170,0.25)',
            marginTop: 6,
            fontWeight: 300,
          }}
        >
          ({salary} − {savings} − {rent}) ÷ {daysInMonth}
        </div>
      </div>
    </div>
  );
}

export default function BillingPage() {
  const [page, setPage] = useState<'main' | 'settings'>('main');
  // Flipped a frame after settings opens, so the tap itself only mounts
  // the form. Cleared synchronously on the way back so the sea doesn't
  // blink out from under the closing form.
  const [seaHidden, setSeaHidden] = useState(false);
  const pauseSparkles = useRef(false);
  const resumeSparkles = useRef<(() => void) | null>(null);

  useEffect(() => {
    pauseSparkles.current = page === 'settings';
    if (page === 'main') {
      resumeSparkles.current?.();
      return;
    }
    const id = requestAnimationFrame(() => setSeaHidden(true));
    return () => cancelAnimationFrame(id);
  }, [page]);

  const [finance, setFinance] = useState<FinanceConfig>(loadFinance);
  const [override, setOverride] = useState<SpentOverride | null>(
    loadOverrideIfFresh,
  );

  // Dexie auto-sum: today's expense bills 总和.
  const dexieSpent = useLiveQuery(
    async () => {
      const now = new Date();
      const start = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
      ).getTime();
      const end = start + 24 * 3600 * 1000;
      const rows = await db.bills
        .where('createdAt')
        .between(start, end, true, false)
        .toArray();
      return rows
        .filter((b) => (b.kind ?? 'expense') === 'expense')
        .reduce((sum, b) => sum + b.amount, 0);
    },
    [],
    0,
  );

  // Manual override beats Dexie auto-sum, but only for today.
  const spent =
    override && override.date === todayStr() ? override.value : dexieSpent;

  const now = new Date();
  const daysInMonth = new Date(
    now.getFullYear(),
    now.getMonth() + 1,
    0,
  ).getDate();
  const pool = Math.max(0, finance.salary - finance.savings - finance.rent);
  const dailyBudget = Math.max(1, Math.round(pool / daysInMonth));

  const mesh = useMemo(() => buildMesh(42), []);
  const ratio = Math.min(spent / Math.max(dailyBudget, 1), 1.15);
  const remaining = Math.max(dailyBudget - spent, 0);
  const isDrowned = ratio >= 0.95;
  const isOver = spent > dailyBudget;

  function handleSave(
    nextFinance: FinanceConfig,
    nextOverride: number | null,
  ) {
    setFinance(nextFinance);
    localStorage.setItem(FIN_KEY, JSON.stringify(nextFinance));
    if (nextOverride === null) {
      setOverride(null);
      localStorage.removeItem(OVERRIDE_KEY);
    } else {
      const o: SpentOverride = { value: nextOverride, date: todayStr() };
      setOverride(o);
      localStorage.setItem(OVERRIDE_KEY, JSON.stringify(o));
    }
  }

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          overflow: 'hidden',
          background: isDrowned
            ? 'linear-gradient(180deg, #d0dff0 0%, #c0d5ea 100%)'
            : 'linear-gradient(180deg, #f5f0f8 0%, #efe8f4 100%)',
          transition: 'background 0.8s ease',
          fontFamily:
            "'Hiragino Sans','PingFang SC','Noto Sans SC',system-ui,sans-serif",
          visibility: seaHidden ? 'hidden' : 'visible',
          contain: 'layout paint',
        }}
      >
        <div style={{ position: 'absolute', inset: 0 }}>
          <GeoSea
            ratio={ratio}
            mesh={mesh}
            pauseRef={pauseSparkles}
            resumeRef={resumeSparkles}
          />
        </div>

        <div
          onClick={() => {
            // Stop the sparkle loop before React commits, so the tap
            // frame only has to mount the settings form.
            pauseSparkles.current = true;
            setPage('settings');
          }}
          style={{
            position: 'absolute',
            top: 'calc(48px + env(safe-area-inset-top, 0px))',
            right: 36,
            padding: '8px 12px',
            margin: '-8px -12px',
            fontSize: 42,
            fontWeight: 300,
            fontFamily: "'Cormorant Garamond',serif",
            letterSpacing: -0.5,
            lineHeight: 1,
            color: 'rgba(255,255,255,0.9)',
            textShadow: '0 1px 8px rgba(80,120,180,0.15)',
            cursor: 'pointer',
            userSelect: 'none',
            WebkitTapHighlightColor: 'transparent',
            touchAction: 'manipulation',
          }}
        >
          {isOver ? `−${spent - dailyBudget}` : remaining.toFixed(0)}
        </div>
      </div>

      {page === 'settings' && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 1,
            background: '#fbf9fd',
          }}
        >
          <SettingsPage
            finance={finance}
            spentBaseline={spent}
            onSave={handleSave}
            onBack={() => {
              pauseSparkles.current = false;
              setSeaHidden(false);
              setPage('main');
              resumeSparkles.current?.();
            }}
          />
        </div>
      )}
    </div>
  );
}
