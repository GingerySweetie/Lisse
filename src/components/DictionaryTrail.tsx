import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronLeft } from 'lucide-react';
import './DictionaryTrail.css';
import { db } from '../db';

interface Star { id: number; x: number; y: number }
interface Trail { stars: Star[]; edges: [number, number][] }

export function recordLookup(book: string, from: number | null, to: number) {
  const key = 'dictionary-trail:' + book;
  return db.transaction('rw', db.kv, async () => {
    const row = await db.kv.get(key);
    const trail: Trail = (row?.value as Trail | undefined) ?? { stars: [], edges: [] };
    const parent = trail.stars.find(s => s.id === from);
    if (!trail.stars.some(s => s.id === to)) {
      const x = parent ? parent.x + 1 : 0;
      const direction = x % 2 ? -1 : 1;
      const branching = trail.edges.some(([a]) => a === from);
      const step = branching ? -direction : direction;
      let y = parent ? parent.y + step : 0;
      while (trail.stars.some(s => s.x === x && s.y === y)) y += 2 * step;
      trail.stars.push({ id: to, x, y });
    }
    if (parent && parent.id !== to && !trail.edges.some(([a,b]) => a === parent.id && b === to)) trail.edges.push([parent.id,to]);
    await db.kv.put({key, value: trail});
  });
}

export default function DictionaryTrail({book, words, current, back, open, title, children}: {
  title: string; children: ReactNode; book: string; words: string[]; current: number; back: () => void; open: (id: number) => void;
}) {
  const data = useLiveQuery(async () => (await db.kv.get('dictionary-trail:' + book))?.value as Trail | undefined, [book]);
  const [selected, select] = useState<number | null>(null);
  const [sheet, setSheet] = useState(false);
  const last = useRef({ id: -1, time: 0 });
  const currentButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { currentButton.current?.scrollIntoView({block:'center', inline:'center'}); }, [data,current,sheet]);
  const stars = data?.stars ?? [];
  const low = stars.reduce((min,s) => Math.min(min,s.y),0);
  const points = new Map(stars.map(s => [s.id,{x:80+s.x*128,y:80+(s.y-low)*56}]));
  const width = 190 + stars.reduce((max,s) => Math.max(max,s.x),0)*128;
  const height = 160 + (stars.reduce((max,s) => Math.max(max,s.y),0)-low)*56;
  return <div className="dict-star-sea relative flex h-full min-h-0 flex-col">
    <button aria-label={sheet ? '收起释义' : '返回词典'} className="absolute left-2 z-10 p-3 text-[#86516c]" style={{top:'env(safe-area-inset-top,0px)'}} onClick={() => sheet ? setSheet(false) : back()}><ChevronLeft size={20}/></button>
    <div className="relative min-h-0 flex-1 overflow-auto overscroll-contain">
      <div className="flex min-h-full w-max min-w-full items-center">
        <div className="relative" style={{width,height}}>
          <svg aria-hidden="true" className="pointer-events-none absolute" width={width} height={height}>
            {data?.edges.map(([a,b]) => {
              const p=points.get(a), q=points.get(b);
              return p && q && <line key={a+':'+b} x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke="#b7799a" strokeWidth="1"/>;
            })}
          </svg>
          {stars.map(s => {
            const p=points.get(s.id)!;
            return <button key={s.id} ref={s.id===current ? currentButton : undefined} aria-label={words[s.id]} className="absolute grid h-11 w-11 touch-manipulation place-items-center" style={{left:p.x-22,top:p.y-22}}
              onClick={event => {
                const time=performance.now();
                if (last.current.id===s.id && (time-last.current.time<420 || event.detail===0)) { select(s.id); open(s.id); setSheet(true); }
                else select(s.id);
                last.current={id:s.id,time};
              }}>
              <span className="h-1.5 w-1.5 rounded-full bg-[#985478]" style={{boxShadow:selected===s.id?'0 0 0 6px #cc88aa33':undefined}}/>
              {selected===s.id && <span className="pointer-events-none absolute top-8 whitespace-nowrap font-serif text-sm text-[#693a53]">{words[s.id]}</span>}
            </button>;
          })}
        </div>
      </div>
    </div>
    {sheet && <section aria-label="词条释义" className="relative flex h-1/2 shrink-0 flex-col rounded-t-3xl border-t border-pink-200 bg-[#fff9fc] px-5 pt-3 shadow-sm">
      <header className="flex items-center justify-between gap-3">
        <div className="min-w-0"><div className="truncate text-xs text-ink-500">{title}</div>
          <h2 className="truncate font-serif text-lg text-ink-900">{words[current]}</h2></div>
        <button className="p-2 text-sm text-ink-500" onClick={() => setSheet(false)}>收起</button>
      </header>
      <div key={current} className="min-h-0 flex-1 overflow-y-auto overscroll-contain pt-2" style={{paddingBottom:'max(1rem, env(safe-area-inset-bottom))'}}>{children}</div>
    </section>}
  </div>;
}
