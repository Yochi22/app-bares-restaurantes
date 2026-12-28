import { useEffect, useState } from "react";
import { Check, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatBs, formatMinor, usdMinorToBsMinor } from "@/lib/money";
import { perPerson } from "@/lib/shares";
import type { Guest } from "@/lib/types";
import { cn } from "@/lib/utils";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  totalMinor: number;
  rateMicro: number | null;
  guests: Guest[];
  /** Personas marcadas al abrir. */
  initial: string[];
  /** Quien divide no se puede quitar a sí mismo. */
  fixed?: string;
  confirmLabel: string;
  onConfirm: (guestIds: string[], extra: number) => void | Promise<void>;
}

/** Elegir entre quiénes se divide un ítem o la cuenta, viendo cuánto toca a cada uno. */
export function SplitDialog({ open, onOpenChange, title, description, totalMinor, rateMicro, guests, initial, fixed, confirmLabel, onConfirm }: Props) {
  const [picked, setPicked] = useState<string[]>(initial);
  const [extra, setExtra] = useState(0);
  const [busy, setBusy] = useState(false);
  // Se reinicia solo al abrir: un cambio en vivo de la mesa no borra lo elegido.
  useEffect(() => {
    if (!open) return;
    setPicked(initial);
    setExtra(initial.length < 2 ? 2 - initial.length : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const chosen = picked.filter((id) => guests.some((g) => g.id === id));
  const people = chosen.length + extra;
  const each = perPerson(totalMinor, people);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          {guests.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {guests.map((g) => {
                const on = chosen.includes(g.id);
                return (
                  <button
                    key={g.id}
                    type="button"
                    aria-pressed={on}
                    disabled={g.id === fixed}
                    onClick={() => setPicked(on ? chosen.filter((id) => id !== g.id) : [...chosen, g.id])}
                    className={cn(
                      "flex h-11 items-center gap-1.5 rounded-full border px-4 text-sm font-medium transition-colors",
                      on ? "border-primary bg-primary text-primary-foreground" : "bg-card",
                    )}
                  >
                    {on && <Check className="h-4 w-4" />} {g.name}
                    {g.id === fixed ? " (tú)" : ""}
                  </button>
                );
              })}
            </div>
          )}
          <div className="flex items-center justify-between gap-3 rounded-xl border p-3">
            <span className="text-sm">
              Personas sin celular
              <span className="block text-xs text-muted-foreground">Que no aparecen en la lista</span>
            </span>
            <span className="flex items-center gap-1">
              <Button size="icon" variant="outline" className="h-11 w-11 rounded-full" aria-label="Quitar persona" disabled={extra === 0} onClick={() => setExtra(extra - 1)}>
                <Minus className="h-4 w-4" />
              </Button>
              <span className="num w-8 text-center text-lg font-semibold" aria-live="polite">{extra}</span>
              <Button size="icon" variant="outline" className="h-11 w-11 rounded-full" aria-label="Añadir persona" disabled={people >= 20} onClick={() => setExtra(extra + 1)}>
                <Plus className="h-4 w-4" />
              </Button>
            </span>
          </div>
        </div>
        <div className="flex items-baseline justify-between border-t pt-3">
          <span className="text-sm font-semibold">
            {people < 2 ? "Elige al menos dos personas" : `Cada quien paga (entre ${people})`}
          </span>
          {people >= 2 && (
            <span className="num text-right text-xl font-semibold">
              {formatMinor(each)}
              {rateMicro && <span className="block text-sm font-normal text-muted-foreground">{formatBs(usdMinorToBsMinor(each, rateMicro))}</span>}
            </span>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" className="h-12" onClick={() => onOpenChange(false)}>
            Volver
          </Button>
          <Button
            variant="brand"
            className="h-12"
            disabled={people < 2 || busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm(chosen, extra);
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
