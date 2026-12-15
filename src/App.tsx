import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppProvider, useApp } from '@/context/AppContext';
import { AppShell } from '@/components/AppShell';
import { LoginPage } from '@/pages/LoginPage';
import { PosPage } from '@/pages/PosPage';
import { CashPage } from '@/pages/CashPage';
import { SalesPage } from '@/pages/SalesPage';

function AuthenticatedRoutes() {
  const { loading, ctx, hasPermission } = useApp();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6 text-sm font-semibold">
        Cargando contexto operativo de Ferretería El Cabo...
      </div>
    );
  }

  if (!ctx || !ctx.profile.active) {
    return <LoginPage />;
  }

  const defaultRoute = hasPermission('pos.sell') ? '/pos' : '/sales';

  return (
    <AppShell>
      <Routes>
        <Route path="/pos" element={<PosPage />} />
        <Route path="/cash" element={<CashPage />} />
        <Route path="/sales" element={<SalesPage />} />
        <Route path="*" element={<Navigate to={defaultRoute} replace />} />
      </Routes>
    </AppShell>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <AuthenticatedRoutes />
      </AppProvider>
    </BrowserRouter>
  );
}
