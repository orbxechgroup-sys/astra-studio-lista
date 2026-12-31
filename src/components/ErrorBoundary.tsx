import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected error occurred in Sonex.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('Sonex ErrorBoundary caught:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="app-frame"
          style={{
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            textAlign: 'center',
          }}
        >
          <div className="settings-card" style={{ maxWidth: 440, alignItems: 'center' }}>
            <div className="brand-disc" />
            <h2 style={{ margin: '6px 0 0' }}>Sonex recovered from an error</h2>
            <p className="settings-card-sub" style={{ margin: 0 }}>
              {this.state.message}
            </p>
            <p style={{ fontSize: 11.5, color: '#8c939f', margin: 0 }}>
              Your saved projects and audio takes remain safely stored in local IndexedDB.
            </p>
            <button
              className="btn-ink"
              onClick={() => window.location.reload()}
            >
              Reload Sonex
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
