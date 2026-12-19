import type { Attachment } from '../../types';

const SUPPORTED_EXT_RE =
  /\.(pdf|txt|md|markdown|csv|tsv|json|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|rs|go|java|c|cc|cpp|h|hpp|rb|php|swift|kt|sql|ya?ml|toml|ini|log|rtf|sh|doc|docx|dot|odt|ppt|pptx|xls|xlsx|xla|xlb|xlc|xlm|xlt|xlw|iif)$/i;

const SUPPORTED_MIME_RE =
  /^(application\/pdf|application\/msword|application\/rtf|text\/|application\/(json|xml|javascript|rtf|csv|ms-excel|vnd\.ms-excel|vnd\.ms-powerpoint|vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation)|vnd\.oasis\.opendocument\.text))/i;

const TEXT_MIME_RE =
  /^(text\/|application\/(json|xml|javascript|x-javascript|typescript|x-yaml|yaml|toml|sql|rtf|x-sh|x-httpd-php))/i;

const TEXT_EXT_RE =
  /\.(txt|md|markdown|csv|tsv|json|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|rs|go|java|c|cc|cpp|h|hpp|rb|php|swift|kt|kts|sql|ya?ml|toml|ini|log|rtf|sh|bash|zsh|env|conf|cfg|gitignore|dockerignore|editorconfig)$/i;

function isTextLikeAttachment(a: Attachment): boolean {
  if (a.kind === 'image') return false;
  if (a.mimeType === 'application/pdf') return false;
  if (TEXT_MIME_RE.test(a.mimeType)) return true;
  if (a.filename && TEXT_EXT_RE.test(a.filename)) return true;
  if (
    (!a.mimeType || a.mimeType === 'application/octet-stream') &&
    a.filename &&
    TEXT_EXT_RE.test(a.filename)
  ) {
    return true;
  }
  return false;
}

export function decodeSubscriptionAttachmentText(a: Attachment): string | null {
  if (!isTextLikeAttachment(a)) return null;
  try {
    const binary = atob(a.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

export function isSubscriptionAttachmentSupported(a: Attachment): boolean {
  if (a.kind === 'image') return true;
  if (a.mimeType.startsWith('audio/') || a.mimeType.startsWith('video/')) {
    return false;
  }
  if (SUPPORTED_MIME_RE.test(a.mimeType)) return true;
  if (a.filename && SUPPORTED_EXT_RE.test(a.filename)) return true;
  return isTextLikeAttachment(a);
}

export function subscriptionAttachmentError(
  attachments: Attachment[] | undefined,
): string | null {
  if (!attachments || attachments.length === 0) return null;
  const blocked = attachments.filter((a) => !isSubscriptionAttachmentSupported(a));
  if (blocked.length === 0) return null;
  const names = blocked
    .map((a) => a.filename || a.mimeType || '未命名附件')
    .join('、');
  return `ChatGPT 订阅暂不支持这些附件：${names}。请改用图片、PDF、文本或常见文档，或切回原有 API。`;
}

export function toSubscriptionFilePart(a: Attachment): Record<string, unknown> {
  return {
    type: 'input_file',
    filename: a.filename || 'attachment',
    file_data: `data:${a.mimeType || 'application/octet-stream'};base64,${a.data}`,
  };
}
