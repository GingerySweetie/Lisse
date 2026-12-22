import { useParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import PdfReader from '../components/PdfReader';
import DictionaryReader from '../components/DictionaryReader';
import TextReader from './TextReader';
import { db } from '../db';

export default function ReadPage() {
  const { bookId } = useParams();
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

  if (book.format === 'pdf') return <PdfReader key={book.id} book={book} />;
  if (book.format === 'dict') {
    return <DictionaryReader key={book.id} book={book} />;
  }
  return <TextReader key={book.id} book={book} />;
}
