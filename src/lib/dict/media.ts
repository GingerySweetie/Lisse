/** Local picture and sound names inside an MDX definition or an MDD key. */

const WRAPPER = /^(?:sound|audio|media|file):\/\//i;

export function resourceKeyVariants(raw: string): string[] {
  let text = raw.trim();
  text = text.replace(WRAPPER, '');
  try {
    text = decodeURIComponent(text);
  } catch {
    // Keep the raw name when it isn't valid percent-encoding.
  }
  text = text.replace(/\\/g, '/').replace(/^\/+/, '');
  const base = text.split('/').filter(Boolean).pop() ?? text;
  const folded = new Set<string>();
  for (const item of [text, base]) {
    const norm = item.trim().toLowerCase();
    if (norm) folded.add(norm);
  }
  return [...folded];
}

const LOCAL_REF = /\b(?:src|href)\s*=\s*(["'])([^"']+)\1/gi;

export function localMediaRefs(html: string): string[] {
  const refs: string[] = [];
  for (const match of html.matchAll(LOCAL_REF)) {
    const value = match[2] ?? '';
    if (!value || /^(?:https?:|data:|blob:|entry:|bword:|#)/i.test(value)) continue;
    refs.push(value);
  }
  return refs;
}

export function playableMime(name: string): string | null {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  switch (ext) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'bmp':
      return 'image/bmp';
    case 'svg':
      return 'image/svg+xml';
    case 'mp3':
      return 'audio/mpeg';
    case 'wav':
      return 'audio/wav';
    case 'ogg':
    case 'oga':
      return 'audio/ogg';
    case 'm4a':
      return 'audio/mp4';
    case 'aac':
      return 'audio/aac';
    default:
      return null;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function embedLocalMedia(
  html: string,
  lookup: (ref: string) => Promise<Blob | null>,
): Promise<{ html: string; urls: string[] }> {
  const urls: string[] = [];
  let next = html;
  for (const ref of [...new Set(localMediaRefs(html))]) {
    const blob = await lookup(ref);
    if (!blob) continue;
    const mime = playableMime(ref) || playableMime(blob.type) || blob.type;
    if (!mime.startsWith('image/') && !mime.startsWith('audio/')) continue;
    const typed = blob.type === mime ? blob : new Blob([blob], { type: mime });
    const url = URL.createObjectURL(typed);
    urls.push(url);
    const pattern = new RegExp(
      `(\\b(?:src|href)\\s*=\\s*(["']))${escapeRegExp(ref)}\\2`,
      'gi',
    );
    next = next.replace(pattern, `$1${url}$2`);
    if (mime.startsWith('audio/') && /^(?:sound|audio|media):\/\//i.test(ref)) {
      next += `<audio controls src="${url}"></audio>`;
    }
  }
  return { html: next, urls };
}
