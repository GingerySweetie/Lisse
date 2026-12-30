import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';
import { db } from '../db';
import ReaderWidget, { readerWidgetAvailable, type WidgetOpenPayload } from '../lib/native/reader-widget';
import { pullWidgetProgress, syncReaderWidgets } from '../lib/reader/widget-sync';

function openKey(payload: WidgetOpenPayload): string {
  return `${payload.bookId}:${payload.position}:${payload.updatedAt}:${payload.prepare ? 1 : 0}:${payload.unbound ? 1 : 0}`;
}

export default function ReaderWidgetBridge() {
  const navigate = useNavigate();

  useEffect(() => {
    if (!readerWidgetAvailable()) return;
    let cancelled = false;
    let handle: { remove: () => void } | undefined;
    let openSeq = 0;
    const seen = new Set<string>();

    async function openFromWidget(payload: WidgetOpenPayload | null | undefined) {
      if (!payload || cancelled) return;
      const key = openKey(payload);
      if (seen.has(key)) return;
      seen.add(key);
      const seq = ++openSeq;
      await pullWidgetProgress();
      if (cancelled || seq !== openSeq) return;
      if (payload.unbound || !payload.bookId) {
        navigate('/books');
        return;
      }
      if (payload.prepare) {
        await syncReaderWidgets([payload.bookId]);
        if (cancelled || seq !== openSeq) return;
      }
      const book = await db.books.get(payload.bookId);
      if (cancelled || seq !== openSeq) return;
      if (!book || payload.missing) {
        navigate('/books');
        return;
      }
      navigate(`/read/${book.id}?from=widget&pos=${Math.max(0, payload.position)}`);
    }

    void (async () => {
      try {
        const listener = await ReaderWidget.addListener('widgetOpen', (payload) => {
          void openFromWidget(payload);
        });
        if (cancelled) {
          listener.remove();
          return;
        }
        handle = listener;
        const initial = await ReaderWidget.getInitialOpen();
        if (!cancelled) await openFromWidget(initial.open);
      } catch {
        // Plugin missing on older APKs.
      }
      if (!cancelled) void syncReaderWidgets();
    })();

    const onVisible = () => {
      if (document.visibilityState === 'visible') void syncReaderWidgets();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelled = true;
      openSeq += 1;
      handle?.remove();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [navigate]);

  useEffect(() => {
    if (Capacitor.getPlatform() !== 'android') return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void syncReaderWidgets();
    }, 20000);
    return () => window.clearInterval(timer);
  }, []);

  return null;
}
