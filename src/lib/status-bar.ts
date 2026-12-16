import { Capacitor, registerPlugin } from '@capacitor/core';

interface SystemBarsPlugin {
  setColor(options: { color: string; dark?: boolean; navigationColor?: string; navigationDark?: boolean }): Promise<void>;
}

// Apply page-edge colours through the native bridge.
const SystemBars = registerPlugin<SystemBarsPlugin>('SystemBars');

// Default colour = solid equivalent of the app header backgrounds
// (.wis-chat-header / .topbar). The bars visually merge with the header
// instead of forming a distinct band above/below the content.
export const STATUS_BAR_DEFAULT = '#F5F0FA';

/**
 * Set both the status bar AND the bottom navigation bar to their respective edge colours.
 * No-op on non-native platforms so callers can invoke it unconditionally.
 *
 * @param color  Hex string, e.g. '#F5F0FA' or '#2a1f3e'
 * @param dark   true  → the supplied colour is LIGHT → use dark icons.
 *               false → the supplied colour is DARK → use light icons.
 */
export async function setStatusBarColor(
  color: string,
  dark = true,
  navigationColor = color,
  navigationDark = dark,
): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await SystemBars.setColor({ color, dark, navigationColor, navigationDark });
  } catch {
    // Best-effort; failure to paint the bars must not break the UI.
  }
}

/** Restore the default lavender bars (call when leaving themed pages). */
export function resetStatusBar(): Promise<void> {
  return setStatusBarColor(STATUS_BAR_DEFAULT, true);
}
