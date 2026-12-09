import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronLeft } from 'lucide-react';
import { getSettings, saveSettings } from '../db';
import { emitClawd } from '../lib/clawd/bus';
import { moodFromMessage } from '../lib/clawd/mood';
import {
  CLAWD_EMOTE_META,
  getClawdSvg,
  type ClawdEmoteId,
  type ClawdSvgId,
} from '../components/clawd/emotes';
import {
  CLAWD_STICKER_META,
  stickerUrl,
} from '../components/clawd/stickers';
import '../components/clawd/clawd-pet.css';

export default function ClawdPage() {
  const settings = useLiveQuery(() => getSettings(), [], null);
  const [pick, setPick] = useState<ClawdEmoteId>('dl-hello');
  const [sample, setSample] = useState('我先把上下文压缩一下，太长了');
  const [sampleNote, setSampleNote] = useState<string | null>(null);
  const enabled = settings?.clawdPetEnabled ?? true;

  const stickerGroups = useMemo(() => {
    const map = new Map<string, typeof CLAWD_STICKER_META>();
    for (const sticker of CLAWD_STICKER_META) {
      const list = map.get(sticker.group) ?? [];
      list.push(sticker);
      map.set(sticker.group, list);
    }
    return [...map.entries()];
  }, []);

  function choose(id: ClawdEmoteId) {
    setPick(id);
    if (enabled) emitClawd({ type: 'preview', emote: id });
  }

  function trySample() {
    const hit = moodFromMessage(sample);
    if (!hit) {
      setSampleNote('没有对上特定情境。回复结束后他会保持原来的听着。');
      choose('listening');
      return;
    }
    const stickerHit = CLAWD_STICKER_META.find((s) => s.id === hit);
    const svgHit = CLAWD_EMOTE_META.find((m) => m.id === hit);
    setSampleNote(
      stickerHit
        ? `对上「${stickerHit.name}」：${stickerHit.when}`
        : `对上「${svgHit?.name ?? hit}」`,
    );
    choose(hit);
  }

  const sticker = CLAWD_STICKER_META.find((s) => s.id === pick);
  const svg = CLAWD_EMOTE_META.find((m) => m.id === pick);

  return (
    <div className="flex h-full w-full flex-col">
      <header className="topbar flex items-center gap-3 px-3 py-3 md:px-6">
        <Link
          to="/chat"
          className="hidden items-center gap-1 rounded-lg px-2 py-1 text-sm text-ink-500 transition hover:bg-lavender-50 md:inline-flex"
        >
          <ChevronLeft size={16} />
          返回
        </Link>
        <h2 className="serif-title text-lg">理理酱 · Clawd</h2>
      </header>

      <div className="flex-1 overflow-y-auto px-3 py-6 md:px-6">
        <div className="mx-auto flex max-w-3xl flex-col gap-4">
          <section className="endpoint-card mt-0">
            <h3 className="endpoint-card-title">桌宠</h3>
            <p className="mt-1 text-xs leading-relaxed text-ink-500">
              右下角那只白身蓝眼的小螃蟹。日常和节气还是原来的动作；克码人生的表情按同一套配色画在他身上。
              理理酱回复里出现对应的情境，他就会做那个动作。等回复时是思考，开了深度思考或冒出思考过程就是深度思考，你按停止是急停，发送失败是报错。
              可拖动；右键可暂藏 30 分钟。
            </p>
            <label className="mt-3 flex items-start gap-2">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) =>
                  void saveSettings({ clawdPetEnabled: e.target.checked })
                }
                className="mt-0.5 h-4 w-4 accent-lavender-400"
              />
              <span className="text-sm text-ink-900">
                显示 Clawd 桌宠
                <span className="ml-1 text-[11px] font-light text-ink-500">
                  {enabled
                    ? '点下面的表情，他会在角落里跟着做一会儿。'
                    : '关掉后只在这一页预览，不再浮在界面上。'}
                </span>
              </span>
            </label>

            <div className="mt-5">
              <div className="clawd-page-stage" aria-hidden={false}>
                <div className="clawd-emote-frame">
                  {sticker ? (
                    <img src={stickerUrl(sticker.id)} alt={sticker.name} />
                  ) : svg ? (
                    <div
                      dangerouslySetInnerHTML={{
                        __html: getClawdSvg(svg.id),
                      }}
                    />
                  ) : null}
                </div>
              </div>
              <p className="mt-3 text-center text-sm text-ink-900">
                {sticker?.name ?? svg?.name ?? pick}
                <span className="ml-2 text-[11px] text-ink-500">
                  {sticker?.tag ?? svg?.tag}
                </span>
              </p>
              <p className="mt-1 text-center text-xs text-ink-500">
                {sticker?.when ?? svg?.desc}
              </p>
            </div>

            <form
              className="mt-5 flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                trySample();
              }}
            >
              <label className="text-xs text-ink-500" htmlFor="clawd-sample">
                试一句回复，看他做哪个动作
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  id="clawd-sample"
                  value={sample}
                  onChange={(e) => setSample(e.target.value)}
                  className="min-w-0 flex-1 rounded-lg border border-lavender-200 bg-white px-3 py-2 text-sm"
                />
                <button type="submit" className="btn-primary">
                  看他怎么做
                </button>
              </div>
              {sampleNote && (
                <p className="text-xs text-ink-500">{sampleNote}</p>
              )}
            </form>
          </section>

          {stickerGroups.map(([group, items]) => (
            <section key={group} className="endpoint-card">
              <h3 className="endpoint-card-title">{group}</h3>
              <ul className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5">
                {items.map((item) => (
                  <li key={item.id}>
                    <EmoteButton
                      pressed={pick === item.id}
                      label={item.name}
                      hint={item.tag}
                      onClick={() => choose(item.id)}
                    >
                      <img src={stickerUrl(item.id)} alt="" />
                    </EmoteButton>
                  </li>
                ))}
              </ul>
            </section>
          ))}

          <section className="endpoint-card">
            <h3 className="endpoint-card-title">日常与节气</h3>
            <p className="mt-1 text-xs text-ink-500">
              原来的白身蓝眼动作。页面切换和节日仍走这一套；回复里的生活句子也会用到。
            </p>
            <ul className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5">
              {CLAWD_EMOTE_META.map((item) => (
                <li key={item.id}>
                  <EmoteButton
                    pressed={pick === item.id}
                    label={item.name}
                    hint={item.tag}
                    onClick={() => choose(item.id as ClawdSvgId)}
                  >
                    <div
                      dangerouslySetInnerHTML={{
                        __html: getClawdSvg(item.id),
                      }}
                    />
                  </EmoteButton>
                </li>
              ))}
            </ul>
          </section>

          <p className="px-1 pb-8 text-[11px] leading-relaxed text-ink-500">
            日常动作来自{' '}
            <a
              href="https://github.com/xixicc186/clawd-emotes-skill"
              target="_blank"
              rel="noreferrer"
              className="text-lavender-700 underline decoration-lavender-300 underline-offset-2"
            >
              clawd-emotes-skill
            </a>
            （MIT）。克码人生表情改编自{' '}
            <a
              href="https://github.com/alwinecor/clawd-stickers"
              target="_blank"
              rel="noreferrer"
              className="text-lavender-700 underline decoration-lavender-300 underline-offset-2"
            >
              clawd-stickers
            </a>
            ，只改了身子和眼睛的颜色，美术为 CC BY-NC-SA 4.0，非商用。
          </p>
        </div>
      </div>
    </div>
  );
}

function EmoteButton({
  pressed,
  label,
  hint,
  onClick,
  children,
}: {
  pressed: boolean;
  label: string;
  hint: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`clawd-emote-btn w-full${pressed ? ' is-on' : ''}`}
      aria-pressed={pressed}
      onClick={onClick}
    >
      <span className="clawd-emote-frame">{children}</span>
      <span className="text-[12px] text-ink-900">{label}</span>
      <span className="text-[10px] leading-tight text-ink-500">{hint}</span>
    </button>
  );
}
