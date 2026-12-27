import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import ChatGptAuth from '../lib/native/chatgpt-auth';
import type { RelayLine } from '../lib/workshop/bridge';

type Status = {
  running?: boolean; lines?: RelayLine[]; agent?: string; tokens?: number; pr?: string;
  quota?: { primary?: number; secondary?: number; at: number };
};
type Launch = { repo: string; token: string; key: string; model: string; cursorModel: string; task: string };
const service = ChatGptAuth as unknown as {
  workshopStatus(): Promise<Status>;
  startWorkshop(args: Launch): Promise<void>;
  workshopNote(args: {text: string}): Promise<void>;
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

export default function BackgroundWorkshop({config, ready, foreground, onBusy}: {
  config: Omit<Launch,'task'>; ready:boolean; foreground:boolean; onBusy:(running:boolean)=>void;
}) {
  const [status,setStatus] = useState<Status>({});
  const [draft,setDraft] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const native = Capacitor.getPlatform() === 'android';
  useEffect(() => {
    if (!native) return;
    let closed = false;
    const refresh = async () => {
      try {
        const next = await service.workshopStatus();
        if (!closed) { setStatus(next); onBusy(!!next.running); }
      } catch { if (!closed) setError('后台服务不可用，请更新 APK'); }
    };
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 3000);
    return () => { closed = true; clearInterval(timer); };
  }, [native,onBusy]);
  async function send(stop = false) {
    setBusy(true);
    setError('');
    try {
      if (stop) await service.stopWorkshop();
      else if (status.running) await service.workshopNote({text:draft.trim()});
      else {
        if (!ready || !config.repo || !config.model || !config.token || !config.key)
          throw new Error('请连接 Cursor 官方直连，填写 GitHub Token、仓库及订阅模型');
        await service.startWorkshop({...config,task:draft.trim()});
      }
      if (!stop) setDraft('');
      const next = await service.workshopStatus();
      setStatus(next);
      onBusy(!!next.running);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  return <section className="space-y-3 rounded-xl border border-slate-200 p-3 text-xs">
    <div className="grid grid-cols-2 gap-3">
      <Meter name="Codex" url="https://chatgpt.com/settings/usage" reading={status.quota?.primary} at={status.quota?.at}/>
      <Meter name="Cursor" url="https://cursor.com/settings" />
      {status.quota?.secondary != null && <Meter name="Codex 第二窗口" url="https://chatgpt.com/settings/usage" reading={status.quota.secondary} at={status.quota.at}/>}
    </div>
    <p>点名称核对官方用量。手填值仅保存在本机，不随账号或周期自动重置。</p>
    {native && <>
      <strong className="block">后台接力 · {status.running ? '运行中' : '独立新任务'}</strong>
      <p>使用 ChatGPT 订阅与 Cursor 官方直连。最多 3 轮、3 小时，手动合并。可锁屏或离开工房，系统终止进程后不会重发。记录仅在本次进程内保留。</p>
      {!!status.lines?.length && <div role="log" className="max-h-72 space-y-2 overflow-y-auto">
        {status.lines.map((line,i) => <div className="rounded-lg bg-white/70 p-2" key={i}><strong>{line.who === 'Codex' ? 'Codex → Cursor' : line.who === 'Cursor' ? 'Cursor → Codex' : line.who}</strong>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{line.text}</p></div>)}
      </div>}
      <div className="flex flex-wrap gap-2">
        {status.agent && <a className="underline" href={'https://cursor.com/agents/'+status.agent} target="_blank" rel="noopener noreferrer">Cursor 任务 ↗</a>}
        {status.pr && <a className="underline" href={status.pr} target="_blank" rel="noopener noreferrer">查看 PR ↗</a>}
        {status.tokens != null && <span>此任务累计 {status.tokens.toLocaleString()} tokens</span>}
      </div>
      <textarea className="w-full rounded-lg border p-2 text-sm" rows={2} maxLength={4000}
        placeholder={status.running ? '补充要求，下一次交接生效' : '让他们在后台做什么？'} value={draft} onChange={e=>setDraft(e.target.value)} />
      <button type="button" className="btn-primary" disabled={busy || foreground || !draft.trim()} onClick={()=>void send()}>
        {status.running ? '插一句' : '启动后台接力'}</button>
      {status.running && <button type="button" className="btn-secondary" disabled={busy} onClick={()=>void send(true)}>停止接力（云任务继续）</button>}
      {error && <p role="alert">{error}</p>}
    </>}
  </section>;
}
