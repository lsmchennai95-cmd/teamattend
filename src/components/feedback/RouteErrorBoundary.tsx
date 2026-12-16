import { Component, type ReactNode } from 'react';
import { StatusScreen } from './StatusScreen';

const RELOAD_GUARD_KEY = 'ta.chunkReloaded';

function isChunkLoadError(error: Error): boolean {
  const msg = error.message || '';
  return (
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg) ||
    /Loading chunk [\d]+ failed/i.test(msg) ||
    error.name === 'ChunkLoadError'
  );
}

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Catches lazy route / stale HMR module fetch errors and component crashes.
 * Triggers one automatic cache-busting reload on stale module 404s, then falls
 * back to a friendly recovery screen so the app never white-screens.
 */
export class RouteErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    if (!isChunkLoadError(error)) return;
    try {
      if (window.sessionStorage?.getItem(RELOAD_GUARD_KEY) !== '1') {
        window.sessionStorage?.setItem(RELOAD_GUARD_KEY, '1');
        window.location.reload();
      }
    } catch {
      // Fall through to manual Reload button
    }
  }

  private handleReload = () => {
    try {
      window.sessionStorage?.removeItem(RELOAD_GUARD_KEY);
    } catch {
      // Ignore storage error
    }
    window.location.reload();
  };

  render() {
    if (!this.state.error) return this.props.children;

    return (
      <StatusScreen
        title="Could not load this view"
        action={
          <button type="button" className="btn primary" onClick={this.handleReload}>
            Reload page
          </button>
        }
      >
        A cached page module was updated or temporarily unavailable. Reload to fetch the latest version.
      </StatusScreen>
    );
  }
}
