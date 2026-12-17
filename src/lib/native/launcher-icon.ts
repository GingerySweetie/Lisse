import { Capacitor, registerPlugin } from '@capacitor/core';

export type LauncherSkinName = 'wisteria' | 'ripple';

interface LauncherIconPlugin {
  setSkin(options: { skin: LauncherSkinName }): Promise<{ skin: string; changed: boolean }>;
}

const LauncherIcon = registerPlugin<LauncherIconPlugin>('LauncherIcon');

/**
 * Point the single desktop launcher entry at this skin.
 * No-op off Android, and the native side skips the call when that
 * alias is already the only enabled one.
 */
export async function syncLauncherSkin(skin: LauncherSkinName): Promise<void> {
  if (Capacitor.getPlatform() !== 'android') return;
  try {
    await LauncherIcon.setSkin({ skin });
  } catch {
    // Older binaries don't have the plugin yet; the UI skin still applies.
  }
}
