import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { Palette, Plus, Smartphone, Trash2, Upload, CheckCircle2, DatabaseBackup, FileJson, KeyRound, Printer, Store, TriangleAlert } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { DEFAULT_BRAND, brandVars } from "@/lib/branding";
import { shrinkImage } from "@/lib/image";
import { useStore } from "@/lib/store";
import { toastAlert, toastSuccess } from "@/lib/swal";
import { hasServer, request, staffFetch } from "@/lib/sync";
import type { FiscalDriver, FiscalInfo, MobileAccount, PrinterStatus, Settings } from "@/lib/types";
import { cn } from "@/lib/utils";

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-semibold text-slate-700">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-muted-foreground">{hint}</span>}
    </label>
  );
}

function PrinterBadge({ status }: { status: PrinterStatus | null | undefined }) {
  if (!status) return <span className="text-[11px] text-muted-foreground">sin uso todavía</span>;
  return (
    <span className={cn("text-[11px] font-medium", status.ok ? "text-emerald-600" : "text-rose-600")}>
      {status.ok ? "imprimió" : status.error} · {new Date(status.at).toLocaleTimeString("es-VE", { hour: "2-digit", minute: "2-digit" })}
    </span>
  );
}

interface BackupInfo {
  last: { ok: boolean; at: number; file?: string; error?: string | null } | null;
  list: { name: string; bytes: number }[];
  every: number;
  mirror: boolean;
  encrypted: boolean;
}

