import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, CheckCircle2, Printer, RefreshCw, TriangleAlert } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PAY_METHOD_CURRENCY, PAY_METHOD_LABEL } from "@/lib/labels";
import { formatBs, formatMinor, formatRate } from "@/lib/money";
import { useStore } from "@/lib/store";
import { confirmDialog, toastAlert, toastSuccess } from "@/lib/swal";
import { hasServer, request, staffFetch } from "@/lib/sync";
import type { PayMethod, ShiftReport, ZReport } from "@/lib/types";
import { cn } from "@/lib/utils";

const when = (ts: number) =>
  ts
    ? new Date(ts).toLocaleString("es-VE", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
    : "inicio";

const money = (minor: number, currency: "USD" | "VES") => (currency === "VES" ? formatBs(minor) : formatMinor(minor));

function expectedFor(report: ShiftReport, method: string) {
  const row = report.byMethod[method];
  const currency = PAY_METHOD_CURRENCY[method as PayMethod] ?? "USD";
  const base = currency === "VES" ? row.vesMinor : row.usdMinor;
  return { currency, expected: method === "efectivo_divisas" ? base - report.changeMinor : base };
}

function ReportBody({ report }: { report: ShiftReport }) {
  return (
    <div className="space-y-3 text-sm">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          ["Tickets", String(report.tickets)],
          ["Ventas", formatMinor(report.grossMinor)],
          ["Promedio", formatMinor(report.averageMinor)],
          ["Anulado", formatMinor(report.voids.amountMinor)],
        ].map(([label, value]) => (
          <div key={label} className="rounded-xl border p-3">
            <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
            <p className="num mt-1 text-lg font-semibold">{value}</p>
          </div>
        ))}
      </div>
      {(report.ivaMinor > 0 || report.igtfMinor > 0) && (
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
          <span>Base <b className="num">{formatMinor(report.baseMinor)}</b></span>
          <span>IVA <b className="num">{formatMinor(report.ivaMinor)}</b></span>
          {report.exentoMinor > 0 && <span>Exento <b className="num">{formatMinor(report.exentoMinor)}</b></span>}
          {report.igtfMinor > 0 && <span>IGTF <b className="num">{formatMinor(report.igtfMinor)}</b></span>}
        </div>
      )}
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
        {report.notas && <span>Notas {report.notas.first} → {report.notas.last} ({report.notas.count})</span>}
        {report.facturas && <span>Facturas {report.facturas.first} → {report.facturas.last} ({report.facturas.count})</span>}
        {report.rates.length > 0 && <span>Tasas {report.rates.map(formatRate).join(" · ")}</span>}
      </div>
      {report.fiscalPending.length > 0 && (
        <p className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <TriangleAlert className="h-4 w-4" /> {report.fiscalPending.length} factura(s) sin número de control todavía
        </p>
      )}
      {report.openTables > 0 && (
        <p className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <TriangleAlert className="h-4 w-4" /> Hay {report.openTables} mesa(s) abiertas: lo que no se ha cobrado no entra en este corte.
        </p>
      )}
    </div>
  );
}

