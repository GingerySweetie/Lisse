import { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import ChatGptAuth from '../lib/native/chatgpt-auth';
import { batchCommit, createBranch } from '../lib/workshop/github';

type Status = {
  requestStart?:number; processing?:string;
  approvalId?:string; roomId?:string; phase?:string; waiting?:boolean; pausing?:boolean; approved?:boolean;
  rooms?:{id:string; repo:string; title:string}[];
  tasks?:{owner:string; title:string; status:'todo'|'doing'|'done'}[];
  codexCalls?:number; grokCalls?:number; editor?:string; direct?:string;
  running?: boolean; lines?: {who:string; text:string; at?:number}[]; grok?:boolean; repo?:string; baseSha?:string;
  changes?: {path:string;before:string;after:string}[]; staged?: {path:string;content:string}[]; agent?: string; tokens?: number; pr?: string;
  quota?: { primary?: number; secondary?: number; at: number };
};
type Launch = { grok:boolean; repo: string; token: string; key: string; model: string; cursorModel: string; task: string };
const service = ChatGptAuth as unknown as {
  workshopStatus(): Promise<Status>;
  startWorkshop(args: Launch & {roomId?:string}): Promise<void>;
  workshopControl(args:{op:string; roomId:string}): Promise<void>;
  workshopNote(args: {text: string; roomId?:string}): Promise<void>;
  stopWorkshop(): Promise<void>;
};

function Meter({name, url, reading, at}: {name:string; url:string; reading?:number; at?:number}) {
  const id = 'workshop:manual:' + name;
  const [record, setRecord] = useState(() => localStorage.getItem(id) ?? '');
  const [raw, time] = record.split('|');
  const auto = reading != null && (at ?? 0) > Number(time || 0);
  const value = auto ? reading : raw ? Number(raw) : undefined;
  const stamp = auto ? at : Number(time);
  return <div className="min-w-0 space-y-1">
    <div className="flex justify-between gap-1"><a className="underline" href={url} target="_blank" rel="noopener noreferrer">{name} ↗</a>
      <span>{value == null ? '未知' : '余 ' + Math.round(value) + '%'}</span></div>
    <div className="h-1.5 overflow-hidden rounded-full bg-slate-200">
      {value != null && <div className="h-full rounded-full bg-teal-600" style={{width:value + '%'}} />}</div>
    <div className="text-[11px]">{stamp ? (auto ? '响应读数 ' : '手动记录 ') + new Date(stamp).toLocaleString() : '未返回套餐余量'}</div>
    <input type="number" min="0" max="100" step="any" className="w-full rounded border p-1" placeholder="手填剩余 %" aria-label={name + ' 剩余百分比'}
      value={auto ? '' : raw} onChange={e => {
        const v = e.target.value;
        if (v && (+v < 0 || +v > 100)) return;
        const next = v ? v + '|' + Date.now() : '';
        localStorage.setItem(id,next);
        setRecord(next);
      }} />
  </div>;
}

export default function BackgroundWorkshop({config, ready, foreground, onBusy, notificationRoom}: {
  notificationRoom?: string;
  config: Omit<Launch,'task'>; ready:boolean; foreground:boolean; onBusy:(running:boolean)=>void;
}) {
  const [notificationsOff,setNotificationsOff] = useState(false);
  const [loaded,setLoaded] = useState(false);
  const [status,setStatus] = useState<Status>({});
  const [draft,setDraft] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [commit, setCommit] = useState('');
  const other = !!status.grok !== config.grok;
  useEffect(() => {
    setCommit(status.approvalId ? localStorage.getItem('workshop-commit:' + status.approvalId) ?? '' : '');
  }, [status.approvalId]);
  const feed = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [to,setTo] = useState('');
  const room = config.grok && !other ? status.roomId : undefined;
  const hasRoom = !!room;
  const wrongRepo = hasRoom && config.repo !== status.repo;
  const canResume = hasRoom && !status.running && !status.waiting && !status.approved;
  const version = useRef(0);
  useEffect(() => {
    if (stick.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [status.lines?.length,room]);
  async function control(op:string, id = room ?? '') {
    if (op === 'delete' && !window.confirm('删除本机项目记录和暂存修改？已提交的分支不受影响。')) return;
    setBusy(true);
    setError('');
    version.current++;
    try {
      await service.workshopControl({op, roomId:id});
      const next = await service.workshopStatus();
      setStatus(next);
      onBusy(!!next.running);
      if (op !== 'pause') { setDraft(''); setTo(''); setCommit(''); stick.current = true; }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { version.current++; setBusy(false); }
  }
  const peer = config.grok ? 'Grok' : 'Cursor';
  async function submit() {
    if (!status.approved || !status.staged?.length || !status.baseSha || status.repo !== config.repo || !ready || other || status.running) return;
    setBusy(true);
    setError('');
    try {
      const [owner,repo] = config.repo.split('/');
      const cfg = {owner,repo,token:config.token};
      const branch = 'workshop-grok-' + Date.now().toString(36);
      await createBranch(cfg,branch,status.baseSha);
      const result = await batchCommit(cfg,status.staged,'Codex + Grok workshop changes',branch);
      setCommit(result.url);
      if (status.approvalId) localStorage.setItem('workshop-commit:' + status.approvalId,result.url);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  const native = Capacitor.getPlatform() === 'android';
  useEffect(() => {
    if (!native) return;
    let closed = false;
    let target = config.grok ? notificationRoom : undefined;
    let refreshing = false;
    const refresh = async () => {
      if (refreshing || closed) return;
      refreshing = true;
      try {
        const request = version.current;
        let next = await service.workshopStatus();
        if (closed) return;
        if (target && next.roomId !== target) {
          if (!next.running && next.rooms?.some(r => r.id === target)) {
            await service.workshopControl({op:'open',roomId:target});
            next = await service.workshopStatus();
          } else setError(next.running ? '另一个项目正在运行，结束后可切换项目' : '通知对应的项目已不在本机');
        }
        target = undefined;
        if (!closed && request === version.current) { setLoaded(true); setStatus(next); onBusy(!!next.running); }
      } catch { if (!closed) setError('后台服务不可用，请更新 APK'); }
      finally { refreshing = false; }
    };
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 3000);
    return () => { closed = true; clearInterval(timer); };
  }, [native,onBusy,notificationRoom,config.grok]);
  async function send(stop = false) {
    setBusy(true);
    setError('');
    try {
      version.current++;
      const text = draft.trim() && to && config.grok ? '@' + to + ' ' + draft.trim() : draft.trim();
      if (stop) await service.stopWorkshop();
      else if (status.running) await service.workshopNote({text,roomId:room});
      else {
        if (!ready || !config.repo || !config.model || !config.token || !config.key)
          throw new Error(config.grok ? '请连接 Grok 与 GitHub，选择 Grok 模型并填写 Codex 订阅模型' : '请连接 Cursor 官方直连，填写 GitHub Token、仓库及订阅模型');
        if (!config.grok && !status.roomId && status.staged?.length && !commit && !window.confirm('启动新任务将替换暂存修改，继续吗？')) return;
        setCommit('');
        if (config.grok && native) {
          try {
            const { LocalNotifications } = await import('@capacitor/local-notifications');
            const { display } = await LocalNotifications.checkPermissions();
            const permission = display.startsWith('prompt') ? (await LocalNotifications.requestPermissions()).display : display;
            setNotificationsOff(permission !== 'granted');
          } catch { setNotificationsOff(true); }
        }
        await service.startWorkshop({...config,roomId:room,task:text});
      }
      if (!stop) { setDraft(''); setTo(''); stick.current = true; }
      const next = await service.workshopStatus();
      setStatus(next);
      onBusy(!!next.running);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { version.current++; setBusy(false); }
  }
  return <section className="space-y-3 rounded-xl border border-slate-200 p-3 text-xs">
    <details><summary className="cursor-pointer py-1">订阅额度 · Codex / {peer}</summary>
    <div className="grid grid-cols-2 gap-3">
      <Meter name="Codex" url="https://chatgpt.com/settings/usage" reading={status.quota?.primary} at={status.quota?.at}/>
      <Meter key={peer} name={peer} url={config.grok ? "https://grok.com/dashboard/usage" : "https://cursor.com/settings"} />
      {status.quota?.secondary != null && <Meter name="Codex 第二窗口" url="https://chatgpt.com/settings/usage" reading={status.quota.secondary} at={status.quota.at}/>}
    </div>
    <p>点名称核对官方用量。手填值仅保存在本机，不随账号或周期自动重置。</p></details>
    {native && <>
      {other && status.running ? <p>另一组接力正在运行，请切回 Codex ↔ {status.grok ? 'Grok' : 'Cursor'}。</p> : <>
      {config.grok && <div className="flex min-w-0 items-center gap-2">
        <select aria-label="切换项目" className="min-w-0 flex-1 rounded-lg bg-white/70 p-2 text-sm" value={room ?? ''}
          disabled={!loaded || busy || status.running} onChange={e=>void control(e.target.value ? 'open' : 'new',e.target.value)}>
          <option value="">新项目</option>
          {status.rooms?.map(r=><option key={r.id} value={r.id}>{r.repo} · {r.title}</option>)}
        </select>
        <button className="btn-secondary" disabled={!loaded || busy || status.running} onClick={()=>void control('new')}>新建</button>
        {hasRoom && !status.running && <button disabled={busy} className="p-2 text-rose-700" onClick={()=>void control('delete')}>删除</button>}
      </div>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-sm">Codex · {peer} · 我</strong>
        <span aria-live="polite">{hasRoom ? status.phase : status.running ? '运行中' : '等待任务'}</span>
      </div>
      {notificationsOff && <p role="alert" className="text-amber-800">通知权限未开启或无法确认，可能收不到结果。请在系统设置中允许紫藤通知。</p>}
      {config.grok && !status.running && !status.approved && <p className="text-ink-500">自动接力到复核通过，最长 3 小时。按实际调用消耗额度，可能产生额外费用。</p>}
      {hasRoom && status.running && status.requestStart && <p role="status" className="text-ink-600">
        {status.processing} 本轮已等待 {Math.max(0,Math.floor((Date.now()-status.requestStart)/1000))} 秒 · 请求次数 Codex {status.codexCalls ?? 0} · Grok {status.grokCalls ?? 0}
      </p>}
      {hasRoom && !status.running && /中断|未完成|达到上限/.test(status.phase ?? '') && <p role="alert" className="text-amber-800">
        已停止，保留 {status.staged?.length ?? 0} 个暂存文件。可直接继续，或点名并填写接手要求。
      </p>}
      {config.grok && <details className="text-ink-500"><summary>后台运行与调用上限</summary>看到后台接力通知后可离开工房或锁屏。允许通知可收到结果提醒。重复读取时自动展开已读源码。连续 8 轮无新文件或修改时换人接手，再无进展 4 轮才暂停。需要你决定、服务报错或达到 3 小时也会通知。项目保存在本机，重启后手动继续。复核通过后才能提交。</details>}
      {!config.grok && <p>Cursor 后台接力最多 3 轮、3 小时。记录仅在当前进程保留。</p>}
      {wrongRepo && <p role="alert">请先连接项目仓库 {status.repo}，再继续。</p>}
      {config.grok && !hasRoom && <p className="rounded-xl bg-white/60 p-3 text-sm leading-relaxed">写下目标，看到后台运行后就可以离开。需要你回复或复核完成时会通知你。</p>}
      {!other && !!status.lines?.length && <div ref={feed} role="log" aria-label="项目群聊"
        onScroll={e=>{const el=e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64;}}
        className="max-h-[49dvh] min-h-28 space-y-3 overflow-y-auto py-2">
        {status.lines.map((line,i) => line.who === '工房'
          ? <p key={i} className="text-center text-ink-500">{line.text}</p>
          : <article key={i} className={'max-w-[93%] rounded-2xl px-3 py-2 ' +
            (line.who==='我' ? 'ml-auto rounded-tr-sm bg-teal-100/60' :
             line.who==='Codex' ? 'rounded-tl-sm bg-white/80' : 'rounded-tl-sm bg-sky-100/60')}>
              <div className="mb-1 flex items-center justify-between gap-2">
                <strong>{line.who}</strong>
                {line.at && <time className="text-[10px] opacity-60">{new Date(line.at).toLocaleString([], {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</time>}
              </div>
              <p className="whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]">{line.text}</p>
            </article>)}
      </div>}
      {hasRoom && <details className="rounded-xl border border-slate-200 p-2">
        <summary>任务清单　{status.tasks?.filter(t=>t.status==='done').length ?? 0} / {status.tasks?.length ?? 0}　·　暂存 {status.staged?.length ?? 0} 个文件</summary>
        <p className="mt-2">本次请求　Codex {status.codexCalls ?? 0}　Grok {status.grokCalls ?? 0}</p>
        {status.tasks?.map((t,i)=><div key={i} className="mt-2 flex items-start gap-2">
          <span className="shrink-0">{({todo:'待办',doing:'进行中',done:'已完成'})[t.status]}</span>
          <span className="flex-1 break-words">{t.title}</span><strong>{t.owner}</strong>
        </div>)}
        {status.editor && <p className="mt-2">上次修改 · {status.editor}</p>}
      </details>}
      {!other && <div className="flex flex-wrap gap-2">
        {status.agent && <a className="underline" href={'https://cursor.com/agents/'+status.agent} target="_blank" rel="noopener noreferrer">Cursor 任务 ↗</a>}
        {status.pr && <a className="underline" href={status.pr} target="_blank" rel="noopener noreferrer">查看 PR ↗</a>}
        {status.tokens ? <span>{peer} 已记录 {status.tokens.toLocaleString()} tokens</span> : <span>{peer} 用量暂无读数</span>}
      </div>}
      {!other && config.grok && !status.running && !!status.staged?.length && <>
        <p>{status.repo} · {status.baseSha?.slice(0,8)} · 仅静态复核，未执行测试</p>
        {status.changes?.map(c => <details key={c.path} className="break-words">
          <summary>{c.path}</summary>
          <pre className="whitespace-pre-wrap bg-red-50 p-2">{c.before}</pre>
          <pre className="whitespace-pre-wrap bg-green-50 p-2">{c.after}</pre>
        </details>)}
        {!status.approved ? <p>暂存内容还需另一位成员复核。</p> : commit ? <a className="underline" href={commit} target="_blank" rel="noopener noreferrer">查看提交 ↗</a> :
          <button type="button" disabled={busy || !ready || status.repo !== config.repo} className="btn-secondary" onClick={()=>void submit()}>确认提交到新分支</button>}
      </>}
      {config.grok && <div className="flex flex-wrap items-center gap-2">
        {['','Codex','Grok'].map(name => <button type="button" key={name} aria-pressed={to===name}
          onClick={()=>setTo(name)} className={'rounded-full px-3 py-1.5 ' + (to===name ? 'bg-slate-700 text-white' : 'bg-slate-100 text-slate-700')}>
          {name ? '@'+name : '全体'}</button>)}
        {hasRoom && status.direct && <span>下一位 · {status.direct}</span>}
      </div>}
      <textarea className="w-full rounded-xl border border-slate-200 bg-white/75 p-3 text-sm" rows={2} maxLength={3990}
        aria-label="项目消息" placeholder={status.running ? '补充要求，下次交接生效…' : hasRoom ? '继续讨论或调整分工…' : '给他们一个目标…'}
        value={draft} onChange={e=>setDraft(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary" disabled={!loaded || busy || foreground || !!wrongRepo || (!draft.trim() && !canResume)}
          onClick={()=>void send()}>{status.running ? '发送' : hasRoom ? '继续项目' : config.grok ? '发送并后台运行' : '启动后台接力'}</button>
        {hasRoom && status.running && <button className="btn-secondary" disabled={busy || status.pausing} onClick={()=>void control('pause')}>{status.pausing ? '暂停中' : '暂停'}</button>}
        {status.running && <button type="button" className="btn-secondary" disabled={busy} onClick={()=>void send(true)}>{config.grok ? "停止" : "停止接力（云任务继续）"}</button>}
      </div>
      </>}
      {error && <p role="alert">{error}</p>}
    </>}
  </section>;
}
