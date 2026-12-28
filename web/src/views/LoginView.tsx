import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Delete, Loader2 } from "lucide-react";
import { useStore } from "@/lib/store";
import { getServerInfo, hasServer, onSyncChange, setupFirstAdmin, staffLogin } from "@/lib/sync";
import { BrandMark } from "@/components/BrandMark";
import { useBusinessName } from "@/lib/branding";
import type { Role } from "@/lib/types";
import { cn } from "@/lib/utils";

/** El nombre se recuerda en ESTE dispositivo; el PIN, nunca. */
const NAME_KEY = "barralan-staff-name";

export const HOME_BY_ROLE: Record<string, string> = {
  waiter: "/mesero",
  cashier: "/caja",
  manager: "/admin",
  admin: "/admin",
};

const RANK: Record<string, number> = { waiter: 1, cashier: 2, manager: 3, admin: 4 };

/** Rol mínimo de cada sección (igual que las rutas de App.tsx). */
function minRoleFor(path: string): string | null {
  if (path.startsWith("/admin")) return "manager";
  if (path.startsWith("/caja")) return "cashier";
  if (path.startsWith("/mesero")) return "waiter";
  return null;
}

/** Al recargar una página se vuelve a ella, si el rol alcanza; si no, a su inicio. */
function destination(role: string, from: string | undefined): string {
  const need = from ? minRoleFor(from) : null;
  if (from && need && (RANK[role] ?? 0) >= RANK[need]) return from;
  return HOME_BY_ROLE[role] ?? "/mesero";
}

const ROLE_LABEL: Record<string, string> = {
  waiter: "Mesero",
  cashier: "Caja",
  manager: "Gerencia",
  admin: "Administración",
};

function savedName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "del"];

export default function LoginView() {
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from;
  const session = useStore((s) => s.session);
  const localLogin = useStore((s) => s.login);
  const brandName = useBusinessName("BarraLAN");
  const [server, setServer] = useState(getServerInfo());
  const [name, setName] = useState(savedName);
  const [pin, setPin] = useState("");
  const [pin2, setPin2] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(false);

  useEffect(() => onSyncChange(() => setServer(getServerInfo())), []);

  // Ya hay sesión válida (el servidor lo confirmó): directo a su pantalla.
  useEffect(() => {
    if (session && HOME_BY_ROLE[session.role]) navigate(destination(session.role, from), { replace: true });
  }, [session, navigate, from]);

  const setup = Boolean(server?.needsSetup);
  const offline = !hasServer();

  const fail = (msg: string) => {
    setError(msg);
    setPin("");
    setShake(true);
    setTimeout(() => setShake(false), 400);
  };

  const submit = async (value: string) => {
    const who = name.trim();
    if (who.length < 2) return fail("Escribe tu nombre primero");
    if (setup && pin2 === null) {
      // Primer arranque: se pide el PIN dos veces.
      setPin2(value);
      setPin("");
      setError("");
      return;
    }
    if (setup && pin2 !== value) {
      setPin2(null);
      return fail("Los PIN no coinciden. Empieza de nuevo.");
    }
    setBusy(true);
    const res = setup ? await setupFirstAdmin(who, value) : await staffLogin(who, value);
    setBusy(false);
    if (!res.ok || !res.role) return fail(res.error ?? "No se pudo entrar");
    try {
      localStorage.setItem(NAME_KEY, who);
    } catch {
      /* sin almacenamiento se pierde el nombre, no la sesión */
    }
    navigate(destination(res.role, from), { replace: true });
  };

  const press = (key: string) => {
    if (busy) return;
    setError("");
    if (key === "del") return setPin((p) => p.slice(0, -1));
    const next = (pin + key).slice(0, 8);
    setPin(next);
    if (next.length === 8) void submit(next);
  };

  // Teclado físico en la caja.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") press("del");
      else if (e.key === "Enter" && pin.length >= (setup ? 6 : 4)) void submit(pin);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Sin servidor (solo para ver la interfaz): roles de demostración local.
  if (offline) {
    const enter = (role: Role) => {
      localLogin(role, name.trim() || ROLE_LABEL[role]);
      navigate(HOME_BY_ROLE[role]);
    };
    return (
      <Shell brand={brandName}>
        <p className="eyebrow text-amber-300/80">Sin servidor · modo vitrina</p>
        <h1 className="display mt-2 text-3xl text-white">¿Quién abre hoy?</h1>
        <p className="mt-2 text-sm text-white/60">
          Nada de lo que hagas aquí se guarda. Para operar de verdad arranca el servidor del local.
        </p>
        <div className="mt-6 grid grid-cols-3 gap-2">
          {(["waiter", "cashier", "manager"] as Role[]).map((r) => (
            <button
              key={r}
              onClick={() => enter(r)}
              className="rounded-lg border border-white/10 bg-white/5 py-4 text-sm font-semibold text-white hover:bg-white/10"
            >
              {ROLE_LABEL[r]}
            </button>
          ))}
        </div>
      </Shell>
    );
  }

  const title = setup ? (pin2 === null ? "Crea tu PIN de administrador" : "Repite el PIN") : "Tu PIN";

  return (
    <Shell brand={brandName}>
      {setup && (
        <p className="eyebrow mb-3 text-brand">Primer arranque · serás el administrador</p>
      )}
      <label htmlFor="staff-name" className="eyebrow text-white/50">
        Nombre
      </label>
      <input
        id="staff-name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          // Enter pasa al PIN: el teclado físico de la caja escribe dígitos a partir de ahí.
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        enterKeyHint="next"
        placeholder="Ana"
        maxLength={40}
        autoComplete="username"
        className="mt-1.5 w-full border-b-2 border-white/15 bg-transparent pb-2 text-2xl font-bold tracking-tight text-white placeholder:text-white/20 focus:border-brand focus:outline-none"
      />

      <div className="mt-8 flex items-end justify-between">
        <p className="eyebrow text-white/50">{title}</p>
        {busy && <Loader2 className="h-4 w-4 animate-spin text-white/60" />}
      </div>
      <div className={cn("mt-3 flex h-12 items-center gap-3", shake && "animate-[shake_0.35s]")} aria-live="polite">
        {Array.from({ length: Math.max(4, pin.length) }).map((_, i) => (
          <span
            key={i}
            className={cn(
              "h-3.5 w-3.5 rounded-full border-2 transition-colors",
              i < pin.length ? "border-brand bg-brand" : "border-white/25",
            )}
          />
        ))}
        <span className="sr-only">{pin.length} dígitos</span>
      </div>
      <p className={cn("min-h-5 text-sm", error ? "text-rose-300" : "text-white/40")}>
        {error || (setup ? "De 6 a 8 dígitos. No uses 123456 ni tu cumpleaños." : "Pídeselo a gerencia si no lo tienes.")}
      </p>

      <div className="mt-5 grid grid-cols-3 gap-2">
        {KEYS.map((k, i) =>
          k === "" ? (
            <button
              key={i}
              disabled={pin.length < (setup ? 6 : 4) || busy}
              onClick={() => void submit(pin)}
              className="h-16 rounded-lg bg-brand text-base font-bold text-brand-foreground transition active:scale-95 disabled:bg-white/5 disabled:text-white/25"
            >
              Entrar
            </button>
          ) : (
            <button
              key={i}
              onClick={() => press(k)}
              aria-label={k === "del" ? "Borrar" : k}
              className="num flex h-16 items-center justify-center rounded-lg bg-white/[0.06] text-2xl font-medium text-white transition hover:bg-white/10 active:scale-95"
            >
              {k === "del" ? <Delete className="h-5 w-5 text-white/70" /> : k}
            </button>
          ),
        )}
      </div>
    </Shell>
  );
}

