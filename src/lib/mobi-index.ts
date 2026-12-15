import { readU32 } from './dict/bytes.ts';

/**
 * Kindle dictionary headwords live in the orthographic INDX, not always in
 * `<idx:entry>` tags. Kindlegen strips those tags and records each headword's
 * byte offset into the decompressed text.
 */

export interface IndexHit {
  keys: string[];
  start: number;
  end: number;
}

type TagSpec = { tag: number; values: number; mask: number; end: number };

export async function readMobiDictionaryIndex(
  get: (index: number) => Promise<Uint8Array>,
  recordCount: number,
  orthIndex: number,
  inflIndex?: number,
): Promise<IndexHit[]> {
  if (orthIndex <= 0 || orthIndex >= recordCount) return [];
  const meta = await get(orthIndex);
  if (ascii(meta, 0, 4) !== 'INDX' || meta.length < 0x20) return [];
  const headerLength = readU32(meta, 4);
  const indexRecords = readU32(meta, 0x18);
  if (indexRecords <= 0 || orthIndex + indexRecords >= recordCount) return [];
  const decodeHeadword = headwordDecoder(meta);
  const tagx = readTagx(meta, headerLength);
  if (!tagx) return [];
  const inflections = await loadInflections(get, recordCount, inflIndex);
  const raw: { keys: string[]; start: number; end: number }[] = [];
  for (let recordIndex = orthIndex + 1; recordIndex <= orthIndex + indexRecords; recordIndex++) {
    const record = await get(recordIndex);
    for (const entry of readIndexRecord(record, tagx, decodeHeadword)) {
      const keys = [entry.label];
      if (inflections && entry.groups.length > 0) {
        for (const form of inflect(entry.label, entry.groups, inflections)) {
          if (form && form !== entry.label) keys.push(form);
        }
      }
      raw.push({
        keys,
        start: entry.start,
        end: entry.length > 0 ? entry.start + entry.length : 0,
      });
    }
  }
  raw.sort((a, b) => a.start - b.start);
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!entry || entry.end > entry.start) continue;
    let next = i + 1;
    while (next < raw.length && (raw[next]?.start ?? 0) <= entry.start) next += 1;
    entry.end = raw[next]?.start ?? entry.start + 8192;
  }
  return mergeHits(raw.filter((entry) => entry.end > entry.start));
}

interface Tagx {
  controlBytes: number;
  tags: TagSpec[];
}

interface OrthEntry {
  label: string;
  start: number;
  length: number;
  groups: number[];
}

interface InflectionSet {
  controlBytes: number;
  tags: TagSpec[];
  entries: Uint8Array;
  names: Uint8Array;
  idxt: number;
  count: number;
}

function readTagx(record: Uint8Array, start: number): Tagx | null {
  if (start < 0 || start + 12 > record.length || ascii(record, start, 4) !== 'TAGX') return null;
  const length = readU32(record, start + 4);
  const controlBytes = readU32(record, start + 8);
  if (controlBytes <= 0 || controlBytes > 8 || length < 12) return null;
  const tags: TagSpec[] = [];
  const end = Math.min(record.length, start + length);
  for (let i = start + 12; i + 4 <= end; i += 4) {
    tags.push({
      tag: record[i] ?? 0,
      values: record[i + 1] ?? 0,
      mask: record[i + 2] ?? 0,
      end: record[i + 3] ?? 0,
    });
  }
  return tags.length > 0 ? { controlBytes, tags } : null;
}

function readIndexRecord(record: Uint8Array, tagx: Tagx, decodeHeadword: (bytes: Uint8Array) => string): OrthEntry[] {
  if (ascii(record, 0, 4) !== 'INDX' || record.length < 0x1c) return [];
  const idxt = readU32(record, 0x14);
  const count = readU32(record, 0x18);
  if (count <= 0 || idxt + 4 + count * 2 > record.length) return [];
  if (ascii(record, idxt, 4) !== 'IDXT') return [];
  const offsets: number[] = [];
  for (let i = 0; i < count; i++) offsets.push(readU16(record, idxt + 4 + i * 2));
  offsets.push(idxt);
  const out: OrthEntry[] = [];
  for (let i = 0; i < count; i++) {
    const start = offsets[i] ?? 0;
    const end = offsets[i + 1] ?? record.length;
    if (start >= end || start >= record.length) continue;
    const labelLength = record[start] ?? 0;
    if (labelLength === 0 || start + 1 + labelLength >= end) continue;
    const label = decodeHeadword(record.subarray(start + 1, start + 1 + labelLength));
    if (!label) continue;
    const tags = tagMap(tagx, record, start + 1 + labelLength, end);
    const pos = tags.get(0x01)?.[0];
    const length = tags.get(0x02)?.[0] ?? 0;
    if (pos === undefined) continue;
    out.push({ label, start: pos, length, groups: tags.get(0x2a) ?? [] });
  }
  return out;
}

