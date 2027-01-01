import { Link } from 'react-router-dom';
import { Clock } from 'lucide-react';
import { Badge, EmptyState } from '../components/ui/index.js';

export function MilestonePlaceholderPage({ title, milestone, description }) {
  return (
    <section className="store-container py-14 sm:py-20">
      <div className="mb-4">
        <Badge tone="neutral">Scheduled for {milestone}</Badge>
      </div>
      <EmptyState
        icon={Clock}
        title={title}
        description={description}
      />
      <div className="mt-6 flex justify-center">
        <Link to="/" className="text-sm font-medium text-accent hover:underline">
          Back to Home
        </Link>
      </div>
    </section>
  );
}
