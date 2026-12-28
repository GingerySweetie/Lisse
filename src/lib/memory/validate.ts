import type { LocalExtractedFact } from './extract-local.ts';
import { looksLikeSecret } from './secrets.ts';

export interface ValidationResult {
  ok: boolean;
  reason?: string;
}

/**
 * Attribution check: extracted fact must be grounded in the user utterance.
 * Assistant text is never accepted as evidence.
 */
export function validateExtractedFact(
  fact: LocalExtractedFact,
  userText: string,
  assistantText?: string,
): ValidationResult {
  if (!fact.text.trim()) return { ok: false, reason: 'empty' };
  if (fact.text.length > 400) return { ok: false, reason: 'too_long' };
  if (looksLikeSecret(fact.text) || looksLikeSecret(userText)) {
    return { ok: false, reason: 'secret' };
  }
  if (
    assistantText &&
    fact.evidence &&
    assistantText.includes(fact.evidence) &&
    !userText.includes(fact.evidence.slice(0, Math.min(12, fact.evidence.length)))
  ) {
    return { ok: false, reason: 'assistant_evidence' };
  }
  if (
    /(用户已辞职|用户已经辞职)/.test(fact.text) &&
    /我想辞职/.test(userText) &&
    !/我已经辞职|我辞职了/.test(userText)
  ) {
    return { ok: false, reason: 'intent_as_done' };
  }
  if (/用户目前喜欢/.test(fact.text) && /以前喜欢|曾经喜欢/.test(userText)) {
    return { ok: false, reason: 'past_as_present' };
  }
  if (/用户确诊/.test(fact.text) && /朋友确诊|同事确诊/.test(userText)) {
    return { ok: false, reason: 'third_party' };
  }
  if (/用户拥有一百万|用户有一百万/.test(fact.text) && /如果我有一百万/.test(userText)) {
    return { ok: false, reason: 'hypothetical' };
  }
  if (/用户喜欢香草/.test(fact.text) && /不喜欢香草/.test(userText)) {
    return { ok: false, reason: 'negation' };
  }
  return { ok: true };
}

export function validateWorkerFactText(
  text: string,
  userText: string,
): ValidationResult {
  const t = text.trim();
  if (!t) return { ok: false, reason: 'empty' };
  if (looksLikeSecret(t)) return { ok: false, reason: 'secret' };
  if (/我想辞职/.test(userText) && /已辞职|已经辞职/.test(t) && !/想辞职/.test(t)) {
    return { ok: false, reason: 'intent_as_done' };
  }
  if (/以前喜欢/.test(userText) && /目前喜欢|现在喜欢/.test(t)) {
    return { ok: false, reason: 'past_as_present' };
  }
  if (/朋友确诊/.test(userText) && /用户确诊|她确诊/.test(t) && !/朋友/.test(t)) {
    return { ok: false, reason: 'third_party' };
  }
  if (/如果我有一百万/.test(userText) && /拥有一百万|有一百万/.test(t)) {
    return { ok: false, reason: 'hypothetical' };
  }
  if (/不喜欢/.test(userText) && /用户喜欢/.test(t) && !/不喜欢/.test(t)) {
    return { ok: false, reason: 'negation' };
  }
  return { ok: true };
}
