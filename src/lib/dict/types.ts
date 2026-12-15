export type DictSource = 'mdx' | 'stardict' | 'mobi' | 'prc';

export function dictSourceLabel(source: DictSource | undefined): string {
  if (source === 'stardict') return 'StarDict';
  if (source === 'mobi') return 'MOBI';
  if (source === 'prc') return 'PRC';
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

export interface DictResources {
  encoding: string;
  keys: string[];
  offsets: Uint32Array;
  sizes: Uint32Array;
  blocks: RecordBlock[];
  /** MDD payload. Record offsets use the same compressed-block layout as MDX. */
  body: Blob;
}

export interface DictzipIndex {
  chunkLength: number;
  dataOffset: number;
  chunkSizes: Uint16Array;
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
   * MDX: the original file. StarDict: `.dict`, or a dictzip `.dict.dz` when
   * `dictzip` is set.
   */
  body: Blob;
  /** Set when `body` is dictzip and offsets are into the uncompressed stream. */
  dictzip?: DictzipIndex;
  /** Sibling `.mdd`, keyed by the file names definitions refer to. */
  resources?: DictResources;
  /** Sibling `.css`, already stripped of imports and script urls. */
  stylesheet?: string;
  /** Import warnings that should stay visible, such as a resource file skipped. */
  notes?: string[];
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
