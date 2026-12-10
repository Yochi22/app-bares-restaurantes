import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { LogOut, Store, Wifi, WifiOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SoundToggle } from "@/components/SoundToggle";
import { ROLE_LABEL } from "@/lib/labels";
import {
  getServerInfo,
  isOnline,
  onSyncChange,
  pendingCommands,
} from "@/lib/sync";
import { useBusinessName } from "@/lib/branding";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

const RANK: Record<string, number> = {
  waiter: 1,
  cashier: 2,
  manager: 3,
  admin: 4,
};

const nav = [
  { to: "/mesero", label: "Salón", min: 1 },
  { to: "/caja", label: "Caja", min: 2 },
  { to: "/admin", label: "Gerencia", min: 3 },
];

export function TopBar() {
  const session = useStore((s) => s.session);
  const logout = useStore((s) => s.logout);
  const navigate = useNavigate();
  const location = useLocation();
  const businessName = useBusinessName("BarraLAN");
  const links = nav.filter((n) => (RANK[session?.role ?? ""] ?? 0) >= n.min);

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
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-3 py-3 sm:gap-4 sm:px-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground">
            <Store className="h-5 w-5" />
          </div>
          <div
            className={cn(
              "min-w-0 leading-tight",
              links.length > 1 && "hidden md:block",
            )}
          >
            <p className="truncate font-semibold">{businessName}</p>
            <p className="truncate text-xs text-muted-foreground">
              {session?.name}
            </p>
          </div>
        </div>

        {links.length > 1 && (
          <nav className="flex min-w-0 items-center gap-1 rounded-xl bg-muted p-1">
            {links.map((n) => (
              <Link
                key={n.to}
                to={n.to}
                className={cn(
                  "rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground",
                  location.pathname.startsWith(n.to) &&
                    "bg-background text-foreground shadow",
                )}
              >
                {n.label}
              </Link>
            ))}
          </nav>
        )}

        <div className="flex shrink-0 items-center gap-2 sm:gap-3">
          {pending > 0 && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
              {pending} por enviar
            </span>
          )}
          {server && (
            <span
              className={cn(
                "flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium",
                online
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                  : "border-amber-200 bg-amber-50 text-amber-800",
              )}
              title={
                online
                  ? "Sincronizado con el servidor del local"
                  : "Sin conexión: los cambios no se comparten"
              }
            >
              {online ? (
                <Wifi className="h-3 w-3" />
              ) : (
                <WifiOff className="h-3 w-3" />
              )}
              <span className={cn(online && "hidden sm:inline")}>
                {online ? "En línea" : "Sin conexión"}
              </span>
            </span>
          )}
          <SoundToggle className="hidden sm:inline-flex" />
          <Badge variant="secondary" className="hidden sm:inline-flex">
            {session ? ROLE_LABEL[session.role] : "—"}
          </Badge>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Salir"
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
