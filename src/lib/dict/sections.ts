import { buildNav, significantPrefix } from './bands.ts';
import type { OpenDictionary } from './record.ts';

function sectionOf(title: string): '序' | '正文' | '附录' {
  if (/^(?:前言|序言|编者序|使用说明|出版说明)(?:$|[｜|：:])/.test(title) || /^(?:Preface|Foreword|How to use (?:this|the) dictionary)(?:$|\s*[|｜:：])/.test(title)) return '序';
  if (/^(?:vocabulary building|grammar(?: guide| notes?)?|synonyms|word family|word origin|language bank|wordfinder|appendix|语法说明|附录)\s*[｜|:：]/i.test(title) || /^(?:语法说明|附录|Grammar Guide|Grammar Notes|Appendix)$/.test(title)) return '附录';
  return '正文';
}

// This OALD9 conversion indexes its reference volume before its numbered
// headwords. Match both ends of that layout so other editions keep their order.
function oaldReferenceEnd(keys: string[]): number {
  if (keys[0] !== 'More About | gender' || keys[1] !== 'More About | lawyers') return 0;
  const end = keys.indexOf('Reduplicative words') + 1;
  return end > 0 && keys[end] === '007' && keys[end + 1] === '1040 form' ? end : 0;
}

export function dictionarySections(source: OpenDictionary) {
  const groups: Record<'序' | '正文' | '附录', number[]> = { 序: [], 正文: [], 附录: [] };
  const referenceEnd = oaldReferenceEnd(source.keys);
  source.keys.forEach((key, index) => {
    const heading = key.trim();
    groups[index < referenceEnd ? '附录' : sectionOf(heading)].push(index);
  });
  return Object.entries(groups).filter(([, ids]) => ids.length).map(([name, ids]) => {
    if (name === '正文') {
      const prefixById = new Map(ids.map(id => [id, significantPrefix(source.keys[id] ?? '', 2)] as const));
      ids.sort((a, b) => {
        const left = prefixById.get(a) ?? '';
        const right = prefixById.get(b) ?? '';
        return left < right ? -1 : left > right ? 1 : (source.folds[a] ?? '').localeCompare(source.folds[b] ?? '');
      });
    }
    const view = { ...source, ...buildNav(ids.map(i => source.keys[i] ?? '')),
      offsets: Uint32Array.from(ids, i => source.offsets[i] ?? 0),
      sizes: Uint32Array.from(ids, i => source.sizes[i] ?? 0) };
    return { name, ids, positions: new Map(ids.map((id, i) => [id, i] as const)), view };
  });
}
