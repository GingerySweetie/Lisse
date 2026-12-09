/**
 * Clawd Dev Life stickers, recolored to the desk pet's white shell and
 * blue eyes. Animation and props are from
 * https://github.com/alwinecor/clawd-stickers (code MIT, art CC BY-NC-SA 4.0).
 * Body #D77757 → #FFFFFF, eye pixels #1a1a1a → #3D8BFF. Props stay original.
 */

export type ClawdStickerId =
  | 'dl-hello'
  | 'dl-thinking'
  | 'dl-ultrathink'
  | 'dl-plan'
  | 'dl-todo'
  | 'dl-simple'
  | 'dl-subagents'
  | 'dl-proceed'
  | 'dl-lgtm'
  | 'dl-right'
  | 'dl-compact'
  | 'dl-clear'
  | 'dl-limit'
  | 'dl-esc'
  | 'dl-banned'
  | 'dl-clone'
  | 'dl-stash'
  | 'dl-cherry'
  | 'dl-conflict'
  | 'dl-forcepush'
  | 'dl-blame'
  | 'dl-rmrf'
  | 'dl-detached'
  | 'dl-notfound'
  | 'dl-error'
  | 'dl-bug'
  | 'dl-duck'
  | 'dl-loop'
  | 'dl-overflow'
  | 'dl-leak'
  | 'dl-works'
  | 'dl-passed'
  | 'dl-deploy'
  | 'dl-deadline'
  | 'dl-overtime'
  | 'dl-coffee'
  | 'dl-fish'
  | 'dl-offwork'
  | 'dl-sleep'
  | 'dl-bye';

export type ClawdStickerMeta = {
  id: ClawdStickerId;
  file: string;
  name: string;
  tag: string;
  group: string;
  /** When a 理理酱 reply (or the chat moment) should play this. */
  when: string;
};

