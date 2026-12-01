import { useEffect, type ReactElement } from 'react';
import { RoutesWithGuard } from '@/components/generics';
import { APP_ROUTES } from '@/config/routes';
import { useRefreshSessionMutation } from '@/services/api/authApi';

export function App(): ReactElement {
  const [refreshSession] = useRefreshSessionMutation();

  useEffect(() => {
    refreshSession();
  }, [refreshSession]);

  return <RoutesWithGuard routes={APP_ROUTES} />;
}

export default App;
