import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface ReaderKeysPlugin {
  setEnabled(opts: { enabled: boolean }): Promise<void>;
  addListener(
    event: 'volume',
    cb: (data: { direction: 'up' | 'down' }) => void,
  ): Promise<PluginListenerHandle>;
}

const ReaderKeys = registerPlugin<ReaderKeysPlugin>('ReaderKeys');

export function readerKeysAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export async function setReaderVolumeKeys(enabled: boolean): Promise<void> {
  if (!readerKeysAvailable()) return;
  try {
    await ReaderKeys.setEnabled({ enabled });
  } catch {
    // Plugin missing on older APKs — volume keys keep their original function.
  }
}

export async function listenReaderVolumeKeys(
  cb: (direction: 'up' | 'down') => void,
): Promise<() => void> {
  if (!readerKeysAvailable()) return () => {};
  try {
    const handle = await ReaderKeys.addListener('volume', (data) => {
      cb(data.direction);
    });
    return () => {
      void handle.remove();
    };
  } catch {
    return () => {};
  }
}
