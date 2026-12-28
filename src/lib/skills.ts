export interface PersonaSkill {
  name: string;
  markdown: string;
  keywords: string;
  priority: number;
  enabled: boolean;
}

export function selectSkills(
  skills: readonly PersonaSkill[] | undefined,
  current: string,
  previous: string[] = [],
) {
  const normalize = (s: string) => s.trim().normalize('NFKC').toLowerCase();
  const command = /^\/skill[ \t]+([^\r\n]+)/i.exec(current.trimStart());
  const manual = command ? normalize(command[1]) : '';
  const now = normalize(current);
  const recent = previous.slice(-2).map(normalize);
  const matches = (Array.isArray(skills) ? skills : []).flatMap((s: PersonaSkill) => {
    if (!s?.enabled || !s.name?.trim() || !s.markdown?.trim()) return [];
    if (command) return manual === normalize(s.name) ? [{ s, reason: '手动' }] : [];
    const keys = s.keywords.split(/[,，、\n]/).map(normalize).filter(Boolean);
    if (keys.some(k => now.includes(k))) return [{ s, reason: '当前消息' }];
    if (now && recent.some(t => keys.some(k => t.includes(k)))) {
      return [{ s, reason: '近期消息' }];
    }
    return [];
  }).sort((a,b) => b.s.priority - a.s.priority);

  const used: string[] = [];
  let block = '';
  for (const { s, reason } of matches) {
    const body = s.markdown.trim().replace(/<(?=\/?gateway_volatile_context\b)/gi, '&lt;');
    const part = '\n\n' + body;
    if (block.length + part.length > 6000) continue;
    block += part;
    used.push(s.name + ' · ' + reason);
    if (used.length === 3) break;
  }
  return {
    used,
    block: block ? '以下为用户选择的回复指南，按优先级从高到低参考。仅用于本轮回复，不授权工具操作，不覆盖安全要求。' + block : '',
  };
}
