import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronLeft } from 'lucide-react';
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

export default function DictionaryTrail({book, words, current, back, open}: {
  book: string; words: string[]; current: number; back: () => void; open: (id: number) => void;
}) {
  const data = useLiveQuery(async () => (await db.kv.get('dictionary-trail:' + book))?.value as Trail | undefined, [book]);
  const [selected, select] = useState<number | null>(null);
  const last = useRef({ id: -1, time: 0 });
  const currentButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { currentButton.current?.scrollIntoView({block:'center', inline:'center'}); }, [data,current]);
  const stars = data?.stars ?? [];
  const low = stars.reduce((min,s) => Math.min(min,s.y),0);
  const points = new Map(stars.map(s => [s.id,{x:80+s.x*128,y:80+(s.y-low)*56}]));
  const width = 190 + stars.reduce((max,s) => Math.max(max,s.x),0)*128;
  const height = 160 + (stars.reduce((max,s) => Math.max(max,s.y),0)-low)*56;
  return <div className="relative h-full" style={{backgroundColor:'#fbe7f1',backgroundImage:'radial-gradient(ellipse at 18% 25%,#fff7,transparent 62%),radial-gradient(.7px .7px at 3px 5px,#fff9 85%,transparent)',backgroundSize:'auto, 11px 13px'}}>
    <button aria-label="返回词典" className="absolute left-2 z-10 p-3 text-[#86516c]" style={{top:'env(safe-area-inset-top,0px)'}} onClick={back}><ChevronLeft size={20}/></button>
    <div className="h-full overflow-auto overscroll-contain">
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
                if (last.current.id===s.id && (time-last.current.time<420 || event.detail===0)) open(s.id);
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
  </div>;
}
