import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface ChatGptAuthStatus {
  available: boolean;
  signedIn: boolean;
  planUsageEnabled: boolean;
  email: string;
  expiresAtMs?: number;
  hostId?: string;
}

export interface ChatGptModelOption {
  slug: string;
  displayName: string;
}

export interface ChatGptStreamEvent {
  streamId: string;
  kind: 'event' | 'done' | 'error' | 'cancelled';
  payload: Record<string, unknown>;
}

export interface ChatGptAuthPlugin {
  getStatus(): Promise<ChatGptAuthStatus>;
  startLogin(opts?: {
    forceNewAccount?: boolean;
    timeoutMs?: number;
  }): Promise<{ signedIn: boolean; email: string; planUsageEnabled: boolean }>;
  cancelLogin(): Promise<void>;
  signOut(): Promise<{ signedIn: boolean }>;
  listModels(): Promise<{ models: ChatGptModelOption[] }>;
  startResponseStream(opts: {
    streamId: string;
    body: Record<string, unknown>;
  }): Promise<void>;
  cancelResponseStream(opts: { streamId: string }): Promise<void>;
  probeLoopback(): Promise<{
    ok: boolean;
    port: number;
    redirectUri: string;
    host: string;
  }>;
  addListener(eventName: 'workshopTap', listener: (event:{room:string}) => void): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'chatgptStream',
    listener: (event: ChatGptStreamEvent) => void,
  ): Promise<PluginListenerHandle>;
}

const ChatGptAuth = registerPlugin<ChatGptAuthPlugin>('ChatGptAuth');

export function isChatGptAuthAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export default ChatGptAuth;
