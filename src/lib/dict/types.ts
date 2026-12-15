export type DictSource = 'mdx' | 'stardict' | 'mobi';

export function dictSourceLabel(source: DictSource | undefined): string {
  if (source === 'stardict') return 'StarDict';
  if (source === 'mobi') return 'MOBI';
  return 'MDX';
}
export type DictTextFormat = 'html' | 'text';

export interface RecordBlock {
  /** Absolute offset of the compressed block inside `body`. */
  fileOffset: number;
  compSize: number;
  decompSize: number;
  /** Start of this block in the concatenated decompressed record stream. */
  decompStart: number;
}

export interface ParsedDict {
  source: DictSource;
  title: string;
  description: string;
  encoding: string;
  textFormat: DictTextFormat;
  /** StarDict sametypesequence, when the source is a StarDict. */
  sameType?: string;
  keys: string[];
  offsets: Uint32Array;
  sizes: Uint32Array;
  /** Empty for StarDict, where offsets point straight into `body`. */
  blocks: RecordBlock[];
  /**
   * Bytes definitions are sliced from.
   * MDX: the original file. StarDict: the decompressed `.dict` payload.
   */
  body: Uint8Array;
}

export interface ThicknessBand {
  label: string;
  /** First entry index in dictionary order. */
  start: number;
  count: number;
  /** Tooltip when the label is a range rather than a prefix. */
  title?: string;
  children: ThicknessBand[];
}

export interface DictNav {
  keys: string[];
  folds: string[];
  /** Entry indexes sorted by folded headword, for lookup. */
  order: number[];
  bands: ThicknessBand[];
}

export interface DictEntryView {
  index: number;
  headword: string;
  body: string;
  kind: 'html' | 'text';
}
