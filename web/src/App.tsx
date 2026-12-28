import { Suspense, lazy, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { useBrandTheme } from "./lib/branding";
import { useStore } from "./lib/store";
import ClientCatalogView from "./views/ClientCatalogView";
import LoginView from "./views/LoginView";

const CashierPosView = lazy(() => import("./views/CashierPosView"));
const CatalogView = lazy(() => import("./views/CatalogView"));
const ManagerDashboardView = lazy(() => import("./views/ManagerDashboardView"));
const SalesView = lazy(() => import("./views/SalesView"));
const SettingsView = lazy(() => import("./views/SettingsView"));
const ShiftView = lazy(() => import("./views/ShiftView"));
const TablesQrView = lazy(() => import("./views/TablesQrView"));
const WaiterTouchView = lazy(() => import("./views/WaiterTouchView"));

const RANK: Record<string, number> = { waiter: 1, cashier: 2, manager: 3, admin: 4 };

/** Sin sesión de personal (o con un rol que no alcanza) se vuelve al PIN. */
function Staff({ min = "waiter", children }: { min?: string; children: ReactNode }) {
  const session = useStore((s) => s.session);
  const location = useLocation();
  if (!session || (RANK[session.role] ?? 0) < RANK[min]) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  return <Suspense fallback={null}>{children}</Suspense>;
}

export default function App() {
  useBrandTheme();
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginView />} />
        <Route path="/mesero" element={<Staff min="waiter"><WaiterTouchView /></Staff>} />
        <Route path="/caja" element={<Staff min="cashier"><CashierPosView /></Staff>} />
        <Route path="/caja/corte" element={<Staff min="cashier"><ShiftView /></Staff>} />
        <Route path="/admin/ajustes" element={<Staff min="manager"><SettingsView /></Staff>} />
        <Route path="/admin" element={<Staff min="manager"><ManagerDashboardView /></Staff>} />
        <Route path="/admin/catalogo" element={<Staff min="manager"><CatalogView /></Staff>} />
        <Route path="/admin/ventas" element={<Staff min="manager"><SalesView /></Staff>} />
        <Route path="/admin/qrs" element={<Staff min="manager"><TablesQrView /></Staff>} />
        <Route path="/m/:mesaId" element={<ClientCatalogView />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
