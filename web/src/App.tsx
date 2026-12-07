import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import CashierPosView from "./views/CashierPosView";
import CatalogView from "./views/CatalogView";
import ClientCatalogView from "./views/ClientCatalogView";
import LoginView from "./views/LoginView";
import OnboardingView from "./views/OnboardingView";
import ManagerDashboardView from "./views/ManagerDashboardView";
import SalesView from "./views/SalesView";
import TablesQrView from "./views/TablesQrView";
import WaiterTouchView from "./views/WaiterTouchView";

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginView />} />
        <Route path="/mesero" element={<WaiterTouchView />} />
        <Route path="/caja" element={<CashierPosView />} />
        <Route path="/admin" element={<ManagerDashboardView />} />
        <Route path="/admin/catalogo" element={<CatalogView />} />
        <Route path="/admin/ventas" element={<SalesView />} />
        <Route path="/admin/qrs" element={<TablesQrView />} />
        <Route path="/m/:mesaId" element={<ClientCatalogView />} />
        <Route path="/setup" element={<OnboardingView />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
