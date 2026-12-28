/**
 * Decide whether this turn actually needs long-term memory.
 * Local rules only — no extra model call.
 */

const RECALL_CUES =
  /(还记得|记得吗|上次|之前|以前|那个|那件事|后来|又遇到|还是那个|终于|和以前一样|你知道我|我跟你说过)/;

const SKIP_CUES =
  /^(请)?(翻译|translate|计算|算一下|\d+\s*[+\-*/]|什么是|解释一下|写一段代码|帮我写)/i;

export function queryNeedsMemory(query: string): boolean {
  const q = query.trim();
  if (!q) return false;
  if (RECALL_CUES.test(q)) return true;
  if (SKIP_CUES.test(q) && q.length < 80) return false;
  if (/^(你好|嗨|哈喽|在吗|早上好|晚安)[\s!！。.~]*$/.test(q)) return false;
  return true;
}

export function wantsDeepRecall(query: string): boolean {
  return /(完整回忆|全部记得|详细回忆|把你记得的|你都记得什么)/.test(query);
}

export function isContinuationCue(query: string): boolean {
  return /(那个|上次|之前|后来|终于|还是那个|又|继续|接着)/.test(query);
}