function Shell({ brand, children }: { brand: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen bg-[#111318]">
      {/* Columna de marca: solo en pantallas de caja. */}
      <aside className="relative hidden flex-1 flex-col justify-between overflow-hidden p-12 lg:flex">
        <div className="flex items-center gap-2.5 text-white">
          <BrandMark />
          <span className="text-sm font-semibold tracking-tight">{brand}</span>
        </div>
        <div>
          <p className="display max-w-lg text-6xl text-white">
            La barra
            <br />
            <span className="text-white/35">no espera.</span>
          </p>
          <p className="mt-5 max-w-sm text-sm leading-relaxed text-white/50">
            Comandas, cobro en bolívares y divisas, y el cierre del día cuadrado al céntimo. Aunque se caiga el internet.
          </p>
        </div>
        <div className="num flex gap-6 text-xs text-white/30">
          <span>Bs · USD · Zelle · USDT</span>
          <span>Pago Móvil</span>
        </div>
        {/* Ticket de fondo: el motivo de la marca. */}
        <div className="ticket pointer-events-none absolute -right-10 top-24 w-64 rotate-6 rounded-t-md p-5 opacity-[0.08]">
          <div className="num space-y-2 text-sm text-black">
            <p>MESA 04 · RONDA 2</p>
            <p>2× Polar ........ 5,00</p>
            <p>1× Tequeños ..... 6,00</p>
            <p>1× Mojito ....... 7,00</p>
          </div>
        </div>
      </aside>
      <main className="flex w-full items-center justify-center p-6 lg:max-w-md lg:border-l lg:border-white/5 lg:bg-[#15181e]">
        <div className="w-full max-w-xs">
          <div className="mb-8 flex items-center gap-2.5 text-white lg:hidden">
            <BrandMark />
            <span className="truncate text-sm font-semibold tracking-tight">{brand}</span>
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
