import type { ClawdEmoteId } from '../../components/clawd/emotes';

/** How long a message-driven reaction sticks before falling back to route mood. */
export const REACTION_MS = 8_000;
/** How long "listening while waiting for reply" sticks after user-send. */
export const WAITING_MS = 45_000;

/** Map current pathname → baseline desk-pet emote. */
export function moodFromRoute(pathname: string): ClawdEmoteId {
  const p = pathname.toLowerCase();

  if (p.startsWith('/music')) return 'listening';
  if (p.startsWith('/books') || p.startsWith('/read')) return 'reading';
  if (p.startsWith('/body') || p.startsWith('/health-report')) return 'exercise';
  if (p.startsWith('/workshop')) return 'coding';
  if (p.startsWith('/browser')) return 'photo';
  if (p.startsWith('/billing') || p.startsWith('/bill-sources')) return 'coffee';
  if (p.startsWith('/circle')) return 'valentine';
  if (p.startsWith('/screen-time')) return 'gaming';
  if (p.startsWith('/search') || p.startsWith('/memory')) return 'reading';
  if (p.startsWith('/personas') || p.startsWith('/styles')) return 'painting';
  if (p.startsWith('/settings') || p.startsWith('/mcp') || p.startsWith('/data')) {
    return 'coffee';
  }
  if (p.startsWith('/clawd')) return 'dl-hello';
  if (p.startsWith('/chat')) return 'listening';
  if (p.startsWith('/home')) return 'coffee';

  return 'coffee';
}

/** Soft calendar overlay — festival crabs on matching days (local time). */
export function moodFromCalendar(now = new Date()): ClawdEmoteId | null {
  const m = now.getMonth() + 1;
  const d = now.getDate();

  if (m === 1 && d === 1) return 'new-year';
  if (m === 2 && d === 14) return 'valentine';
  if (m === 10 && d === 31) return 'halloween';
  if (m === 12 && (d === 24 || d === 25)) return 'christmas';
  // Approximate movable festivals kept as fixed "celebration windows"
  // so the pet still has a seasonal beat without a lunar calendar dep.
  if (m === 1 && d >= 20 && d <= 31) return 'spring'; // late-Jan CNY window
  if (m === 2 && d >= 1 && d <= 15) return 'spring';
  if (m === 2 && d >= 16 && d <= 24) return 'lantern';
  if (m === 6 && d >= 1 && d <= 10) return 'dragon-boat';
  if (m === 8 && d >= 1 && d <= 10) return 'qixi';
  if (m === 9 && d >= 10 && d <= 20) return 'mid-autumn';

  return null;
}

type Rule = { re: RegExp; emote: ClawdEmoteId; weight: number };

/**
 * Keyword rules tuned for 理理酱's voice (感官 / 亲密 / 日常).
 * Higher weight wins when multiple match.
 */
