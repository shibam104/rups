import { Link } from 'react-router-dom';
import { Badge, Card } from '../components/ui/index.js';

export function SectionPlaceholderPage({ title, description, milestone = 'Later Phase 5 milestone' }) {
  return (
    <div className="max-w-2xl space-y-4">
      <div>
        <Badge tone="neutral">{milestone}</Badge>
        <h1 className="mt-2 font-display text-3xl font-semibold text-ink sm:text-4xl">{title}</h1>
      </div>
      <Card>
        <p className="text-sm leading-relaxed text-ink-muted">{description}</p>
        <div className="mt-5">
          <Link to="/" className="text-sm font-medium text-accent hover:underline">
            &larr; Return to Overview
          </Link>
        </div>
      </Card>
    </div>
  );
}
