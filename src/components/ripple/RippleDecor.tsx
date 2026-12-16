import umbrellaUrl from '../../assets/ripple/umbrella.png';
import wordmarkUrl from '../../assets/ripple/wordmark.png';
import sideUrl from '../../assets/ripple/side-ripples.png';
import RippleRain from './RippleRain';
import './ripple.css';

/** Home / 开屏 art: traced wordmark, shared umbrella, rain. */
export function RippleSplashArt({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <>
      <RippleRain />
      <img className="ripple-splash-umb" src={umbrellaUrl} alt="" />
      <button
        type="button"
        className={`ripple-wordmark${open ? ' is-open' : ''}`}
        onClick={onToggle}
        aria-label="Ripple"
      >
        <img src={wordmarkUrl} alt="" draggable={false} />
      </button>
    </>
  );
}

/**
 * Chat decoration. Anchored to the page, not the message list.
 * `--ripple-w` and `--ripple-input-top` are measured by Chat.tsx.
 */
export function RippleChatDecor() {
  return (
    <div className="ripple-chat-decor" aria-hidden="true">
      <RippleRain />
      <div className="ripple-rule" />
      <div className="ripple-cluster">
        <img className="ripple-umb" src={umbrellaUrl} alt="" />
        <img className="ripple-side" src={sideUrl} alt="" />
      </div>
    </div>
  );
}