function BackupCard() {
  const [info, setInfo] = useState<BackupInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    const out = await staffFetch<BackupInfo>("/api/backup");
    if (out.ok) setInfo(out);
  };
  useEffect(() => {
    void load();
  }, []);
  const now = async () => {
    setBusy(true);
    const out = await staffFetch<BackupInfo>("/api/backup", {});
    setBusy(false);
    if (out.ok) {
      setInfo(out);
      toastSuccess("Respaldo hecho");
    } else toastAlert(out.last?.error ?? out.error ?? "No se pudo respaldar");
  };
  if (!info) return null;
  const fmt = (ts: number) => new Date(ts).toLocaleString("es-VE", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="flex items-center gap-2"><DatabaseBackup className="h-4 w-4" /> Respaldos</CardTitle>
        <Button variant="outline" size="sm" disabled={busy} onClick={now}>
          {busy ? "Respaldando…" : "Respaldar ahora"}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex flex-wrap gap-2 text-[11px]">
          <span className="rounded-full bg-slate-100 px-2 py-0.5">{info.every ? `cada ${everyText(info.every)}` : "automático apagado"}</span>
          <span className={cn("rounded-full px-2 py-0.5", info.mirror ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800")}>
            {info.mirror ? "copia en segunda unidad" : "sin segunda unidad"}
          </span>
          <span className={cn("rounded-full px-2 py-0.5", info.encrypted ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800")}>
            {info.encrypted ? "cifrados" : "sin cifrar"}
          </span>
        </div>
        {info.last && (
          <p className={cn("text-xs", info.last.ok ? "text-muted-foreground" : "text-rose-600")}>
            Último: {fmt(info.last.at)} · {info.last.ok ? info.last.file : info.last.error}
          </p>
        )}
        {info.list.length > 0 && (
          <div className="max-h-40 divide-y overflow-y-auto rounded-xl border font-mono text-[11px]">
            {info.list.map((b) => (
              <div key={b.name} className="flex justify-between px-3 py-1.5">
                <span>{b.name}</span>
                <span className="text-muted-foreground">{Math.max(1, Math.round(b.bytes / 1024))} KB</span>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

const SWATCHES = ["#10b981", "#0f766e", "#1d4ed8", "#7c3aed", "#be185d", "#b91c1c", "#ea580c", "#f5b301", "#7c4a21", "#1f2937"];

/** Logo y color del local, con una muestra de cómo lo ve el cliente. */
function BrandCard({ business, onChange }: { business: Settings["business"]; onChange: (patch: Partial<Settings["business"]>) => void }) {
  const color = business.color || DEFAULT_BRAND;
  const onLogo = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      onChange({ logoUrl: await shrinkImage(file, { max: 400, keepAlpha: true }) });
    } catch {
      toastAlert("No se pudo leer esa imagen. Prueba con PNG o JPG.");
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Palette className="h-4 w-4" /> Imagen del local</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-6 sm:grid-cols-[1fr_220px]">
        <div className="space-y-5">
          <div>
            <p className="mb-2 text-sm font-medium">Logo</p>
            <div className="flex items-center gap-3">
              <span className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-xl border bg-white">
                {business.logoUrl ? <img src={business.logoUrl} alt="Logo del local" className="h-full w-full object-contain p-1" /> : <Store className="h-6 w-6 text-muted-foreground" />}
              </span>
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm hover:bg-accent">
                <Upload className="h-4 w-4" /> {business.logoUrl ? "Cambiar" : "Subir logo"}
                <input type="file" accept="image/*" className="hidden" aria-label="Subir logo" onChange={onLogo} />
              </label>
              {business.logoUrl && (
                <button type="button" className="text-sm font-medium text-destructive" onClick={() => onChange({ logoUrl: "" })}>Quitar</button>
              )}
            </div>
          </div>
          <div>
            <p className="mb-2 text-sm font-medium">Color</p>
            <div className="flex flex-wrap items-center gap-2">
              {SWATCHES.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Color ${c}`}
                  aria-pressed={c === color}
                  onClick={() => onChange({ color: c })}
                  className={cn("h-9 w-9 rounded-full border-2 border-white ring-1 ring-border", c === color && "ring-2 ring-foreground")}
                  style={{ backgroundColor: c }}
                />
              ))}
              <label className="flex h-9 cursor-pointer items-center gap-2 rounded-full border px-3 text-xs font-medium">
                Otro
                <input type="color" value={color} onChange={(e) => onChange({ color: e.target.value })} className="h-5 w-6 cursor-pointer border-0 bg-transparent p-0" />
              </label>
            </div>
          </div>
        </div>
        <div style={brandVars(color)} className="overflow-hidden rounded-xl border bg-background" aria-hidden>
          <div className="flex items-center gap-2 border-b bg-card p-3">
            <span className="flex h-8 w-8 items-center justify-center overflow-hidden rounded-lg border bg-white">
              {business.logoUrl ? <img src={business.logoUrl} alt="" className="h-full w-full object-contain p-0.5" /> : <Store className="h-4 w-4 text-brand" />}
            </span>
            <span className="truncate text-sm font-bold">{business.name}</span>
          </div>
          <div className="space-y-3 p-3">
            <p className="w-fit border-b-2 border-brand pb-1 text-xs font-semibold">Cócteles</p>
            <p className="flex h-9 items-center justify-center rounded-full bg-brand text-xs font-bold text-brand-foreground">Revisar y enviar</p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// Solo sugerencias al escribir: se puede poner cualquier banco.
const BANKS = [
  "Banesco", "Banco de Venezuela", "Mercantil", "BBVA Provincial", "BNC", "Bancamiga", "Banplus", "Bancaribe", "Banco Exterior",
  "BFC", "Banco del Tesoro", "Banco Plaza", "Venezolano de Crédito", "100% Banco", "Banco Activo", "Bancrecer", "Banco Caroní",
  "Sofitasa", "DelSur", "Mi Banco", "R4",
];

/** Cuentas donde el local recibe Pago Móvil: la caja elige una en cada cobro. */
function MobileAccountsCard({ accounts, onChange }: { accounts: MobileAccount[]; onChange: (accounts: MobileAccount[]) => void }) {
  const set = (index: number, patch: Partial<MobileAccount>) => onChange(accounts.map((a, i) => (i === index ? { ...a, ...patch } : a)));
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Smartphone className="h-4 w-4" /> Cuentas de Pago Móvil</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-xs text-muted-foreground">
          Al cobrar un Pago Móvil, la caja elige a cuál llegó. Quitar o cambiar una cuenta no altera los cobros ya hechos.
        </p>
        <datalist id="bancos">{BANKS.map((b) => <option key={b} value={b} />)}</datalist>
        {accounts.map((a, i) => (
          <div key={a.id || i} className="grid items-end gap-2 rounded-xl border p-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
            <Field label="Banco">
              <Input list="bancos" placeholder="Banesco" maxLength={40} value={a.bank} onChange={(e) => set(i, { bank: e.target.value })} />
            </Field>
            <Field label="Teléfono">
              <Input inputMode="tel" placeholder="0414-1234567" maxLength={20} value={a.phone} onChange={(e) => set(i, { phone: e.target.value })} />
            </Field>
            <Field label="Cédula o RIF">
              <Input placeholder="V-12345678" maxLength={15} value={a.document} onChange={(e) => set(i, { document: e.target.value.toUpperCase() })} />
            </Field>
            <Button variant="ghost" size="icon" aria-label={`Quitar cuenta ${a.bank}`} onClick={() => onChange(accounts.filter((_, k) => k !== i))}>
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        ))}
        <Button
          variant="outline"
          size="sm"
          disabled={accounts.length >= 20}
          onClick={() => onChange([...accounts, { id: `pm-${Date.now().toString(36)}`, bank: "", phone: "", document: "" }])}
        >
          <Plus className="h-4 w-4" /> Añadir cuenta
        </Button>
      </CardContent>
    </Card>
  );
}

export default function SettingsView() {
  const settings = useStore((s) => s.settings);
  const printStatus = useStore((s) => s.printStatus);
  const fiscalInfo = useStore((s) => s.fiscal);
  const role = useStore((s) => s.session?.role);
  const isAdmin = role === "admin";

  const [form, setForm] = useState<Settings | null>(settings);
  const [saving, setSaving] = useState(false);
  const [token, setToken] = useState("");
  const [fiscal, setFiscal] = useState<FiscalInfo | null>(fiscalInfo);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!form && settings) setForm(settings);
  }, [settings, form]);
  useEffect(() => setFiscal(fiscalInfo), [fiscalInfo]);

  if (!hasServer()) {
    return (
      <AppShell>
        <p className="py-20 text-center text-muted-foreground">Los ajustes se guardan en el servidor del local.</p>
      </AppShell>
    );
  }
  if (!form) return <AppShell>{null}</AppShell>;

  const business = form.business;
  const printers = form.printers ?? { kitchen: "", receipt: "", receiptCopies: 1 };
  const f = form.fiscal!;
  const setBusiness = (patch: Partial<Settings["business"]>) => setForm({ ...form, business: { ...business, ...patch } });
  const setPrinters = (patch: Partial<typeof printers>) => setForm({ ...form, printers: { ...printers, ...patch } });
  const setFiscalForm = (patch: Partial<typeof f>) => setForm({ ...form, fiscal: { ...f, ...patch } });

  const save = async () => {
    setSaving(true);
    const out = await request("settings.update", { settings: form });
    setSaving(false);
    if (out.ok) {
      setForm(useStore.getState().settings);
      toastSuccess("Ajustes guardados");
    } else toastAlert(out.error ?? "No se pudo guardar");
  };

  const testPrinter = async (kind: "kitchen" | "receipt") => {
    const out = await staffFetch("/api/print/test", { kind });
    if (out.ok) toastSuccess("La impresora respondió");
    else toastAlert(out.error ?? "La impresora no respondió (¿guardaste los ajustes?)");
  };

  const uploadProfile = async (file: File) => {
    let profile: unknown;
    try {
      profile = JSON.parse(await file.text());
    } catch {
      return toastAlert("El archivo no es un JSON válido");
    }
    const out = await staffFetch<{ fiscal: FiscalInfo }>("/api/fiscal/profile", { profile });
    if (out.ok) {
      setFiscal(out.fiscal);
      toastSuccess("Perfil de la imprenta cargado");
    } else toastAlert(out.error ?? "Perfil rechazado");
  };

  const saveToken = async () => {
    const out = await staffFetch<{ fiscal: FiscalInfo }>("/api/fiscal/token", { token });
    if (out.ok) {
      setToken("");
      setFiscal(out.fiscal);
      toastSuccess("Token guardado cifrado");
    } else toastAlert(out.error ?? "Token rechazado");
  };

  const retry = async () => {
    const out = await staffFetch<{ retried: number }>("/api/fiscal/retry", {});
    if (out.ok) toastSuccess(out.retried ? `Reintentando ${out.retried} factura(s)` : "No hay facturas con error");
  };

  const ready =
    f.driver === "imprenta_digital" ? Boolean(fiscal?.profile && fiscal?.hasToken) : Boolean(fiscal?.spool);

  return (
    <AppShell>
      <div className="mx-auto max-w-3xl space-y-6">
        <div>
          <p className="eyebrow">Gerencia</p>
          <h1 className="display mt-1 text-2xl">Ajustes del local</h1>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Store className="h-4 w-4" /> Datos del local</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Nombre en el ticket">
              <Input value={business.name} onChange={(e) => setBusiness({ name: e.target.value })} />
            </Field>
            <Field label="RIF" hint="Formato J-12345678-9">
              <Input value={business.rif ?? ""} onChange={(e) => setBusiness({ rif: e.target.value.toUpperCase() })} />
            </Field>
            <Field label="Dirección">
              <Input value={business.address ?? ""} onChange={(e) => setBusiness({ address: e.target.value })} />
            </Field>
            <Field label="Teléfono">
              <Input value={business.phone ?? ""} onChange={(e) => setBusiness({ phone: e.target.value })} />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Pie del ticket">
                <Input value={business.footer ?? ""} onChange={(e) => setBusiness({ footer: e.target.value })} />
              </Field>
            </div>
          </CardContent>
        </Card>

        <BrandCard business={business} onChange={setBusiness} />

        <MobileAccountsCard accounts={form.mobileAccounts ?? []} onChange={(mobileAccounts) => setForm({ ...form, mobileAccounts })} />

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Printer className="h-4 w-4" /> Impresoras térmicas</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-xs text-muted-foreground">
              Impresoras de red de 80 mm (ESC/POS, puerto 9100). Deja vacío lo que no uses.
            </p>
            {(["kitchen", "receipt"] as const).map((kind) => (
              <div key={kind} className="grid items-end gap-2 sm:grid-cols-[1fr_auto]">
                <Field label={kind === "kitchen" ? "Cocina / barra (comandas)" : "Caja (tickets y cortes)"}>
                  <Input
                    className="font-mono"
                    placeholder="192.168.1.50:9100"
                    value={printers[kind]}
                    onChange={(e) => setPrinters({ [kind]: e.target.value.trim() })}
                  />
                </Field>
                <div className="flex items-center gap-3 pb-1">
                  <PrinterBadge status={printStatus?.[kind]} />
                  <Button variant="outline" size="sm" disabled={!settings?.printers?.[kind]} onClick={() => testPrinter(kind)}>
                    Probar
                  </Button>
                </div>
              </div>
            ))}
            <Field label="Copias del ticket de cobro">
              <Input
                type="number"
                min={0}
                max={3}
                className="w-24"
                value={printers.receiptCopies}
                onChange={(e) => setPrinters({ receiptCopies: Number(e.target.value) })}
              />
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><FileJson className="h-4 w-4" /> Facturación SENIAT</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-xs text-muted-foreground">
              Sin este módulo el local emite Nota de Consumo (no fiscal). Para facturar necesitas una imprenta digital
              autorizada o una impresora fiscal homologada.
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Medio de emisión">
                <select
                  className="h-9 w-full rounded-lg border border-input bg-background px-2 text-sm"
                  value={f.driver}
                  onChange={(e) => setFiscalForm({ driver: e.target.value as FiscalDriver })}
                >
                  <option value="imprenta_digital">Imprenta digital (API)</option>
                  <option value="impresora_fiscal">Impresora fiscal</option>
                </select>
              </Field>
              <Field label="Serie de facturas">
                <Input value={f.series} maxLength={3} onChange={(e) => setFiscalForm({ series: e.target.value.toUpperCase() })} />
              </Field>
              <Field label="IVA general (%)">
                <Input
                  type="number"
                  value={f.ivaBps / 100}
                  onChange={(e) => setFiscalForm({ ivaBps: Math.round(Number(e.target.value) * 100) })}
                />
              </Field>
              <Field label="IGTF sobre pagos en divisas (%)">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-emerald-600"
                    checked={f.igtfEnabled}
                    onChange={(e) => setFiscalForm({ igtfEnabled: e.target.checked })}
                  />
                  <Input
                    type="number"
                    className="w-24"
                    value={f.igtfBps / 100}
                    onChange={(e) => setFiscalForm({ igtfBps: Math.round(Number(e.target.value) * 100) })}
                  />
                </div>
              </Field>
            </div>

            {f.driver === "imprenta_digital" ? (
              <div className="space-y-3 rounded-xl border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold">1. Perfil de la imprenta</p>
                    <p className="text-[11px] text-muted-foreground">
                      {fiscal?.profile ? `Cargado: ${fiscal.profile}` : "Archivo JSON con el endpoint y el formato del proveedor."}
                    </p>
                  </div>
                  <input
                    ref={fileRef}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void uploadProfile(file);
                      e.target.value = "";
                    }}
                  />
                  <Button variant="outline" size="sm" disabled={!isAdmin} onClick={() => fileRef.current?.click()}>
                    Subir perfil
                  </Button>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold">2. Token de la imprenta</p>
                    <p className="mb-1 text-[11px] text-muted-foreground">
                      {fiscal?.hasToken ? "Guardado cifrado. Pega uno nuevo solo si cambió." : "Lo entrega el proveedor al contratar."}
                    </p>
                    <Input
                      type="password"
                      autoComplete="off"
                      placeholder="token"
                      value={token}
                      disabled={!isAdmin}
                      onChange={(e) => setToken(e.target.value)}
                    />
                  </div>
                  <Button variant="outline" size="sm" disabled={!isAdmin || token.trim().length < 8} onClick={saveToken}>
                    <KeyRound className="h-4 w-4" /> Guardar
                  </Button>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border p-4 text-sm">
                <p className="font-semibold">Impresora fiscal</p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {fiscal?.spool
                    ? "Conectada: cada factura se deja en la carpeta de la impresora."
                    : "Falta conectar: instala el programa de la impresora y arranca BarraLAN con la carpeta que vigila (ver docs/SENIAT.md)."}
                </p>
              </div>
            )}

            <div
              className={cn(
                "flex flex-wrap items-center justify-between gap-3 rounded-xl p-3 text-sm",
                f.enabled ? "bg-emerald-50 text-emerald-900" : "bg-slate-100 text-slate-700",
              )}
            >
              <div className="flex items-center gap-2">
                {ready ? <CheckCircle2 className="h-4 w-4" /> : <TriangleAlert className="h-4 w-4" />}
                <span>
                  {f.enabled ? "Facturación activa" : "Facturación apagada (Nota de Consumo)"}
                  {!ready && " · falta configurar el medio de emisión"}
                </span>
              </div>
              <label className="flex items-center gap-2 text-xs font-semibold">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-emerald-600"
                  checked={f.enabled}
                  disabled={!isAdmin}
                  onChange={(e) => setFiscalForm({ enabled: e.target.checked })}
                />
                Activar (solo admin)
              </label>
            </div>
            {fiscal?.last && (
              <p className={cn("text-[11px]", fiscal.last.ok ? "text-muted-foreground" : "text-rose-600")}>
                Último envío: {fiscal.last.number} · {fiscal.last.ok ? "emitida" : fiscal.last.error}
                {!fiscal.last.ok && (
                  <button className="ml-2 font-semibold underline" onClick={retry}>
                    Reintentar
                  </button>
                )}
              </p>
            )}
          </CardContent>
        </Card>

        <BackupCard />

        <div className="sticky bottom-4 flex justify-end">
          <Button variant="brand" size="lg" disabled={saving} onClick={save}>
            {saving ? "Guardando…" : "Guardar ajustes"}
          </Button>
        </div>
      </div>
    </AppShell>
  );
}

function everyText(minutes: number) {
  if (minutes % 1440 === 0) return minutes === 1440 ? "día" : `${minutes / 1440} días`;
  if (minutes % 60 === 0) return minutes === 60 ? "hora" : `${minutes / 60} horas`;
  return `${minutes} min`;
}
