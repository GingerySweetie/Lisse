import { useParams, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import PdfReader from '../components/PdfReader';
import DictionaryReader from '../components/DictionaryReader';
import TextReader from './TextReader';
import { db } from '../db';

export default function ReadPage() {
  const { bookId } = useParams();
  const [params] = useSearchParams();
  const book = useLiveQuery(
    () => (bookId ? db.books.get(bookId) : undefined),
    [bookId],
  );

  if (!book) {
    return (
      <div className="flex h-full items-center justify-center text-ink-500">
        加载中喵……
      </div>
    );
  }

  const widgetPos = params.get('from') === 'widget' ? Number(params.get('pos')) : NaN;
  const opened =
    Number.isFinite(widgetPos) && widgetPos >= 0
      ? { ...book, lastPosition: widgetPos }
      : book;

  if (opened.format === 'pdf') return <PdfReader key={opened.id} book={opened} />;
  if (opened.format === 'dict') {
    return <DictionaryReader key={opened.id} book={opened} />;
  }
  return <TextReader key={opened.id} book={opened} />;
}
