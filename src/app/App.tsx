import { OfflineScreen } from '@/components/pwa/OfflineScreen';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { AppProviders } from './providers/AppProviders';
import { AppRouter } from './router/AppRouter';

export default function App() {
  const online = useOnlineStatus();
  if (!online) return <OfflineScreen />;

  return (
    <AppProviders>
      <AppRouter />
    </AppProviders>
  );
}
