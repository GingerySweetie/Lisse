/** Shared binary helpers for dictionary containers. */

export function concatBytes(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const part of parts) n += part.length;
  const out = new Uint8Array(n);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function readU32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

/** Big-endian unsigned 64-bit, rejected once it leaves the safe integer range. */
export function readU64(bytes: Uint8Array, offset: number): number {
  const hi = readU32(bytes, offset);
  const lo = readU32(bytes, offset + 4);
  const value = hi * 0x100000000 + lo;
  if (!Number.isSafeInteger(value)) {
    throw new Error('这本词典太大了');
  }
  return value;
}

export function writeU32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  out[0] = (value >>> 24) & 0xff;
  out[1] = (value >>> 16) & 0xff;
  out[2] = (value >>> 8) & 0xff;
  out[3] = value & 0xff;
  return out;
}

export function writeU16(value: number): Uint8Array {
  return new Uint8Array([(value >> 8) & 0xff, value & 0xff]);
}

export function writeU64(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error('偏移超出可表示范围');
  }
  const hi = Math.floor(value / 0x100000000);
  const lo = value >>> 0;
  return concatBytes([writeU32(hi), writeU32(lo)]);
}

export function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < data.length; i++) {
    a = (a + data[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

export function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function utf16le(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out[i * 2] = code & 0xff;
    out[i * 2 + 1] = code >> 8;
  }
  return out;
}

/** A fresh ArrayBuffer so Blob accepts views that may sit on a shared buffer. */
export function copyArrayBuffer(data: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(data.byteLength);
  new Uint8Array(copy).set(data);
  return copy;
}

export async function inflateZlib(data: Uint8Array): Promise<Uint8Array> {
  try {
    const stream = new Blob([copyArrayBuffer(data)]).stream().pipeThrough(
      new DecompressionStream('deflate'),
    );
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    throw new Error('词块解压失败');
  }
}

export async function deflateZlib(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([copyArrayBuffer(data)]).stream().pipeThrough(
    new CompressionStream('deflate'),
  );
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function gunzip(data: Uint8Array): Promise<Uint8Array> {
  try {
    const stream = new Blob([copyArrayBuffer(data)]).stream().pipeThrough(
      new DecompressionStream('gzip'),
    );
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    throw new Error('gzip 解压失败');
  }
}

export function textDecoderLabel(encoding: string): string {
  const folded = encoding.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (folded === 'utf16' || folded === 'utf16le' || folded === 'unicode') {
    return 'utf-16le';
  }
  if (folded === 'utf16be') return 'utf-16be';
  if (folded === 'gbk' || folded === 'gb2312' || folded === 'gb18030') {
    return 'gbk';
  }
  if (folded === 'big5' || folded === 'big5hkscs') return 'big5';
  return 'utf-8';
}

export function decodeText(bytes: Uint8Array, encoding: string): string {
  try {
    return new TextDecoder(textDecoderLabel(encoding)).decode(bytes);
  } catch {
    throw new Error(`这个环境解不了 ${encoding} 编码`);
  }
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function stripTags(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export interface ByteSource {
  slice(start: number, end: number): Promise<Uint8Array>;
}

export function memorySource(bytes: Uint8Array): ByteSource {
  return {
    async slice(start: number, end: number) {
      return bytes.subarray(start, end);
    },
  };
}

export function blobSource(blob: Blob): ByteSource {
  return {
    async slice(start: number, end: number) {
      return readBlob(blob, start, end);
    },
  };
}

export async function readBlob(blob: Blob, start: number, end: number): Promise<Uint8Array> {
  const from = Math.max(0, Math.min(start, blob.size));
  const to = Math.max(from, Math.min(end, blob.size));
  return new Uint8Array(await blob.slice(from, to).arrayBuffer());
}

export async function gunzipBlob(blob: Blob): Promise<Blob> {
  try {
    const stream = blob.stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).blob();
  } catch {
    throw new Error('gzip 解压失败');
  }
}