export default function ShiftView() {
  const zReports = useStore((s) => s.zReports);
  const role = useStore((s) => s.session?.role);
  const [report, setReport] = useState<ShiftReport | null>(null);
  const [nextZ, setNextZ] = useState("");
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<ZReport | null>(null);

  const load = async () => {
    if (!hasServer()) return;
    const out = await staffFetch<{ report: ShiftReport; nextZ: string }>("/api/shift/x");
    if (out.ok) {
      setReport(out.report);
      setNextZ(out.nextZ);
    }
  };

  useEffect(() => {
    void load();
  }, [zReports[0]?.number]);

  if (!hasServer()) {
    return (
      <AppShell>
        <p className="py-20 text-center text-muted-foreground">El corte de caja necesita el servidor del local.</p>
      </AppShell>
    );
  }

  const methods = report
    ? Object.keys(report.byMethod).filter((m) => report.byMethod[m].count > 0 || counted[m])
    : [];

  const toMinor = (v: string) => Math.round((Number(v.replace(",", ".")) || 0) * 100);

  const closeZ = async () => {
    if (!report) return;
    const missing = methods.filter((m) => !counted[m]);
    const answer = await confirmDialog(
      `¿Cerrar el turno con el Corte Z N° ${nextZ}?`,
      missing.length
        ? `Faltan por contar: ${missing.map((m) => PAY_METHOD_LABEL[m as PayMethod] ?? m).join(", ")}. El corte no se puede deshacer.`
        : "El corte no se puede deshacer.",
      "Cerrar turno",
    );
    if (!answer.isConfirmed) return;
    setBusy(true);
    const payload: Record<string, number> = {};
    for (const m of methods) if (counted[m]) payload[m] = toMinor(counted[m]);
    const out = await request("shift.close", { counted: payload, note, force: report.tickets === 0 });
    setBusy(false);
    if (!out.ok) return toastAlert(out.error ?? "No se pudo cerrar");
    setCounted({});
    setNote("");
    const z = useStore.getState().zReports[0];
    setShown(z ?? null);
    toastSuccess(`Corte Z ${z?.number ?? ""} cerrado`);
  };

  const printX = async () => {
    const out = await request("shift.print_x");
    if (out.ok) toastSuccess("Corte X enviado a la impresora");
    else toastAlert(out.error ?? "No se pudo imprimir");
  };

  return (
    <AppShell>
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <Link to="/caja" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
              <ArrowLeft className="h-3.5 w-3.5" /> Caja
            </Link>
            <h1 className="display mt-1 text-2xl">Corte de caja</h1>
            {report && <p className="text-sm text-muted-foreground">Turno desde {when(report.fromAt)}</p>}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={load}>
              <RefreshCw className="h-4 w-4" /> Actualizar
            </Button>
            <Button variant="outline" size="sm" onClick={printX}>
              <Printer className="h-4 w-4" /> Imprimir X
            </Button>
          </div>
        </div>

        {shown && (
          <Card className="border-emerald-200">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <CheckCircle2 className="h-5 w-5 text-emerald-600" /> Corte Z N° {shown.number}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ReportBody report={shown} />
              <ArqueoTable z={shown} />
            </CardContent>
          </Card>
        )}

        {report && (
          <Card>
            <CardHeader>
              <CardTitle>Corte X · lo que va del turno</CardTitle>
            </CardHeader>
            <CardContent className="space-y-5">
              <ReportBody report={report} />

              <div>
                <p className="mb-2 text-sm font-semibold">Arqueo: cuenta lo que hay en caja</p>
                <div className="divide-y rounded-xl border">
                  {methods.length === 0 && <p className="p-3 text-sm text-muted-foreground">Sin cobros en este turno.</p>}
                  {methods.map((m) => {
                    const { currency, expected } = expectedFor(report, m);
                    const value = counted[m] ?? "";
                    const diff = value ? toMinor(value) - expected : null;
                    return (
                      <div key={m} className="grid grid-cols-[1fr_auto] items-center gap-3 p-3 lg:grid-cols-[1fr_140px_150px_110px]">
                        <div>
                          <p className="text-sm font-medium">{PAY_METHOD_LABEL[m as PayMethod] ?? m}</p>
                          <p className="text-[11px] text-muted-foreground">{report.byMethod[m].count} pago(s)</p>
                          {m === "pago_movil" && <AccountLines report={report} />}
                        </div>
                        <p className="num text-right text-sm text-muted-foreground">{money(expected, currency)}</p>
                        <Input
                          inputMode="decimal"
                          className="font-mono"
                          placeholder={currency === "VES" ? "Contado Bs." : "Contado USD"}
                          value={value}
                          onChange={(e) => setCounted((c) => ({ ...c, [m]: e.target.value }))}
                        />
                        <p
                          className={cn(
                            "num text-right text-sm font-semibold",
                            diff === null ? "text-muted-foreground" : diff === 0 ? "text-emerald-600" : "text-rose-600",
                          )}
                        >
                          {diff === null ? "—" : diff === 0 ? "cuadra" : `${diff > 0 ? "+" : ""}${money(diff, currency)}`}
                        </p>
                      </div>
                    );
                  })}
                </div>
                {report.changeMinor > 0 && (
                  <p className="mt-2 text-[11px] text-muted-foreground">
                    El efectivo USD esperado ya descuenta {formatMinor(report.changeMinor)} de vuelto entregado.
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <Input placeholder="Nota del cierre (opcional)" value={note} onChange={(e) => setNote(e.target.value)} />
                <Button variant="brand" disabled={busy || role === "waiter"} onClick={closeZ} className="shrink-0">
                  Cerrar turno · Z {nextZ}
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {zReports.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>Cortes Z anteriores</CardTitle>
            </CardHeader>
            <CardContent className="divide-y p-0">
              {zReports.slice(0, 30).map((z) => (
                <button
                  key={z.number}
                  onClick={() => setShown(z)}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-accent"
                >
                  <span className="num w-16 text-muted-foreground">{z.number}</span>
                  <span className="flex-1">{when(z.toAt)} · {z.by}</span>
                  <span className={cn("text-xs", z.arqueo.squared ? "text-emerald-600" : "text-rose-600")}>
                    {z.arqueo.squared ? "cuadrada" : "con diferencia"}
                  </span>
                  <span className="num w-24 text-right">{formatMinor(z.totalMinor)}</span>
                </button>
              ))}
            </CardContent>
          </Card>
        )}
      </div>
    </AppShell>
  );
}

/** Cuánto entró por Pago Móvil en cada cuenta del local. */
function AccountLines({ report }: { report: ShiftReport }) {
  return (
    <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
      {Object.entries(report.byAccount ?? {}).map(([id, a]) => (
        <li key={id}>
          {a.label} ({a.count}): <span className="num text-foreground">{money(a.vesMinor, "VES")}</span>
        </li>
      ))}
    </ul>
  );
}

function ArqueoTable({ z }: { z: ZReport }) {
  if (!z.arqueo.lines.length) return null;
  return (
    <div className="mt-4 divide-y rounded-xl border text-sm">
      {z.arqueo.lines.map((l) => (
        <div key={l.method} className="grid grid-cols-4 gap-2 px-3 py-2">
          <span>
            {PAY_METHOD_LABEL[l.method as PayMethod] ?? l.method}
            {l.method === "pago_movil" && <AccountLines report={z} />}
          </span>
          <span className="num text-right text-muted-foreground">{money(l.expectedMinor, l.currency)}</span>
          <span className="num text-right">{l.countedMinor === null ? "sin contar" : money(l.countedMinor, l.currency)}</span>
          <span
            className={cn(
              "num text-right font-semibold",
              l.diffMinor === null ? "text-muted-foreground" : l.diffMinor === 0 ? "text-emerald-600" : "text-rose-600",
            )}
          >
            {l.diffMinor === null ? "—" : l.diffMinor === 0 ? "cuadra" : money(l.diffMinor, l.currency)}
          </span>
        </div>
      ))}
    </div>
  );
}
