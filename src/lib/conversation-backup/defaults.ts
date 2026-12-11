import type { ConversationBackupSettings } from '../../types';
import {
  clampFormat,
  clampHour,
  clampScope,
  clampWeekday,
} from './schedule.ts';

export const DEFAULT_CONVERSATION_BACKUP: ConversationBackupSettings = {
  /** Off until a folder is chosen — writing files should be opt-in. */
  enabled: false,
  /** Sunday. */
  weekday: 0,
  /** Local hour on/after weekday when this week's file is written. */
  writeHour: 9,
  /** One re-importable JSON bundle. */
  format: 'json',
  scope: 'tree',
};

export const WEEKDAY_LABELS = [
  '周日',
  '周一',
  '周二',
  '周三',
  '周四',
  '周五',
  '周六',
] as const;

/** First scheduler tick after app mount, same cadence as the diaries. */
export const FIRST_CHECK_MS = 2 * 60 * 1000;
export const TICK_MS = 10 * 60 * 1000;

export function mergeConversationBackupCfg(
  partial?: Partial<ConversationBackupSettings> | null,
): ConversationBackupSettings {
  return {
    enabled: partial?.enabled ?? DEFAULT_CONVERSATION_BACKUP.enabled,
    weekday: clampWeekday(partial?.weekday ?? DEFAULT_CONVERSATION_BACKUP.weekday),
    writeHour: clampHour(partial?.writeHour ?? DEFAULT_CONVERSATION_BACKUP.writeHour),
    format: clampFormat(partial?.format),
    scope: clampScope(partial?.scope),
  };
}
