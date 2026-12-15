/**
 * LZO1X decompressor for older MDX key/record blocks.
 * Literal runs and match opcodes follow the public LZO1X stream layout.
 */

export function decompressLzo1x(src: Uint8Array): Uint8Array {
  if (src.length === 0) return new Uint8Array();
  const out: number[] = [];
  let ip = 0;

  const read = (): number => {
    if (ip >= src.length) throw new Error('LZO 数据不完整');
    return src[ip++];
  };
  const copyLit = (len: number) => {
    if (len < 0 || ip + len > src.length) throw new Error('LZO 数据不完整');
    for (let i = 0; i < len; i++) out.push(src[ip++]);
  };
  const copyFrom = (len: number, distance: number) => {
    if (distance < 1 || distance > out.length) throw new Error('LZO 回看越界');
    for (let i = 0; i < len; i++) out.push(out[out.length - distance]);
  };
  const readLength = (base: number): number => {
    let extra = 0;
    while (ip < src.length && src[ip] === 0) {
      extra += 255;
      ip++;
    }
    return base + extra + read();
  };
  const trail = (): number => src[ip - 2] & 3;

  let mode: 'top' | 'after-literals' | 'match' = 'top';
  let opcode = 0;

  const first = read();
  if (first > 17) {
    const literals = first - 17;
    copyLit(literals);
    if (literals < 4) {
      opcode = read();
      mode = 'match';
    } else {
      mode = 'after-literals';
    }
  } else {
    ip -= 1;
  }

  outer: for (;;) {
    if (mode === 'top') {
      opcode = read();
      if (opcode >= 16) {
        mode = 'match';
      } else {
        let count = opcode;
        if (count === 0) count = readLength(15);
        copyLit(count + 3);
        mode = 'after-literals';
      }
    }

    if (mode === 'after-literals') {
      opcode = read();
      if (opcode < 16) {
        const distance = 1 + 0x800 + (opcode >> 2) + (read() << 2);
        copyFrom(3, distance);
        const extra = trail();
        if (extra === 0) {
          mode = 'top';
          continue;
        }
        copyLit(extra);
        opcode = read();
      }
    }

    for (;;) {
      if (opcode >= 64) {
        const length = (opcode >> 5) + 1;
        const distance = 1 + ((opcode >> 2) & 7) + (read() << 3);
        copyFrom(length, distance);
      } else if (opcode >= 32) {
        let length = opcode & 31;
        if (length === 0) length = readLength(31);
        const lo = read();
        const hi = read();
        copyFrom(length + 2, 1 + (lo >> 2) + (hi << 6));
      } else if (opcode >= 16) {
        let length = opcode & 7;
        let distance = (opcode & 8) << 11;
        if (length === 0) length = readLength(7);
        const lo = read();
        const hi = read();
        distance += (lo >> 2) + (hi << 6);
        if (distance === 0) break outer;
        copyFrom(length + 2, distance + 0x4000);
      } else {
        copyFrom(2, 1 + (opcode >> 2) + (read() << 2));
      }
      const extra = trail();
      if (extra === 0) {
        mode = 'top';
        break;
      }
      copyLit(extra);
      opcode = read();
    }
  }

  return Uint8Array.from(out);
}
