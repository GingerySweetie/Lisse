/**
 * console.x.ai keys (prefix `xai-`) are Grok API credentials.
 * Cloud Agents rejects them. The browser can call api.x.ai directly
 * (CORS *), then the existing workshop tool loop edits the GitHub repo.
 */

import type { Endpoint } from '../../types';
import { normalizeCursorApiKey } from './cursor-api.ts';

export const XAI_API_BASE = 'https://api.x.ai/v1';

const PREFERRED_MODELS = ['grok-4.7', 'grok-4.5', 'grok-4', 'grok-3', 'grok-code'];

export function isXaiApiKey(raw: string): boolean {
  return normalizeCursorApiKey(raw).startsWith('xai-');
}

/** Prefer a current text model. Exact names win over dated snapshots. */
export function pickXaiModel(ids: string[]): string {
  for (const name of PREFERRED_MODELS) {
    const exact = ids.find((id) => id === name);
    if (exact) return exact;
  }
  for (const name of PREFERRED_MODELS) {
    const prefix = ids.find((id) => id.startsWith(`${name}-`) || id.startsWith(name));
    if (prefix) return prefix;
  }
  const grok = ids.find((id) => id.toLowerCase().includes('grok'));
  return grok ?? ids[0] ?? 'grok-4.7';
}

export async function listXaiModels(apiKey: string): Promise<string[]> {
  const key = normalizeCursorApiKey(apiKey);
  let res: Response;
  try {
    res = await fetch(`${XAI_API_BASE}/models`, {
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
      },
    });
  } catch {
    throw new Error('连不上 api.x.ai。检查网络后再试。');
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let message = text.slice(0, 180);
    try {
      const body = JSON.parse(text) as {
        error?: string | { message?: string };
        message?: string;
      };
      if (typeof body.error === 'string') message = body.error;
      else if (body.error && typeof body.error === 'object' && body.error.message) {
        message = body.error.message;
      } else if (body.message) message = body.message;
    } catch {
      // keep the raw slice
    }
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new Error(
        `Grok 没认这把 Key（${message || res.status}）。到 console.x.ai 新建一把，创建时整段复制。`,
      );
    }
    throw new Error(`api.x.ai 返回 ${res.status}${message ? `：${message}` : ''}`);
  }

  const data = (await res.json()) as { data?: Array<{ id?: string }> };
  const ids = (data.data ?? [])
    .map((m) => m.id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  if (ids.length === 0) {
    throw new Error('这把 Key 能登录，但 api.x.ai 没有返回可用模型。');
  }
  return ids;
}

export function xaiWorkshopEndpoint(apiKey: string, models: string[]): Endpoint {
  const now = Date.now();
  return {
    id: 'workshop-xai',
    name: 'Grok',
    baseUrl: XAI_API_BASE,
    apiKey: normalizeCursorApiKey(apiKey),
    format: 'openai',
    chatModels: models,
    embeddingModels: [],
    authStyle: 'bearer',
    createdAt: now,
    updatedAt: now,
  };
}
