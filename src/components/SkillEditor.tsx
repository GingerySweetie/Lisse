import { useRef, type Dispatch, type SetStateAction } from 'react';
import { newId } from '../lib/id';
import {
  applyImportedSkillMarkdown,
  type PersonaSkill,
} from '../lib/skills';

export default function SkillEditor({ items, change }: {
  items: PersonaSkill[];
  change: Dispatch<SetStateAction<PersonaSkill[]>>;
}) {
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const field = 'w-full min-w-0 rounded-lg border border-lavender-200 bg-white p-2 text-sm';
  const button = 'rounded-lg border border-lavender-200 px-3 py-2 text-xs';
  function patch(id: string | undefined, index: number, values: Partial<PersonaSkill>) {
    change(prev => prev.map((item, i) => {
      const match = id ? item.id === id : i === index;
      return match ? { ...item, ...values } : item;
    }));
  }
  return (
    <details className="rounded-xl border border-lavender-200 p-3">
      <summary className="cursor-pointer">Skills · {items.filter(s => s.enabled).length} 项启用</summary>
      <p className="my-2 text-xs leading-relaxed text-ink-500">
        仅此人格。匹配当前及前两条用户消息，关键词用逗号分隔，留空仅手动。手动时首行输入 /skill 名称，下一行写消息。按优先级从高到低最多载入 3 项，正文合计约 6000 字符，放不下的整项跳过。命中后正文会发送给聊天模型，请先检查导入内容。保存人格后生效。
      </p>
      {items.map((s, i) => (
        <div key={s.id ?? i} className="mb-3 flex flex-col gap-2 border-t border-lavender-100 pt-3">
          <div className="flex items-center gap-2">
            <input className={field} aria-label="Skill 名称" maxLength={48} value={s.name}
              placeholder="名称" onChange={e => patch(s.id, i, {name:e.target.value})} />
            <label className="flex shrink-0 items-center gap-1 text-xs">
              <input type="checkbox" checked={s.enabled} onChange={e => patch(s.id, i, {enabled:e.target.checked})}/>启用
            </label>
          </div>
          <input className={field} aria-label="触发关键词" placeholder="触发关键词（可选）" maxLength={500}
            value={s.keywords} onChange={e => patch(s.id, i, {keywords:e.target.value})}/>
          <textarea className={field} aria-label="Markdown 正文" rows={6} maxLength={4000}
            placeholder="Markdown 正文" value={s.markdown} onChange={e => patch(s.id, i, {markdown:e.target.value})}/>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <label>优先级 {s.priority} <input type="range" min={0} max={10} value={s.priority}
              onChange={e => patch(s.id, i, {priority:Number(e.target.value)})}/></label>
            <button type="button" className={button} onClick={() => {
              if (confirm('移除此 Skill？')) {
                change(prev => prev.filter((item, j) => s.id ? item.id !== s.id : j !== i));
              }
            }}>移除</button>
          </div>
          <label className="text-xs">导入 Markdown（替换正文并停用）
            <input className="mt-1 block w-full text-xs" type="file"
              accept=".md,.markdown,text/markdown,text/x-markdown,text/plain"
              onChange={async e => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                const targetId = s.id;
                if (!targetId) return;
                if (file.size > 16000) return alert('文件过大，请精简到 4000 字符以内');
                try {
                  const markdown = await file.text();
                  if (!markdown.trim() || markdown.length > 4000) return alert('正文须为 1–4000 字符');
                  const latest = itemsRef.current.find(item => item.id === targetId);
                  if (!latest) return;
                  if (latest.markdown && !confirm('替换已有正文？')) return;
                  change(prev => applyImportedSkillMarkdown(prev, targetId, markdown, file.name) ?? prev);
                } catch { alert('读取失败，请检查文件或粘贴正文'); }
              }}/>
          </label>
        </div>
      ))}
      <button type="button" className={button} onClick={() => change(prev => [...prev,
        {id: newId(), name:'', markdown:'', enabled:false, keywords:'', priority:5}
      ])}>＋ 添加 Skill</button>
    </details>
  );
}
