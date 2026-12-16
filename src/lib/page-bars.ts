import { Capacitor } from '@capacitor/core';
import { setStatusBarColor } from './status-bar';

function channels(css: string): number[] | null {
  if (!/^rgba?\(/.test(css)) return null;
  const values = css.match(/[\d.]+/g)?.map(Number);
  return values && values.length >= 3 ? values : null;
}

function edge(x: number, y: number, bottom: boolean, main: HTMLElement, watched: Set<Element>) {
  let rgb = [245, 240, 250];
  const hit = document.elementsFromPoint(x, y).find(el => main.contains(el));
  const chain: Element[] = [];
  for (let el = hit ?? main; el; ) {
    chain.push(el);
    if (!el.parentElement) break;
    el = el.parentElement;
  }
  for (const el of chain.reverse()) {
    watched.add(el);
    const style = getComputedStyle(el);
    const gradient = style.backgroundImage.match(/rgba?\([^)]+\)/g);
    const colors = [style.backgroundColor];
    if (gradient?.length && style.backgroundImage.startsWith('linear-gradient(')) {
      colors.push(gradient[bottom ? gradient.length - 1 : 0] ?? '');
    }
    for (const color of colors) {
      const c = channels(color);
      if (!c) continue;
      const alpha = c[3] ?? 1;
      rgb = rgb.map((v,i) => v + ((c[i] ?? v) - v) * alpha);
    }
  }
  const linear = rgb.map(value => {
    const v = value / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return {
    color: '#' + rgb.map(v => Math.round(v).toString(16).padStart(2,'0')).join(''),
    dark: 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]! > 0.179,
  };
}

// Read painted surfaces only on navigation, theme or edge-structure changes.
// No scroll listener, viewport writes, safe-area changes or layout overrides.
export function syncPageBars(main: HTMLElement) {
  if (Capacitor.getPlatform() !== 'android') return;
  let frame = 0;
  let previous = '';
  const observer = new MutationObserver(schedule);
  function schedule() {
    if (!frame) frame = requestAnimationFrame(update);
  }
  function update() {
    frame = 0;
    const rect = main.getBoundingClientRect();
    if (rect.height < 2 || rect.width < 2) return;
    const watched = new Set<Element>();
    const x = rect.left + rect.width / 2;
    const top = edge(x, rect.top + 1, false, main, watched);
    const bottom = edge(x, rect.bottom - 1, true, main, watched);
    observer.disconnect();
    for (const el of watched) {
      observer.observe(el, { childList: true, attributes: true, attributeFilter: ['class', 'style'] });
    }
    const key = top.color + bottom.color;
    if (key === previous) return;
    previous = key;
    void setStatusBarColor(top.color, top.dark, bottom.color, bottom.dark);
  }
  schedule();
  window.addEventListener('resize', schedule);
  window.addEventListener('pageshow', schedule);
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    window.removeEventListener('resize', schedule);
    window.removeEventListener('pageshow', schedule);
  };
}
