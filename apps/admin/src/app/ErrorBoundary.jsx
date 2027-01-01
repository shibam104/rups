import { Component } from 'react';

export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch() {
    // Intentionally avoid logging sensitive session/auth data
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center bg-canvas px-4 text-center">
          <h1 className="font-display text-3xl font-semibold text-ink">Something went wrong</h1>
          <p className="mt-2 max-w-md text-sm text-ink-muted">
            The admin console hit an unexpected error. Reload the page to continue.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-6 rounded-md bg-accent px-5 py-2.5 text-sm font-medium text-white hover:bg-accent-hover"
          >
            Reload Page
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
