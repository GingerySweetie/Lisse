import { useEffect, useState } from 'react';
import ChatGptAuth, {
  isChatGptAuthAvailable,
  type ChatGptAuthStatus,
} from '../lib/native/chatgpt-auth';

export default function ChatGptSubscriptionSettings() {
  const native = isChatGptAuthAvailable();
  const [status, setStatus] = useState<ChatGptAuthStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function refresh() {
    if (!native) return;
    try {
      setStatus(await ChatGptAuth.getStatus());
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    void refresh();
  }, [native]);

  async function login(forceNewAccount = false) {
    if (!native || busy) return;
    setBusy(true);
    setNote('请在系统浏览器完成授权。取消、超时或切回应用后，本机监听会关闭。');
    try {
      const result = await ChatGptAuth.startLogin({ forceNewAccount });
      setNote(
        result.planUsageEnabled
          ? `已登录 ${result.email || 'ChatGPT'}，可在对话里手动切换到订阅来源。`
          : '已登录，但未授予 ChatGPT 订阅用量权限。请重新授权后再用于聊天。',
      );
      await refresh();
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!native) return;
    await ChatGptAuth.cancelLogin();
    setNote('已取消登录，并关闭本机回调监听。');
    setBusy(false);
  }

  async function signOut() {
    if (!native || busy) return;
    setBusy(true);
    try {
      await ChatGptAuth.signOut();
      setNote('已退出 ChatGPT 订阅登录。');
      await refresh();
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-6 rounded-2xl border border-lavender-200 bg-white/55 p-5 shadow-sm backdrop-blur-sm">
      <h3 className="text-base font-semibold text-ink-900">ChatGPT 订阅</h3>
      <p className="mt-1 text-xs leading-5 text-ink-500">
        仅紫藤 Android APK 可用。登录走官方 Sign in with ChatGPT，授权在系统浏览器完成，回调到手机本机
        127.0.0.1。凭据保存在 Android Keystore，不会进入备份或日志。已有对话和新对话默认仍走原有
        API，只有你在某个对话里手动切换后才会用订阅额度。
      </p>
      {!native ? (
        <p className="mt-3 text-sm text-ink-600">请在手机 APK 里打开此页完成登录。</p>
      ) : (
        <div className="mt-3 flex flex-col gap-2">
          <p className="text-sm text-ink-700">
            {status?.signedIn
              ? `已登录 ${status.email || 'ChatGPT'}${
                  status.planUsageEnabled ? '' : '（未授予订阅用量）'
                }`
              : '尚未登录'}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => void login(false)}
            >
              {status?.signedIn ? '重新登录' : 'Continue with ChatGPT'}
            </button>
            {busy && (
              <button type="button" className="btn-secondary" onClick={() => void cancel()}>
                取消登录
              </button>
            )}
            {status?.signedIn && (
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => void signOut()}
              >
                退出登录
              </button>
            )}
          </div>
        </div>
      )}
      {note && <p className="mt-2 text-xs text-ink-600">{note}</p>}
    </section>
  );
}
