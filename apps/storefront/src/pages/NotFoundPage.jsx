import { Link } from 'react-router-dom';
import { SearchX } from 'lucide-react';
import { EmptyState } from '../components/ui/index.js';

export function NotFoundPage() {
  return (
    <section className="store-container py-16 sm:py-24">
      <EmptyState
        icon={SearchX}
        title="Page not found"
        description="The page you requested does not exist or may have moved."
      />
      <div className="mt-6 flex justify-center">
        <Link
          to="/"
          className="inline-flex items-center justify-center rounded-md bg-accent px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover"
        >
          Return Home
        </Link>
      </div>
    </section>
  );
}
