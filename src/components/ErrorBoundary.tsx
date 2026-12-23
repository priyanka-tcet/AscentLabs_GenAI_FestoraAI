import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { Button } from './ui';

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<
  { children: ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[Festora UI ErrorBoundary]', error.message, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen w-full items-center justify-center bg-[#070B1A] p-6 text-[#F8FAFC]">
          <div className="glass-surface w-full max-w-md rounded-2xl p-6 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-rose-400/35 bg-rose-500/15 text-rose-200">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <h1 className="mt-4 text-lg font-semibold">Something went wrong</h1>
            <p className="mt-2 text-sm text-[#94A3B8]">
              An unexpected error interrupted this view. Reloading safely restores your session.
            </p>
            <div className="mt-5 flex justify-center">
              <Button
                variant="primary"
                size="md"
                onClick={() => window.location.reload()}
              >
                <RotateCcw className="h-4 w-4" />
                <span>Reload Festora AI</span>
              </Button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
