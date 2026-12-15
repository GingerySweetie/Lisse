import JSZip from 'jszip';
import { gunzip } from './bytes.ts';
import { parseMdx } from './mdx.ts';
import { parseStarDict } from './stardict.ts';
import type { ParsedDict } from './types.ts';

export interface NamedBytes {
  name: string;
  data: Uint8Array;
}

function baseName(name: string): string {
  return (name.split(/[/\\]/).pop() ?? name).toLowerCase();
}

function stemOf(name: string): string {
  return baseName(name).replace(
    /\.(dict\.dz|dict\.gz|idx\.gz|mdx|zip|ifo|idx|dict)$/i,
    '',
  );
}

async function maybeGunzip(name: string, data: Uint8Array): Promise<Uint8Array> {
  const lower = name.toLowerCase();
  if (lower.endsWith('.gz') || lower.endsWith('.dz')) return gunzip(data);
  return data;
}

async function unzip(data: Uint8Array): Promise<NamedBytes[]> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    throw new Error('这个 zip 打不开');
  }
  const out: NamedBytes[] = [];
  for (const [path, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    out.push({
      name: path.split('/').pop() || path,
      data: new Uint8Array(await entry.async('arraybuffer')),
    });
  }
  if (out.length === 0) throw new Error('压缩包是空的');
  return out;
}

function titleFromName(name: string, parsed: ParsedDict): ParsedDict {
  if (parsed.title && parsed.title !== '未命名词典') return parsed;
  const stem = stemOf(name).trim();
  if (!stem) return parsed;
  return { ...parsed, title: stem };
}

/**
 * Accept one `.mdx`, a StarDict set (`.ifo` + `.idx` + `.dict`, gzip/dictzip
 * allowed), or a zip that contains either of those.
 */
export async function parseDictionaryParts(
  parts: NamedBytes[],
  depth = 0,
): Promise<ParsedDict> {
  if (parts.length === 0) throw new Error('没有选中词典文件');
  if (
    depth < 2 &&
    parts.length === 1 &&
    baseName(parts[0]!.name).endsWith('.zip')
  ) {
    return parseDictionaryParts(await unzip(parts[0]!.data), depth + 1);
  }

  const mdx = parts
    .filter((part) => baseName(part.name).endsWith('.mdx'))
    .sort((a, b) => b.data.length - a.data.length)[0];
  if (mdx) return titleFromName(mdx.name, await parseMdx(mdx.data));

  const groups = new Map<string, NamedBytes[]>();
  for (const part of parts) {
    const stem = stemOf(part.name);
    const list = groups.get(stem);
    if (list) list.push(part);
    else groups.set(stem, [part]);
  }
  for (const [stem, group] of groups) {
    const ifo = group.find((part) => baseName(part.name).endsWith('.ifo'));
    const idx = group.find((part) => {
      const name = baseName(part.name);
      return name.endsWith('.idx') || name.endsWith('.idx.gz');
    });
    const dict = group.find((part) => {
      const name = baseName(part.name);
      return (
        name.endsWith('.dict') ||
        name.endsWith('.dict.dz') ||
        name.endsWith('.dict.gz')
      );
    });
    if (!ifo || !idx || !dict) continue;
    const parsed = parseStarDict({
      ifo: new TextDecoder().decode(ifo.data),
      idx: await maybeGunzip(idx.name, idx.data),
      dict: await maybeGunzip(dict.name, dict.data),
      fallbackTitle: stem,
    });
    return titleFromName(ifo.name, parsed);
  }

  throw new Error(
    '认不出这本词典。可以导入 .mdx，或 StarDict 的 .ifo + .idx + .dict（也可以打成 zip，.idx.gz / .dict.dz 都行）。',
  );
}
