import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { LogOut, Store, Wifi, WifiOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SoundToggle } from "@/components/SoundToggle";
import { ROLE_LABEL } from "@/lib/labels";
import { getServerInfo, isOnline, onSyncChange, pendingCommands } from "@/lib/sync";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

const nav = [
  { to: "/mesero", label: "Salón" },
  { to: "/caja", label: "Caja" },
  { to: "/admin", label: "Gerencia" },
];

export function TopBar() {
  const session = useStore((s) => s.session);
  const logout = useStore((s) => s.logout);
  const navigate = useNavigate();
  const location = useLocation();

  const [online, setOnline] = useState(isOnline());
  const [server, setServer] = useState(getServerInfo());
  const [pending, setPending] = useState(pendingCommands());
  useEffect(
    () =>
      onSyncChange(() => {
        setOnline(isOnline());
        setServer(getServerInfo());
        setPending(pendingCommands());
      }),
    [],
  );

  return (
    <header className="sticky top-0 z-40 border-b bg-background/80 backdrop-blur">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-primary-foreground">
            <Store className="h-5 w-5" />
          </div>
          <div className="leading-tight">
            <p className="font-semibold">BarraLAN POS</p>
            <p className="text-xs text-muted-foreground">Caja Central</p>
          </div>
        </div>

        <nav className="flex items-center gap-1 rounded-xl bg-muted p-1">
          {nav.map((n) => (
            <Link
              key={n.to}
              to={n.to}
              className={cn(
                "rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground",
                location.pathname.startsWith(n.to) && "bg-background text-foreground shadow",
              )}
            >
              {n.label}
            </Link>
          ))}
        </nav>

        <div className="flex items-center gap-3">
          {pending > 0 && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
              {pending} por enviar
            </span>
          )}
          {server && (
            <span
              className={cn(
                "hidden items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium sm:flex",
                online
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                  : "border-amber-200 bg-amber-50 text-amber-800",
              )}
              title={online ? "Sincronizado con el servidor del local" : "Sin conexión: los cambios no se comparten"}
            >
              {online ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
              {online ? "En línea" : "Sin conexión"}
            </span>
          )}
          <SoundToggle className="hidden sm:inline-flex" />
          <Badge variant="secondary">{session ? ROLE_LABEL[session.role] : "—"}</Badge>
          <span className="hidden text-sm text-muted-foreground sm:inline">{session?.name}</span>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => {
              logout();
              navigate("/login");
            }}
          >
            <LogOut className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </header>
  );
}
