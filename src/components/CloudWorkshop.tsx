import { useEffect, useState } from 'react'
import { parseRepoInput } from '../lib/workshop/github'

type Ticket = {number:number;title:string;state:string;pull_request?:unknown}
export default function CloudWorkshop({token,repository}:{token:string;repository:string}) {
  const parsed = parseRepoInput(repository)
  const repo = parsed ? parsed.owner+'/'+parsed.repo : ''
  const valid = /^[\w-]+\/[\w.-]+$/.test(repo) && !repo.endsWith('/..') && !repo.endsWith('/.')
  const url = 'https://github.com/'+repo
  const [draft,setDraft] = useState('')
  const [items,setItems] = useState<Ticket[]>([])
  const [status,setStatus] = useState('')
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const [refresh,setRefresh] = useState(0)
  const [selected,select] = useState(0)
  async function api(path:string, body?:object) {
    const response = await fetch('https://api.github.com/repos/'+repo+path,{
      method:body?'POST':'GET', headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      redirect:'error',cache:'no-store',body:body?JSON.stringify(body):undefined
    })
    if (!response.ok) throw new Error('GitHub HTTP '+response.status+'，请检查权限和云端工作流是否已合入')
    return response.json()
  }
  useEffect(()=>{
    if (!valid || !token) return
    let closed=false
    async function update() {
      try {
        const rows:Ticket[]=await api('/issues?state=all&creator='+parsed!.owner+'&per_page=50')
        const tickets=rows.filter(t=>!t.pull_request && t.title.startsWith('[CoCu] '))
        const id=selected || tickets[0]?.number
        if (closed) return
        setItems(tickets)
        if (!id) return
        const comments:{body:string;user:{login:string}}[]=await api('/issues/'+id+'/comments?per_page=100')
        if (!closed) setStatus(comments.filter(c=>c.user.login==='github-actions[bot]').pop()?.body || '已登记，等待工作流回报。长时间无响应请查看 Actions。')
      } catch(e) { if(!closed) setError(e instanceof Error?e.message:'读取失败') }
    }
    void update()
    const timer=setInterval(()=>{ if(!document.hidden) void update() },30000)
    return ()=>{closed=true; clearInterval(timer)}
  },[repo,token,selected,refresh])
  async function send() {
    if (busy || !valid || !token || !draft.trim()) return
    setBusy(true);setError('')
    let sending=false
    try {
      const info=await api('')
      if (!info.has_issues) throw new Error('仓库尚未启用 Issues')
      await api('/contents/.github/workflows/workshop-cloud.yml')
      if (!info.private && !window.confirm('任务将公开发布在 '+repo+' 的 GitHub Issue 中，确认发送？')) return
      sending=true
      const task=draft.trim()
      const issue:Ticket=await api('/issues',{title:'[CoCu] '+task.replace(/\s+/g,' ').slice(0,65),body:task})
      setDraft('');select(issue.number);setStatus('已登记 #'+issue.number+'，等待云端接单');setRefresh(v=>v+1)
    } catch(e) { setError(sending?'发送结果未确认，请先查看 Issues，避免重复派活。':e instanceof Error?e.message:'连接失败') }
    finally { setBusy(false) }
  }
  const id=selected || items[0]?.number
  return <section className="workshop-card space-y-3 text-sm">
    <h3 className="font-medium">Cursor 云端施工 · Codex 复核</h3>
    <p>{valid?repo:'尚未选择仓库'} · 仅使用已推送的代码，本机暂存不会上传。</p>
    {(!token || !valid) && <p>请返回本机配置 GitHub 仓库和 Token。</p>}
    <textarea className="w-full rounded-xl border p-3" placeholder="写下目标和验收要求…" rows={5} maxLength={8000} value={draft} disabled={busy} onChange={e=>setDraft(e.target.value)}/>
    <p className="text-xs">任务会写入 GitHub Issue。最多自动返工 3 次，可能产生服务费用。不要填写密钥或隐私。</p>
    <button className="btn-primary w-full" disabled={busy || !valid || !token || !draft.trim()} onClick={()=>void send()}>{busy?'登记中…':'发送到云端'}</button>
    {error && <p role="alert">{error}</p>}
    {items.length>0 && <select className="w-full rounded border p-2" aria-label="云端任务" value={id} onChange={e=>{select(Number(e.target.value));setStatus('读取中…')}}>
      {items.map(t=><option key={t.number} value={t.number}>#{t.number} {t.title.slice(7)}</option>)}
    </select>}
    {id && <p role="status">{status}</p>}
    {valid && <div className="flex flex-wrap gap-3 text-xs">
      <button onClick={()=>{setError('');setRefresh(v=>v+1)}}>刷新</button>
      <a href={url+'/issues/'+(id||'')} target="_blank" rel="noreferrer">任务记录与停止 ↗</a>
      <a href={url+'/actions/workflows/workshop-cloud.yml'} target="_blank" rel="noreferrer">Actions ↗</a>
      <a href={url+'/blob/HEAD/docs/workshop-cloud.md'} target="_blank" rel="noreferrer">首次配置 ↗</a>
    </div>}
  </section>
}
