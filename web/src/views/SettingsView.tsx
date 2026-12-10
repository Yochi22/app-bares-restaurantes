import { useEffect, useRef, useState, type ReactNode } from "react";
import { CheckCircle2, DatabaseBackup, FileJson, KeyRound, Printer, Store, TriangleAlert } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useStore } from "@/lib/store";
import { toastAlert, toastSuccess } from "@/lib/swal";
import { hasServer, request, staffFetch } from "@/lib/sync";
import type { FiscalDriver, FiscalInfo, PrinterStatus, Settings } from "@/lib/types";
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