export const CLAWD_STICKER_META: ClawdStickerMeta[] = [
  { id: 'dl-hello', file: 'hello.gif', name: '你好，世界', tag: 'hello, world', group: '开工', when: '打招呼、hello world' },
  { id: 'dl-thinking', file: 'thinking.gif', name: '思考中', tag: 'Thinking', group: '开工', when: '等她开口、回复还在生成' },
  { id: 'dl-ultrathink', file: 'ultrathink.gif', name: '深度思考', tag: 'ultrathink', group: '开工', when: '长思考、深度思考开关' },
  { id: 'dl-plan', file: 'plan.gif', name: '计划模式', tag: 'Plan Mode', group: '开工', when: '先列计划、拆步骤' },
  { id: 'dl-todo', file: 'todo.gif', name: '待办清单', tag: 'Todo List', group: '开工', when: '待办、清单、勾掉一项' },
  { id: 'dl-simple', file: 'simple.gif', name: '很简单', tag: "It's Simple", group: '评审', when: '说很简单、小菜一碟' },
  { id: 'dl-subagents', file: 'subagents.gif', name: '子代理', tag: 'Subagents', group: '评审', when: '子代理、分头去做' },
  { id: 'dl-proceed', file: 'proceed.gif', name: '疯狂同意', tag: 'Yes, Proceed', group: '评审', when: '就这么办、proceed' },
  { id: 'dl-lgtm', file: 'lgtm.gif', name: '批准', tag: 'LGTM', group: '评审', when: 'LGTM、批准、可以合' },
  { id: 'dl-right', file: 'right.gif', name: '您说得对', tag: "You're Absolutely Right", group: '评审', when: '你说得对' },
  { id: 'dl-compact', file: 'compact.gif', name: '上下文压缩', tag: '/compact', group: '会话', when: '压缩上下文、/compact' },
  { id: 'dl-clear', file: 'clear.gif', name: '清空上下文', tag: '/clear', group: '会话', when: '清空上下文、/clear' },
  { id: 'dl-limit', file: 'limit.gif', name: '额度用完', tag: 'Usage Limit', group: '会话', when: '额度用完、rate limit' },
  { id: 'dl-esc', file: 'esc.gif', name: '急停', tag: 'Esc', group: '会话', when: '你按下停止' },
  { id: 'dl-banned', file: 'banned.gif', name: '封号', tag: 'Banned', group: '会话', when: '封号、账号没了' },
  { id: 'dl-clone', file: 'clone.gif', name: '克隆', tag: 'git clone', group: 'Git', when: 'git clone、克隆仓库' },
  { id: 'dl-stash', file: 'stash.gif', name: '藏起来', tag: 'git stash', group: 'Git', when: 'git stash' },
  { id: 'dl-cherry', file: 'cherry.gif', name: '摘樱桃', tag: 'cherry-pick', group: 'Git', when: 'cherry-pick、摘樱桃' },
  { id: 'dl-conflict', file: 'conflict.gif', name: '合并冲突', tag: 'Merge Conflict', group: 'Git', when: '合并冲突' },
  { id: 'dl-forcepush', file: 'forcepush.gif', name: '强推', tag: 'Force Push', group: 'Git', when: 'force push、强推' },
  { id: 'dl-blame', file: 'blame.gif', name: '甩锅', tag: 'git blame', group: '事故', when: '甩锅、git blame' },
  { id: 'dl-rmrf', file: 'rmrf.gif', name: '删库', tag: 'rm -rf', group: '事故', when: '删库、rm -rf' },
  { id: 'dl-detached', file: 'detached.gif', name: '头掉了', tag: 'detached HEAD', group: '事故', when: 'detached HEAD、头掉了' },
  { id: 'dl-notfound', file: 'notfound.gif', name: '找不到', tag: '404', group: '事故', when: '404、找不到' },
  { id: 'dl-error', file: 'error.gif', name: '报错', tag: 'Error', group: '事故', when: '回复报错、发送失败' },
  { id: 'dl-bug', file: 'bug.gif', name: '抓虫', tag: 'Bug Hunt', group: '调试', when: 'bug、抓虫' },
  { id: 'dl-duck', file: 'duck.gif', name: '小黄鸭', tag: 'Rubber Duck', group: '调试', when: '小黄鸭调试' },
  { id: 'dl-loop', file: 'loop.gif', name: '死循环', tag: 'while(true)', group: '调试', when: '死循环、while(true)' },
  { id: 'dl-overflow', file: 'overflow.gif', name: '栈溢出', tag: 'Stack Overflow', group: '调试', when: '栈溢出' },
  { id: 'dl-leak', file: 'leak.gif', name: '内存泄漏', tag: 'Memory Leak', group: '调试', when: '内存泄漏' },
  { id: 'dl-works', file: 'works.gif', name: '我这能跑', tag: 'Works on My Machine', group: '交付', when: '在我电脑上能跑' },
  { id: 'dl-passed', file: 'passed.gif', name: '测试通过', tag: 'Tests Passed', group: '交付', when: '测试通过、全绿' },
  { id: 'dl-deploy', file: 'deploy.gif', name: '周五上线', tag: 'Friday Deploy', group: '交付', when: '上线、部署' },
  { id: 'dl-deadline', file: 'deadline.gif', name: '赶工', tag: 'Deadline', group: '交付', when: '赶工、deadline' },
  { id: 'dl-overtime', file: 'overtime.gif', name: '加班', tag: 'Overtime', group: '交付', when: '加班、通宵' },
  { id: 'dl-coffee', file: 'coffee.gif', name: '咖啡续命', tag: 'Coffee Break', group: '生活', when: '咖啡、提神、续命' },
  { id: 'dl-fish', file: 'fish.gif', name: '摸鱼', tag: 'Slacking Off', group: '生活', when: '摸鱼、划水' },
  { id: 'dl-offwork', file: 'offwork.gif', name: '下班', tag: 'Clock Out', group: '生活', when: '下班、收工' },
  { id: 'dl-sleep', file: 'sleep.gif', name: '晚安', tag: 'Good Night', group: '生活', when: '晚安、困了、去睡' },
  { id: 'dl-bye', file: 'bye.gif', name: '拜拜', tag: '/exit', group: '生活', when: '拜拜、再见、先走' },
];

const STICKER_IDS = new Set<string>(CLAWD_STICKER_META.map((m) => m.id));

export function isClawdStickerId(v: string): v is ClawdStickerId {
  return STICKER_IDS.has(v);
}

export function stickerUrl(id: ClawdStickerId): string {
  const file = CLAWD_STICKER_META.find((m) => m.id === id)?.file ?? 'hello.gif';
  return `/clawd/dev-life/${file}`;
}

export function stickerMeta(id: ClawdStickerId): ClawdStickerMeta | undefined {
  return CLAWD_STICKER_META.find((m) => m.id === id);
}
