import { Link } from 'react-router-dom';
import { Card } from '../components/ui/index.js';

export function NotFoundPage() {
  return (
    <div className="max-w-lg py-10">
      <Card>
        <h1 className="font-display text-3xl font-semibold text-ink">Page not found</h1>
        <p className="mt-2 text-sm text-ink-muted">
          The requested admin route does not exist.
        </p>
        <div className="mt-5">
          <Link to="/" className="text-sm font-medium text-accent hover:underline">
            &larr; Back to Overview
          </Link>
        </div>
      </Card>
    </div>
  );
}
