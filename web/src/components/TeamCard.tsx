import { useEffect, useState } from "react";
import { KeyRound, Loader2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useStore } from "@/lib/store";
import { hasServer, staffFetch } from "@/lib/sync";
import { swal, toastSuccess } from "@/lib/swal";
import { cn } from "@/lib/utils";

interface StaffUser {
  id: string;
  name: string;
  role: "admin" | "manager" | "cashier" | "waiter";
  active: boolean;
  lockedUntil: number;
}

const ROLE_LABEL: Record<StaffUser["role"], string> = {
  waiter: "Mesero",
  cashier: "Caja",
  manager: "Gerencia",
  admin: "Admin",
};

/** Personal del local: alta con PIN propio, cambio de PIN y baja (cierra sus sesiones). */
export function TeamCard() {
  const session = useStore((s) => s.session);
  const isAdmin = session?.role === "admin";
  const [users, setUsers] = useState<StaffUser[] | null>(null);
  const [name, setName] = useState("");
  const [role, setRole] = useState<StaffUser["role"]>("waiter");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = async () => {
    const res = await staffFetch<{ users: StaffUser[] }>("/api/staff/users");
    if (res.ok) setUsers(res.users);
  };

  useEffect(() => {
    if (hasServer()) void load();
  }, []);

  if (!hasServer()) return null;

  const act = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    setError("");
    const res = await staffFetch<{ users: StaffUser[] }>("/api/staff/users", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "No se pudo guardar");
      return false;
    }
    setUsers(res.users);
    toastSuccess(done);
    return true;
  };

  const create = async () => {
    if (await act({ action: "create", name: name.trim(), role, pin }, `${name.trim()} ya puede entrar`)) {
      setName("");
      setPin("");
    }
  };

  // El PIN nuevo se escribe en el propio aviso (fuera de cualquier diálogo Radix).
  const changePin = async (u: StaffUser) => {
    const res = await swal.fire({
      titleText: `Nuevo PIN para ${u.name}`,
      input: "password",
      inputAttributes: { inputmode: "numeric", maxlength: "8", autocomplete: "new-password" },
      inputValidator: (v) => (/^\d{4,8}$/.test(v ?? "") ? undefined : "De 4 a 8 dígitos (gerencia y administración: 6 a 8)"),
      showCancelButton: true,
      confirmButtonText: "Guardar",
      cancelButtonText: "Cancelar",
    });
    if (res.isConfirmed) await act({ action: "pin", id: u.id, pin: res.value }, "PIN cambiado · sus sesiones se cerraron");
  };

  const canTouch = (u: StaffUser) => isAdmin || u.role !== "admin";

  return (
    <section className="rounded-xl border bg-card p-5">
      <div className="flex items-baseline justify-between">
        <div>
          <p className="eyebrow">Equipo</p>
          <h2 className="mt-1 text-lg font-bold tracking-tight">Quién entra y con qué PIN</h2>
        </div>
        {users && <span className="num text-xs text-muted-foreground">{users.filter((u) => u.active).length} activos</span>}
      </div>

      <ul className="mt-4 divide-y">
        {!users && (
          <li className="flex items-center gap-2 py-3 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Cargando…
          </li>
        )}
        {users?.map((u) => (
          <li key={u.id} className={cn("flex items-center gap-3 py-2.5", !u.active && "opacity-50")}>
            <span className="flex h-8 w-8 items-center justify-center rounded-md bg-primary text-xs font-bold text-primary-foreground">
              {u.name.slice(0, 1).toUpperCase()}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{u.name}</p>
              <p className="text-xs text-muted-foreground">
                {ROLE_LABEL[u.role]}
                {u.lockedUntil > Date.now() && " · bloqueado por PIN errados"}
                {!u.active && " · desactivado"}
              </p>
            </div>
            {canTouch(u) && (
              <>
                <Button size="sm" variant="ghost" onClick={() => void changePin(u)} aria-label={`Cambiar PIN de ${u.name}`}>
                  <KeyRound className="h-4 w-4" />
                </Button>
                {u.name.toLowerCase() !== session?.name.toLowerCase() && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void act({ action: "active", id: u.id, active: !u.active }, u.active ? `${u.name} desactivado` : `${u.name} activado`)}
                  >
                    {u.active ? "Dar de baja" : "Reactivar"}
                  </Button>
                )}
              </>
            )}
          </li>
        ))}
      </ul>

      <form
        className="rule-dashed mt-3 grid gap-2 pt-4 sm:grid-cols-[1fr_auto_auto_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Input placeholder="Nombre (ej. Luis)" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} aria-label="Nombre" />
        <select
          value={role}
          onChange={(e) => setRole(e.target.value as StaffUser["role"])}
          aria-label="Rol"
          className="h-10 rounded-md border bg-background px-3 text-sm"
        >
          <option value="waiter">Mesero</option>
          <option value="cashier">Caja</option>
          <option value="manager">Gerencia</option>
          {isAdmin && <option value="admin">Admin</option>}
        </select>
        <Input
          placeholder="PIN"
          type="password"
          inputMode="numeric"
          autoComplete="new-password"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
          className="num sm:w-28"
          aria-label="PIN"
        />
        <Button type="submit" disabled={busy || name.trim().length < 2 || pin.length < 4}>
          <UserPlus className="h-4 w-4" /> Añadir
        </Button>
      </form>
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      <p className="mt-2 text-xs text-muted-foreground">
        Cada persona entra con su nombre y su PIN. Al cambiarle el PIN o darla de baja, se le cierra la sesión en todos los equipos.
      </p>
    </section>
  );
}
