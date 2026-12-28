import type { AppSettings } from '../../types.ts';
import { wantsDeepRecall } from './need.ts';

export function memoryTokenBudget(
  settings: Pick<AppSettings, 'memoryBudgetMode' | 'memoryMaxInjectTokens'>,
  query: string,
): number {
  if (settings.memoryMaxInjectTokens && settings.memoryMaxInjectTokens > 0) {
    return settings.memoryMaxInjectTokens;
  }
  if (wantsDeepRecall(query)) return 4000;
  const mode = settings.memoryBudgetMode ?? 'balanced';
  if (mode === 'light') return 800;
  if (mode === 'deep') return 3200;
  return 1800;
}
