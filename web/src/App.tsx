import type { ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { useStore } from "./lib/store";
import CashierPosView from "./views/CashierPosView";
import CatalogView from "./views/CatalogView";
import ClientCatalogView from "./views/ClientCatalogView";
import LoginView from "./views/LoginView";
import OnboardingView from "./views/OnboardingView";
import ManagerDashboardView from "./views/ManagerDashboardView";
import SalesView from "./views/SalesView";
import TablesQrView from "./views/TablesQrView";
import WaiterTouchView from "./views/WaiterTouchView";

const RANK: Record<string, number> = { waiter: 1, cashier: 2, manager: 3, admin: 4 };

/** Sin sesión de personal (o con un rol que no alcanza) se vuelve al PIN. */
function Staff({ min = "waiter", children }: { min?: string; children: ReactNode }) {
  const session = useStore((s) => s.session);
  if (!session || (RANK[session.role] ?? 0) < RANK[min]) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginView />} />
        <Route path="/mesero" element={<Staff min="waiter"><WaiterTouchView /></Staff>} />
        <Route path="/caja" element={<Staff min="cashier"><CashierPosView /></Staff>} />
        <Route path="/admin" element={<Staff min="manager"><ManagerDashboardView /></Staff>} />
        <Route path="/admin/catalogo" element={<Staff min="manager"><CatalogView /></Staff>} />
        <Route path="/admin/ventas" element={<Staff min="manager"><SalesView /></Staff>} />
        <Route path="/admin/qrs" element={<Staff min="manager"><TablesQrView /></Staff>} />
        <Route path="/m/:mesaId" element={<ClientCatalogView />} />
        <Route path="/setup" element={<OnboardingView />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
