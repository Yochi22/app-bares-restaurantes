import { useEffect, useState } from "react";
import { BadgeDollarSign } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { timeAgo } from "@/lib/labels";
import { formatBs, formatMinor, formatRate, rateInputValue, usdMinorToBsMinor } from "@/lib/money";
import { formatRateDate, isRateCurrent, isRateStale, parseRateInput, todayCaracas } from "@/lib/rate";
import { useStore } from "@/lib/store";
import { toastAlert, toastSuccess } from "@/lib/swal";
import { cn } from "@/lib/utils";

/**
 * La tasa BCV del día: la carga el gerente por la mañana y la ven todas las
 * cajas al instante (viaja en el estado compartido). Sin tasa, la caja solo
 * acepta divisas: nunca se inventa un número.
 */
export function FxRateCard() {
  const rate = useStore((s) => s.rate);
  const setRate = useStore((s) => s.setRate);
  const session = useStore((s) => s.session);
  const canEdit = session?.role === "manager" || session?.role === "admin";

  const [value, setValue] = useState(rate ? rateInputValue(rate.bsPerUsdMicro) : "");

  // La tasa puede llegar del servidor (otro dispositivo la cargó).
  useEffect(() => {
    if (rate) setValue(rateInputValue(rate.bsPerUsdMicro));
  }, [rate?.bsPerUsdMicro, rate?.date]);

  const preview = parseRateInput(value);
  const current = isRateCurrent(rate);
  const stale = isRateStale(rate);
  const exampleMicro = preview ? Math.round(preview * 10_000) : rate?.bsPerUsdMicro ?? 0;

  const save = () => {
    if (preview == null) {
      toastAlert("Escribe una tasa válida, por ejemplo 36,50");
      return;
    }
    setRate(preview);
    toastSuccess("Tasa del día guardada");
  };

  return (
    <section className="rounded-2xl border bg-card p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
            <BadgeDollarSign className="h-5 w-5" />
          </span>
          <div>
            <p className="font-semibold">Tasa BCV del día</p>
            <p className="text-xs text-muted-foreground">
              {rate ? (
                <>
                  <span className="font-mono font-semibold text-foreground">Bs. {formatRate(rate.bsPerUsdMicro)}</span> por USD ·{" "}
                  {rate.date === todayCaracas() ? "hoy" : formatRateDate(rate.date)} · {rate.updatedBy || "—"} (
                  {timeAgo(rate.updatedAt)})
                </>
              ) : (
                "Sin cargar: mientras tanto la caja solo acepta divisas."
              )}
            </p>
          </div>
        </div>
        <span
          className={cn(
            "rounded-full border px-2.5 py-1 text-[11px] font-semibold",
            current && "border-emerald-200 bg-emerald-50 text-emerald-700",
            stale && "border-amber-200 bg-amber-50 text-amber-800",
            !rate && "border-slate-200 bg-slate-50 text-slate-600",
          )}
        >
          {current ? "Al día" : stale ? "Tasa de otro día" : "Sin tasa"}
        </span>
      </div>

      {canEdit && (
        <div className="mt-4 flex flex-wrap items-end gap-2">
          <div className="min-w-[180px] flex-1">
            <label htmlFor="fx-rate" className="text-xs font-medium text-muted-foreground">
              Bolívares por dólar
            </label>
            <Input
              id="fx-rate"
              inputMode="decimal"
              placeholder="36,50"
              className="mt-1 font-mono"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") save();
              }}
            />
          </div>
          <Button onClick={save}>Guardar tasa</Button>
        </div>
      )}

      <p className="mt-3 text-xs text-muted-foreground">
        Ejemplo: una cuenta de <span className="font-mono">{formatMinor(1000)}</span> se cobra en{" "}
        <span className="font-mono font-semibold text-foreground">
          {formatBs(usdMinorToBsMinor(1000, exampleMicro))}
        </span>
        . Se guarda con cada pago: el ticket y la auditoría siempre muestran a qué tasa se cobró.
      </p>
    </section>
  );
}