function tagMap(tagx: Tagx, data: Uint8Array, start: number, end: number): Map<number, number[]> {
  const map = new Map<number, number[]>();
  let controlIndex = 0;
  let cursor = start + tagx.controlBytes;
  if (cursor > end) return map;
  const pending: { tag: number; count: number | null; bytes: number | null; per: number }[] = [];
  for (const spec of tagx.tags) {
    if (spec.end === 0x01) {
      controlIndex += 1;
      continue;
    }
    if (start + controlIndex >= data.length) break;
    let value = (data[start + controlIndex] ?? 0) & spec.mask;
    if (value === 0) continue;
    if (value === spec.mask) {
      if (countSetBits(spec.mask) > 1) {
        const read = readVarint(data, cursor);
        if (!read) break;
        cursor = read.next;
        pending.push({ tag: spec.tag, count: null, bytes: read.value, per: spec.values });
      } else {
        pending.push({ tag: spec.tag, count: 1, bytes: null, per: spec.values });
      }
    } else {
      let mask = spec.mask;
      while ((mask & 0x01) === 0 && mask !== 0) {
        mask >>= 1;
        value >>= 1;
      }
      pending.push({ tag: spec.tag, count: value, bytes: null, per: spec.values });
    }
  }
  for (const item of pending) {
    const values: number[] = [];
    if (item.count !== null) {
      const total = item.count * Math.max(0, item.per);
      for (let n = 0; n < total; n++) {
        const read = readVarint(data, cursor);
        if (!read) break;
        cursor = read.next;
        values.push(read.value);
      }
    } else if (item.bytes !== null) {
      const stop = cursor + item.bytes;
      while (cursor < stop) {
        const read = readVarint(data, cursor);
        if (!read || read.next > stop + 4) break;
        cursor = read.next;
        values.push(read.value);
      }
    }
    if (values.length > 0) map.set(item.tag, values);
  }
  return map;
}

async function loadInflections(
  get: (index: number) => Promise<Uint8Array>,
  recordCount: number,
  inflIndex: number | undefined,
): Promise<InflectionSet | null> {
  if (inflIndex === undefined || inflIndex <= 0 || inflIndex >= recordCount) return null;
  const meta = await get(inflIndex);
  if (ascii(meta, 0, 4) !== 'INDX' || meta.length < 0x20) return null;
  const records = readU32(meta, 0x18);
  if (records !== 1 || inflIndex + 2 >= recordCount) return null;
  const tagx = readTagx(meta, readU32(meta, 4));
  if (!tagx) return null;
  const entries = await get(inflIndex + 1);
  const names = await get(inflIndex + 2);
  if (names.length === 0 || ascii(entries, 0, 4) !== 'INDX') return null;
  const idxt = readU32(entries, 0x14);
  const count = readU32(entries, 0x18);
  if (count <= 0 || idxt + 4 + count * 2 > entries.length) return null;
  return { controlBytes: tagx.controlBytes, tags: tagx.tags, entries, names, idxt, count };
}

function inflect(label: string, groups: number[], set: InflectionSet): string[] {
  const forms: string[] = [];
  for (const group of groups) {
    const entry = indexEntry(set.entries, set.idxt, set.count, group);
    if (!entry || set.entries[entry.start] !== 0) continue;
    const tags = tagMap(
      { controlBytes: set.controlBytes, tags: set.tags },
      set.entries,
      entry.start + 1,
      entry.end,
    );
    const rules = tags.get(0x05) ?? [];
    const formsAt = tags.get(0x1a) ?? [];
    const total = Math.min(rules.length, formsAt.length);
    for (let i = 0; i < total; i++) {
      const ruleIndex = formsAt[i];
      if (ruleIndex === undefined) continue;
      const ruleEntry = indexEntry(set.entries, set.idxt, set.count, ruleIndex);
      if (!ruleEntry) continue;
      const ruleLength = set.entries[ruleEntry.start] ?? 0;
      const ruleStart = ruleEntry.start + 1;
      const ruleEnd = ruleStart + ruleLength;
      if (ruleEnd > set.entries.length) continue;
      const form = applyInflection(label, set.entries.subarray(ruleStart, ruleEnd));
      if (form) forms.push(form);
    }
  }
  return forms;
}

