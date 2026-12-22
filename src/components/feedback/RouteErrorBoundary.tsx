import { Component, type ReactNode } from 'react';
import { activateWaitingAndReload, checkForAppUpdate } from '@/services/pwa/appUpdateStore';
import {
  attemptChunkRecovery,
  clearChunkReloadGuard,
  isChunkLoadError,
} from '@/services/pwa/chunkRecovery';
import { StatusScreen } from './StatusScreen';

type BoundaryErrorKind = 'chunk' | 'offline' | 'runtime';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  kind: BoundaryErrorKind;
  recovering: boolean;
}

/**
 * Catches lazy-route module loading failures and unexpected component crashes.
 * - On genuine chunk/module load failures while online: attempts one controlled
 *   SW-aware reload without infinite loops or deleting auth/IndexedDB/cache data.
 * - On offline chunk misses: shows a clear offline message without reloading.
 * - On unrelated runtime crashes: displays an error state with Retry and never reloads.
 */
export class RouteErrorBoundary extends Component<Props, State> {
  state: State = { error: null, kind: 'runtime', recovering: false };

  static getDerivedStateFromError(error: Error): State {
    if (!isChunkLoadError(error)) {
      return { error, kind: 'runtime', recovering: false };
    }
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return {
      error,
      kind: isOffline ? 'offline' : 'chunk',
      recovering: !isOffline,
    };
  }

  componentDidCatch(error: Error) {
    if (!isChunkLoadError(error)) return;
    void attemptChunkRecovery(error).then((outcome) => {
      if (outcome.action === 'offline') {
        this.setState({ kind: 'offline', recovering: false });
      } else if (outcome.action === 'exhausted') {
        this.setState({ recovering: false });
      }
    });
  }

  private handleReload = () => {
    clearChunkReloadGuard();
    this.setState({ recovering: true });
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setState({ kind: 'offline', recovering: false });
      return;
    }
    void checkForAppUpdate({ silent: true, minCheckMs: 0 })
      .then((res) => {
        if (res === 'update-available') {
          return activateWaitingAndReload();
        }
        window.location.reload();
        return undefined;
      })
      .catch(() => {
        window.location.reload();
      });
  };

  private handleRetryRender = () => {
    clearChunkReloadGuard();
    this.setState({ error: null, kind: 'runtime', recovering: false });
  };

  render() {
    if (!this.state.error) return this.props.children;

    if (this.state.kind === 'offline') {
      return (
        <StatusScreen
          title="You're currently offline"
          action={
            <button type="button" className="btn primary" onClick={this.handleReload}>
              Retry
            </button>
          }
        >
          This page hasn&apos;t been downloaded yet. Reconnect to the internet and tap Retry to open it.
        </StatusScreen>
      );
    }

    if (this.state.kind === 'chunk') {
      return (
        <StatusScreen
          title="Could not load this view"
          action={
            <button
              type="button"
              className="btn primary"
              disabled={this.state.recovering}
              onClick={this.handleReload}
            >
              {this.state.recovering ? 'Loading latest version…' : 'Reload page'}
            </button>
          }
        >
          A newer version of TeamAttend is available or a page module failed to load. Reload to fetch the latest version.
        </StatusScreen>
      );
    }

    return (
      <StatusScreen
        title="Something went wrong"
        action={
          <div className="action-row" style={{ justifyContent: 'center' }}>
            <button type="button" className="btn ghost" onClick={this.handleRetryRender}>
              Try again
            </button>
            <button type="button" className="btn primary" onClick={this.handleReload}>
              Reload page
            </button>
          </div>
        }
      >
        This screen ran into an unexpected error. Try again or reload the page.
      </StatusScreen>
    );
  }
}
