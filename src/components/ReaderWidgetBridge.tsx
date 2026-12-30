import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';
import { db } from '../db';
import ReaderWidget, { readerWidgetAvailable, type WidgetOpenPayload } from '../lib/native/reader-widget';
import { pullWidgetProgress, syncReaderWidgets } from '../lib/reader/widget-sync';

async function openFromWidget(
  payload: WidgetOpenPayload | null | undefined,
  navigate: (path: string) => void,
) {
  if (!payload?.bookId) return;
  await pullWidgetProgress();
  if (payload.prepare) {
    await syncReaderWidgets([payload.bookId]);
  }
  const book = await db.books.get(payload.bookId);
  if (!book) {
    navigate('/books');
    return;
  }
  navigate(`/read/${book.id}?from=widget`);
}

export default function ReaderWidgetBridge() {
  const navigate = useNavigate();

  useEffect(() => {
    if (!readerWidgetAvailable()) return;
    let cancelled = false;
    let handle: { remove: () => void } | undefined;

    void (async () => {
      await syncReaderWidgets();
      if (cancelled) return;
      try {
        const initial = await ReaderWidget.getInitialOpen();
        if (!cancelled) await openFromWidget(initial.open, navigate);
        const listener = await ReaderWidget.addListener('widgetOpen', (payload) => {
          void openFromWidget(payload, navigate);
        });
        handle = listener;
      } catch {
        // Plugin missing on older APKs.
      }
    })();

    const onVisible = () => {
      if (document.visibilityState === 'visible') void syncReaderWidgets();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelled = true;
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
