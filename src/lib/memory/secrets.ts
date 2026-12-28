/** Reject credentials and other secrets from long-term memory. */

const SECRET_RE =
  /(api[_-]?key|secret[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|验证码|密码|口令|bearer\s+[a-z0-9._-]+|sk-[a-z0-9]{10,}|ghp_[a-z0-9]{20,})/i;

export function looksLikeSecret(text: string): boolean {
  return SECRET_RE.test(text);
}

export function userAskedNotToRemember(text: string): boolean {
  return /(别记住|不要记|别记下|不要保存|不要写入记忆|别记这个)/.test(text);
}

export function shouldSkipMemoryWrite(text: string): boolean {
  return looksLikeSecret(text) || userAskedNotToRemember(text);
}

export function sensitivityOf(text: string):
  | 'normal'
  | 'health'
  | 'finance'
  | 'location'
  | 'identity'
  | 'intimate'
  | 'credential' {
  if (looksLikeSecret(text)) return 'credential';
  if (/(确诊|医院|药|病|症状|体检|失眠|抑郁|焦虑症)/.test(text)) return 'health';
  if (/(工资|存款|银行卡|负债|房价|收入)/.test(text)) return 'finance';
  if (/(住址|门牌|小区|定位|经纬度|住在)/.test(text)) return 'location';
  if (/(身份证|护照|手机号|真实姓名)/.test(text)) return 'identity';
  if (/(恋人|男友|女友|亲密|上床)/.test(text)) return 'intimate';
  return 'normal';
}
