import { Component } from 'react';
import { Button, ErrorState } from '../components/ui/index.js';

export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch() {
    // Intentionally avoid logging sensitive user/session data to browser console
  }

  handleReload = () => {
    this.setState({ hasError: false });
    window.location.assign('/');
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="store-container py-20">
          <ErrorState
            title="Something unexpected happened"
            message="Please refresh the page or return to the storefront home."
          />
          <div className="mt-6 flex justify-center">
            <Button onClick={this.handleReload}>Return to Home</Button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
