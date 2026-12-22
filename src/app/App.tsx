import { useEffect, useState } from 'react';
import { OfflineScreen } from '@/components/pwa/OfflineScreen';
import { useOnlineConnectionState } from '@/hooks/useOnlineStatus';
import { AppProviders } from './providers/AppProviders';
import { AppRouter } from './router/AppRouter';

export default function App() {
  const { online, checking, checkNow } = useOnlineConnectionState();
  // Once the app tree has booted online, keep it mounted during transient disconnects
  // so in-progress form drafts, session state, and localStorage tokens are never lost.
  const [hasMountedApp, setHasMountedApp] = useState<boolean>(online);

  useEffect(() => {
    if (online && !hasMountedApp) {
      setHasMountedApp(true);
    }
  }, [online, hasMountedApp]);

  if (!hasMountedApp && !online) {
    return <OfflineScreen checking={checking} onRetry={checkNow} />;
  }

  return (
    <>
      <AppProviders>
        <AppRouter />
      </AppProviders>
      {!online && <OfflineScreen overlay checking={checking} onRetry={checkNow} />}
    </>
  );
}
