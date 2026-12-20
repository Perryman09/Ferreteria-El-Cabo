import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppProvider, useApp } from '@/context/AppContext';
import { AppShell } from '@/components/AppShell';
import { LoginPage } from '@/pages/LoginPage';
import { DashboardPage } from '@/pages/DashboardPage';
import { PosPage } from '@/pages/PosPage';
import { CashPage } from '@/pages/CashPage';
import { SalesPage } from '@/pages/SalesPage';
import { ProductsPage } from '@/pages/ProductsPage';
import { CatalogTaxonPage } from '@/pages/CatalogTaxonPage';
import { InventoryPage } from '@/pages/InventoryPage';
import { PurchasesPage } from '@/pages/PurchasesPage';
import { CustomersPage } from '@/pages/CustomersPage';
import { QuotesPage } from '@/pages/QuotesPage';
import { ReportsPage } from '@/pages/ReportsPage';
import { AuditPage } from '@/pages/AuditPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { ExpensesPage } from '@/pages/ExpensesPage';

function AuthenticatedRoutes() {
  const { loading, ctx } = useApp();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6 text-base font-semibold">
        Cargando contexto operativo de Ferretería El Cabo...
      </div>
    );
  }

  if (!ctx || !ctx.profile.active) {
    return <LoginPage />;
  }

  return (
    <AppShell>
      <Routes>
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/pos" element={<PosPage />} />
        <Route path="/cash" element={<CashPage />} />
        <Route path="/sales" element={<SalesPage />} />
        <Route path="/sales/returns" element={<SalesPage />} />
        <Route path="/products" element={<ProductsPage />} />
        <Route path="/catalog/brands" element={<CatalogTaxonPage kind="brand" />} />
        <Route path="/catalog/categories" element={<CatalogTaxonPage kind="category" />} />
        <Route path="/catalog/units" element={<CatalogTaxonPage kind="unit" />} />
        <Route path="/inventory" element={<InventoryPage />} />
        <Route path="/inventory/orders" element={<InventoryPage />} />
        <Route path="/purchases" element={<PurchasesPage />} />
        <Route path="/purchases/new" element={<PurchasesPage />} />
        <Route path="/suppliers" element={<PurchasesPage />} />
        <Route path="/expenses" element={<ExpensesPage />} />
        <Route path="/expenses/new" element={<ExpensesPage />} />
        <Route path="/expenses/categories" element={<ExpensesPage />} />
        <Route path="/customers" element={<CustomersPage />} />
        <Route path="/quotes" element={<QuotesPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/audit" element={<AuditPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/users" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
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
