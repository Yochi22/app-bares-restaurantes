import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import {
  BarChart3,
  BookOpen,
  LayoutDashboard,
  LayoutGrid,
  LogOut,
  Menu,
  QrCode,
  RefreshCw,
  Settings2,
  Store,
  Wallet,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { useStore } from "@/lib/store";
import { SoundToggle } from "@/components/SoundToggle";
import { ROLE_LABEL } from "@/lib/labels";
import { formatRate } from "@/lib/money";
import { isRateStale } from "@/lib/rate";
import { getServerInfo, isOnline, isStaffRole, onSyncChange, pendingCommands, resetDemo } from "@/lib/sync";
import { cn } from "@/lib/utils";

const modules = [
  { to: "/admin", label: "Inicio", icon: LayoutDashboard, end: true },
  { to: "/mesero", label: "Mesas", icon: LayoutGrid, end: false },
  { to: "/caja", label: "Caja", icon: Wallet, end: false },
  { to: "/admin/catalogo", label: "Catálogo", icon: BookOpen, end: false },
  { to: "/admin/ventas", label: "Ventas", icon: BarChart3, end: false },
];

function navClass(isActive: boolean) {
  return cn(
    "flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors",
    isActive
      ? "bg-emerald-50 text-emerald-700"
      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900",
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const session = useStore((s) => s.session);
  const logout = useStore((s) => s.logout);
  const rate = useStore((s) => s.rate);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  const [online, setOnline] = useState(isOnline());
  const [server, setServer] = useState(getServerInfo());
  const [pending, setPending] = useState(pendingCommands());
  const [resetting, setResetting] = useState(false);
  useEffect(
    () =>
      onSyncChange(() => {
        setOnline(isOnline());
        setServer(getServerInfo());
        setPending(pendingCommands());
      }),
    [],
  );

  const initial = (session?.name ?? "?").trim().charAt(0).toUpperCase();

  return (
    <div className="min-h-screen bg-background">
      {/* Barra superior móvil */}
      <div className="sticky top-0 z-30 flex items-center justify-between border-b bg-background/80 px-4 py-3 backdrop-blur md:hidden">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Store className="h-4 w-4" />
          </div>
          <span className="font-semibold">BarraLAN</span>
        </div>
        <button onClick={() => setOpen(true)} className="rounded-lg border p-2" aria-label="Abrir menú">
          <Menu className="h-5 w-5" />
        </button>
      </div>

      {/* Fondo oscuro móvil */}
      {open && <div className="fixed inset-0 z-40 bg-black/40 md:hidden" onClick={close} />}

      {/* Sidebar */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 w-[272px] p-3 transition-transform duration-300 md:translate-x-0",
          open ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <div className="flex h-full flex-col rounded-xl border bg-card p-4">
          <div className="flex items-center justify-between">
            <Link to="/admin" onClick={close} className="flex items-center gap-2.5">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                <span className="live-dot" />
              </div>
              <div className="leading-tight">
                <p className="text-[15px] font-bold tracking-tight">BarraLAN</p>
                <p className="text-[11px] text-muted-foreground">Panel del local</p>
              </div>
            </Link>
            <button onClick={close} className="rounded-lg p-1.5 hover:bg-muted md:hidden" aria-label="Cerrar menú">
              <X className="h-4 w-4" />
            </button>
          </div>

          <nav className="mt-6 flex-1 space-y-6 overflow-y-auto">
            <div>
              <p className="px-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Módulos
              </p>
              <div className="mt-2 space-y-1">
                {modules.map((m) => (
                  <NavLink key={m.to} to={m.to} end={m.end} onClick={close} className={({ isActive }) => navClass(isActive)}>
                    <m.icon className="h-[18px] w-[18px]" />
                    <span>{m.label}</span>
                  </NavLink>
                ))}
                {(session?.role === "manager" || session?.role === "admin") && (
                  <NavLink to="/admin/qrs" onClick={close} className={({ isActive }) => navClass(isActive)}>
                    <QrCode className="h-[18px] w-[18px]" />
                    <span>QR de mesas</span>
                  </NavLink>
                )}
              </div>
            </div>

            <div>
              <p className="px-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Configuración
              </p>
              <div className="mt-2 space-y-1">
                {(session?.role === "manager" || session?.role === "admin") && (
                  <NavLink to="/admin/ajustes" onClick={close} className={({ isActive }) => navClass(isActive)}>
                    <Settings2 className="h-[18px] w-[18px]" />
                    <span>Ajustes</span>
                  </NavLink>
                )}
                <NavLink to="/setup" onClick={close} className={({ isActive }) => navClass(isActive)}>
                  <BookOpen className="h-[18px] w-[18px]" />
                  <span>Guía de inicio</span>
                </NavLink>
                <button
                  onClick={() => {
                    logout();
                    navigate("/login");
                  }}
                  className={navClass(false) + " w-full"}
                >
                  <LogOut className="h-[18px] w-[18px]" />
                  <span>Cerrar sesión</span>
                </button>
              </div>
            </div>
          </nav>

          <div className="mt-3 flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Avisos</span>
            <SoundToggle />
          </div>

          <div className="mt-3 flex items-center gap-3 rounded-2xl border p-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-emerald-100 text-sm font-semibold text-emerald-700">
              {initial}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{session?.name ?? "Invitado"}</p>
              <p className="truncate text-xs text-muted-foreground">{session ? ROLE_LABEL[session.role] : "—"}</p>
            </div>
          </div>
        </div>
      </aside>

      {/* Contenido */}
      <div className="md:pl-[272px]">
        {server && (
          <div
            className={cn(
              "flex flex-wrap items-center justify-between gap-2 border-b px-4 py-1.5 text-xs md:px-8",
              online
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-amber-200 bg-amber-50 text-amber-900",
            )}
          >
            <span className="flex items-center gap-1.5 font-medium">
              {online ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
              {online ? "Sincronizado con el servidor del local" : "Sin conexión con la caja"}
              {pending > 0 && (
                <span className="rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-800">
                  {pending} por enviar
                </span>
              )}
              {rate && isStaffRole(session?.role) && (
                <span
                  className={cn(
                    "ml-1 rounded-full px-1.5 py-0.5 font-mono font-semibold",
                    isRateStale(rate) ? "bg-amber-200 text-amber-900" : "bg-white/70",
                  )}
                  title={
                    isRateStale(rate)
                      ? "La tasa cargada no es la de hoy: confírmala en Gerencia"
                      : "Tasa BCV del día"
                  }
                >
                  Bs. {formatRate(rate.bsPerUsdMicro)}/USD
                </span>
              )}
              {server.demo && (
                <span className="ml-1 rounded-full bg-amber-200 px-1.5 py-0.5 font-semibold text-amber-900">
                  DEMO
                </span>
              )}
            </span>
            {server.demo && isStaffRole(session?.role) && (
              <button
                type="button"
                disabled={resetting}
                onClick={async () => {
                  setResetting(true);
                  await resetDemo();
                  setResetting(false);
                }}
                className="flex items-center gap-1 rounded-md border border-amber-300 bg-white/70 px-2 py-0.5 font-semibold hover:bg-white disabled:opacity-60"
              >
                <RefreshCw className={cn("h-3 w-3", resetting && "animate-spin")} />
                Reiniciar demo
              </button>
            )}
          </div>
        )}
        <main className="mx-auto w-full max-w-[1200px] px-4 py-6 md:px-8 md:py-8">{children}</main>
      </div>
    </div>
  );
}