const MESSAGE_RULES: Rule[] = [
  { re: /生日快乐|生日/, emote: 'birthday', weight: 10 },
  { re: /圣诞|merry\s*christmas/i, emote: 'christmas', weight: 10 },
  { re: /万圣节|trick\s*or\s*treat/i, emote: 'halloween', weight: 10 },
  { re: /新年快乐|过年|拜年/, emote: 'spring', weight: 10 },
  { re: /中秋|月饼/, emote: 'mid-autumn', weight: 10 },
  { re: /端午|粽子/, emote: 'dragon-boat', weight: 10 },
  { re: /元宵|汤圆/, emote: 'lantern', weight: 10 },
  { re: /七夕/, emote: 'qixi', weight: 10 },
  { re: /情人节/, emote: 'valentine', weight: 10 },

  // Dev Life stickers — specific situations outrank the daily SVG poses.
  { re: /\/compact|上下文压缩|压缩一下上下文|压缩上下文/, emote: 'dl-compact', weight: 12 },
  { re: /\/clear|清空上下文|清掉上下文/, emote: 'dl-clear', weight: 12 },
  { re: /额度用完|没额度|用量到了|rate limit|usage limit/i, emote: 'dl-limit', weight: 12 },
  { re: /封号|被封了|\bbanned\b/i, emote: 'dl-banned', weight: 12 },
  { re: /rm\s+-rf|删库|把库删/, emote: 'dl-rmrf', weight: 12 },
  { re: /detached head|头掉了|\bdetached\b/i, emote: 'dl-detached', weight: 12 },
  { re: /栈溢出|stack overflow|爆栈/i, emote: 'dl-overflow', weight: 12 },
  { re: /内存泄漏|memory leak/i, emote: 'dl-leak', weight: 12 },
  { re: /死循环|while\s*\(\s*true\s*\)|无限循环/, emote: 'dl-loop', weight: 12 },
  { re: /cherry-?pick|摘樱桃/i, emote: 'dl-cherry', weight: 12 },
  { re: /force push|强推|--force/i, emote: 'dl-forcepush', weight: 12 },
  { re: /merge conflict|合并冲突/i, emote: 'dl-conflict', weight: 12 },
  { re: /git clone|克隆仓库|克隆下来/, emote: 'dl-clone', weight: 11 },
  { re: /git stash|\bstash\b/i, emote: 'dl-stash', weight: 11 },
  { re: /git blame|\bblame\b|甩锅/i, emote: 'dl-blame', weight: 11 },
  { re: /小黄鸭|rubber duck|橡皮鸭/i, emote: 'dl-duck', weight: 11 },
  { re: /在我电脑上能跑|works on my machine|在我这能跑/i, emote: 'dl-works', weight: 11 },
  { re: /测试通过|tests passed|全绿了/i, emote: 'dl-passed', weight: 11 },
  { re: /周五上线|上线了|\bdeploy\b|部署/i, emote: 'dl-deploy', weight: 11 },
  { re: /子代理|sub-?agents?|分头去做/i, emote: 'dl-subagents', weight: 11 },
  { re: /你说得对|您说得对|absolutely right/i, emote: 'dl-right', weight: 11 },
  { re: /yes,?\s*proceed|疯狂同意|就这么办/i, emote: 'dl-proceed', weight: 11 },
  { re: /\blgtm\b|可以合入|看着没问题/i, emote: 'dl-lgtm', weight: 11 },
  { re: /出\s?bug|有\s?bug|抓虫|修\s?bug|\bdebug\b/i, emote: 'dl-bug', weight: 11 },
  { re: /报错|出错了|traceback|stack trace|\berror\b|抛异常/i, emote: 'dl-error', weight: 11 },
  { re: /\b404\b|not found|找不到/i, emote: 'dl-notfound', weight: 10 },
  { re: /deadline|赶工|来不及了|截止日期/i, emote: 'dl-deadline', weight: 10 },
  { re: /加班|overtime|通宵写/i, emote: 'dl-overtime', weight: 10 },
  { re: /hello,\s*world|hello world|你好世界/i, emote: 'dl-hello', weight: 10 },
  { re: /计划模式|plan mode|列个计划|拆成步骤/i, emote: 'dl-plan', weight: 9 },
  { re: /待办|todo list|勾掉|清单上/i, emote: 'dl-todo', weight: 9 },
  { re: /很简单|小菜一碟|it'?s simple/i, emote: 'dl-simple', weight: 9 },
  { re: /深度思考|ultrathink|仔细想想|好好想想/i, emote: 'dl-ultrathink', weight: 9 },
  { re: /晚安|睡吧|困了|去睡|睡觉|闭眼/, emote: 'dl-sleep', weight: 9 },
  { re: /拜拜|再见|先走了|先这样啦|\/exit/, emote: 'dl-bye', weight: 9 },
  { re: /摸鱼|划水|摸一会儿/, emote: 'dl-fish', weight: 8 },
  { re: /下班|收工|打卡走/, emote: 'dl-offwork', weight: 8 },
  { re: /让我想想|我想一下|思考中|\bthinking\b/i, emote: 'dl-thinking', weight: 7 },

  {
    re: /喜欢你|爱你|想你|亲亲|抱抱|吻|乖女孩|我的女孩|宝贝|贴贴|蹭/,
    emote: 'valentine',
    weight: 8,
  },
  { re: /洗澡|淋浴|洗干净/, emote: 'shower', weight: 7 },
  { re: /吃饭|饿了|胃口|尝尝|嚼|筷子|热汤/, emote: 'eating', weight: 6 },
  { re: /咖啡|提神|续命/, emote: 'dl-coffee', weight: 6 },
  { re: /听歌|耳机|音乐|旋律|节拍/, emote: 'listening', weight: 6 },
  { re: /唱歌|哼歌|嗓子|歌词/, emote: 'singing', weight: 6 },
  { re: /吉他|弹琴|弦/, emote: 'guitar', weight: 6 },
  { re: /看书|读书|翻页|这一章|小说/, emote: 'reading', weight: 6 },
  { re: /画画|颜料|笔触|涂/, emote: 'painting', weight: 5 },
  { re: /拍照|镜头|相机|拍一张/, emote: 'photo', weight: 5 },
  { re: /浇花|植物|绿叶/, emote: 'watering', weight: 5 },
  { re: /锻炼|运动|哑铃|出汗|拉伸/, emote: 'exercise', weight: 6 },
  { re: /代码|写码|编译|函数|重构/, emote: 'coding', weight: 6 },
  { re: /游戏|打游|通关|手柄/, emote: 'gaming', weight: 5 },
  { re: /哼+|生气|烦死|闭嘴|骂/, emote: 'halloween', weight: 5 },
  { re: /哈哈|嘿嘿|开心|好耶|太好了|笑死/, emote: 'birthday', weight: 4 },
  { re: /累了|休息一下|缓缓/, emote: 'dl-coffee', weight: 3 },
];

/** Infer a reaction emote from assistant (or user) text. */
export function moodFromMessage(text: string): ClawdEmoteId | null {
  const sample = text.slice(0, 1200);
  if (!sample.trim()) return null;

  let best: { emote: ClawdEmoteId; weight: number } | null = null;
  for (const rule of MESSAGE_RULES) {
    if (!rule.re.test(sample)) continue;
    if (!best || rule.weight > best.weight) {
      best = { emote: rule.emote, weight: rule.weight };
    }
  }
  return best?.emote ?? null;
}

/** Default reaction when 理理酱 speaks but no keyword hits. */
export function defaultAssistantReaction(personaId?: string | null): ClawdEmoteId {
  if (personaId === 'persona_ririchan') return 'listening';
  if (personaId === 'persona_rhema') return 'reading';
  return 'coffee';
}

/**
 * Pose while a reply is still on the way.
 * 理理酱 uses the Dev Life thinking stickers; other personas keep the
 * older SVG poses.
 */
export function moodWhileWaiting(opts: {
  personaId?: string | null;
  deepThink?: boolean;
  phase: 'send' | 'stream' | 'thinking';
}): ClawdEmoteId {
  const riri = isRirichan(opts.personaId);
  if (opts.deepThink || opts.phase === 'thinking') {
    return riri ? 'dl-ultrathink' : 'coding';
  }
  if (!riri && opts.phase === 'stream') return 'coding';
  return riri ? 'dl-thinking' : 'listening';
}

/** User hit stop. */
export function moodOnAbort(): ClawdEmoteId {
  return 'dl-esc';
}

/** The send failed. */
export function moodOnError(): ClawdEmoteId {
  return 'dl-error';
}

export function isRirichan(personaId?: string | null): boolean {
  return personaId === 'persona_ririchan';
}
