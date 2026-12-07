import type { ReactNode } from "react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronRight, LineChart, Settings2, ShieldCheck, Store, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useStore } from "@/lib/store";
import type { Role } from "@/lib/types";

const roles: { role: Role; label: string; desc: string; icon: ReactNode; path: string }[] = [
  { role: "waiter", label: "Mesero", desc: "Atiende las mesas y los pedidos", icon: <User className="h-5 w-5" />, path: "/mesero" },
  { role: "cashier", label: "Cajero", desc: "Cobra y cierra la caja", icon: <ShieldCheck className="h-5 w-5" />, path: "/caja" },
  { role: "manager", label: "Administrador", desc: "Gestiona el menú y el negocio", icon: <LineChart className="h-5 w-5" />, path: "/admin" },
];

/** El nombre de quien opera se recuerda en ESTE dispositivo (no hay contraseña). */
const NAME_KEY = "barralan-staff-name";

function savedName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

export default function LoginView() {
  const login = useStore((s) => s.login);
  const navigate = useNavigate();
  const [name, setName] = useState(savedName);

  const enter = (role: Role, label: string, path: string) => {
    // Sin nombre, el equipo se identifica por el rol (como antes).
    const who = name.trim().slice(0, 40) || label;
    try {
      localStorage.setItem(NAME_KEY, who);
    } catch {
      /* sin almacenamiento se pierde el nombre, no el turno */
    }
    login(role, who);
    navigate(path);
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-emerald-50 via-background to-slate-50 p-4">
      <div className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-lg">
            <Store className="h-8 w-8" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Bienvenido</h1>
            <p className="text-sm text-muted-foreground">¿Quién va a operar hoy?</p>
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="staff-name" className="text-sm font-medium">
            ¿Cómo te llamas?
          </label>
          <Input
            id="staff-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ana"
            maxLength={40}
            autoComplete="off"
          />
          <p className="text-xs text-muted-foreground">
            Se guarda en la auditoría y en las mesas que atiendes. Sin contraseña: este equipo es de confianza.
          </p>
        </div>

        <div className="grid gap-3">
          {roles.map((r) => (
            <Card
              key={r.role}
              className="cursor-pointer transition-shadow hover:shadow-md"
              onClick={() => enter(r.role, r.label, r.path)}
            >
              <CardContent className="flex items-center gap-4 p-4">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                  {r.icon}
                </div>
                <div className="flex-1">
                  <p className="font-semibold">{r.label}</p>
                  <p className="text-sm text-muted-foreground">{r.desc}</p>
                </div>
                <ChevronRight className="h-5 w-5 text-muted-foreground" />
              </CardContent>
            </Card>
          ))}
        </div>

        <Button variant="ghost" className="w-full" onClick={() => navigate("/setup")}>
          <Settings2 className="h-4 w-4" /> Configurar nuevo local
        </Button>
        <p className="text-center text-xs text-muted-foreground">
          Vista de cliente: <code className="font-mono text-emerald-700">/m/:mesaId</code>
        </p>
      </div>
    </div>
  );
}