function indexEntry(
  record: Uint8Array,
  idxt: number,
  count: number,
  index: number,
): { start: number; end: number } | null {
  if (index < 0 || index >= count) return null;
  const start = readU16(record, idxt + 4 + index * 2);
  const end = index + 1 < count ? readU16(record, idxt + 4 + (index + 1) * 2) : idxt;
  if (start >= end || end > record.length) return null;
  return { start, end };
}

/** Kindle inflection bytecode. Suffix bytes are applied from the end backward. */
export function applyInflection(word: string, rule: Uint8Array): string | null {
  const bytes = [...utf8(word)];
  let mode = -1;
  let position = bytes.length;
  for (const byte of rule) {
    if (byte >= 0x0a && byte <= 0x13) {
      if (mode !== 0x02 && mode !== 0x03) {
        mode = 0x02;
        position = bytes.length;
      }
      position -= byte - 0x0a;
      continue;
    }
    if (byte > 0x13) {
      if (mode < 0 || position < 0) return null;
      if (mode === 0x01) {
        bytes.splice(position, 0, byte);
        position += 1;
      } else if (mode === 0x02) {
        bytes.splice(position, 0, byte);
      } else if (mode === 0x03 || mode === 0x04) {
        position = mode === 0x03 ? position - 1 : position;
        const deleted = bytes.splice(position, 1)[0];
        if (deleted !== byte) return null;
      } else {
        return null;
      }
      continue;
    }
    if (byte === 0x01 || byte === 0x04) {
      if (mode !== 0x01 && mode !== 0x04) position = 0;
      mode = byte;
    } else if (byte === 0x02 || byte === 0x03) {
      if (mode !== 0x02 && mode !== 0x03) position = bytes.length;
      mode = byte;
    } else {
      return null;
    }
  }
  return decodeLabel(Uint8Array.from(bytes), 'utf-8');
}

function mergeHits(hits: IndexHit[]): IndexHit[] {
  const grouped = new Map<string, IndexHit>();
  const order: string[] = [];
  for (const hit of hits) {
    const end = Math.min(hit.end, hit.start + 512 * 1024);
    const id = `${hit.start}:${end}`;
    const existing = grouped.get(id);
    if (!existing) {
      grouped.set(id, { keys: [...hit.keys], start: hit.start, end });
      order.push(id);
      continue;
    }
    for (const key of hit.keys) {
      if (!existing.keys.includes(key)) existing.keys.push(key);
    }
  }
  return order
    .map((id) => grouped.get(id))
    .filter((hit): hit is IndexHit => hit !== undefined)
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

function readVarint(data: Uint8Array, offset: number): { value: number; next: number } | null {
  let value = 0;
  let consumed = 0;
  while (offset + consumed < data.length && consumed < 5) {
    const v = data[offset + consumed] ?? 0;
    consumed += 1;
    value = (value << 7) | (v & 0x7f);
    if (v & 0x80) return { value, next: offset + consumed };
  }
  return null;
}

function countSetBits(value: number): number {
  let count = 0;
  let bits = value & 0xff;
  while (bits) {
    count += bits & 1;
    bits >>= 1;
  }
  return count;
}

function headwordDecoder(meta: Uint8Array): (bytes: Uint8Array) => string {
  const code = readU32(meta, 0x1c);
  if (code !== 65002) {
    const encoding = indexEncoding(code);
    return (bytes) => decodeLabel(bytes, encoding);
  }
  // These INDX labels are big-endian ordinals into the second ORDT table.
  if (meta.length < 0xb4) throw new Error('Kindle 词头缺少 ORDT 表头');
  const count = readU32(meta, 0xa8);
  const table = readU32(meta, 0xb0);
  if (!count || table + 4 + count * 2 > meta.length || ascii(meta, table, 4) !== 'ORDT') {
    throw new Error('Kindle 词头的 ORDT 字符表不完整');
  }
  return (bytes) => {
    if (bytes.length % 2) throw new Error('Kindle 词头的字符编号不完整');
    let label = '';
    for (let i = 0; i < bytes.length; i += 2) {
      const ordinal = readU16(bytes, i);
      const unit = ordinal < count ? readU16(meta, table + 4 + ordinal * 2) : ordinal;
      label += String.fromCharCode(unit);
    }
    return label.trim();
  };
}

function indexEncoding(code: number): string {
  if (code === 1252) return 'windows-1252';
  if (code === 1200) return 'utf-16le';
  if (code === 1201) return 'utf-16be';
  return 'utf-8';
}

function decodeLabel(bytes: Uint8Array, encoding: string): string {
  try {
    return new TextDecoder(encoding).decode(bytes).replace(/\0/g, '').replace(/\s+/g, ' ').trim();
  } catch {
    return '';
  }
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function readU16(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[offset + i] ?? 0);
  return out;
}
