import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CreditCard,
  Globe,
  LayoutGrid,
  Palette,
  ReceiptText,
  Store,
  Users,
  UtensilsCrossed,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { accentPresets, useBranding } from "@/lib/branding";
import { useStore } from "@/lib/store";
import { toastSuccess } from "@/lib/swal";
import { cn } from "@/lib/utils";

const steps = [
  { label: "Licencia", icon: <CreditCard className="h-4 w-4" /> },
  { label: "Identidad", icon: <Palette className="h-4 w-4" /> },
  { label: "Moneda", icon: <Globe className="h-4 w-4" /> },
  { label: "Catálogo", icon: <UtensilsCrossed className="h-4 w-4" /> },
  { label: "Personal", icon: <Users className="h-4 w-4" /> },
  { label: "Mesas", icon: <LayoutGrid className="h-4 w-4" /> },
  { label: "Conexión", icon: <Globe className="h-4 w-4" /> },
  { label: "Fiscal", icon: <ReceiptText className="h-4 w-4" /> },
];

const descriptions = [
  "Activa tu licencia por sucursal.",
  "Nombre, logo y color de acento de tu local.",
  "Moneda base e impuestos (IVA/IGTF).",
  "Importa tu catálogo de productos.",
  "Crea el personal y sus roles.",
  "Define tus mesas y genera los QR.",
  "Conecta el dominio y el túnel de Cloudflare.",
  "Activa el add-on fiscal SENIAT (opcional).",
];

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" onClick={() => onChange(!checked)} className="flex w-full items-center justify-between rounded-xl border p-3 text-sm">
      <span className="font-medium">{label}</span>
      <span className={cn("relative h-6 w-11 rounded-full p-0.5 transition", checked ? "bg-primary" : "bg-muted")}>
        <span className={cn("block h-5 w-5 rounded-full bg-white shadow transition-transform", checked ? "translate-x-5" : "")} />
      </span>
    </button>
  );
}

export default function OnboardingView() {
  const navigate = useNavigate();
  const branding = useBranding();
  const mesas = useStore((s) => s.mesas);
  const addMesa = useStore((s) => s.addMesa);
  const [step, setStep] = useState(0);
  const [licenseKey, setLicenseKey] = useState("");
  const [name, setName] = useState(branding.name);
  const [accent, setAccent] = useState(branding.accentHsl);
  const [baseCurrency, setBaseCurrency] = useState("USD");
  const [iva, setIva] = useState(true);
  const [igtf, setIgtf] = useState(false);
  const [tableCount, setTableCount] = useState(8);
  const [domain, setDomain] = useState("m.tu-bar.tuapp.ve");
  const [tunnelToken, setTunnelToken] = useState("");
  const [fiscal, setFiscal] = useState(false);

  const next = () => setStep((s) => Math.min(s + 1, steps.length - 1));
  const back = () => setStep((s) => Math.max(s - 1, 0));

  const activateLicense = () => {
    if (licenseKey.trim().length < 8) return;
    branding.setLicensed(true);
    toastSuccess("Licencia activada");
  };

  const finish = () => {
    branding.setBranding(name, accent);
    const target = Math.max(1, Math.round(tableCount) || 1);
    const numbered = mesas.filter((m) => /^\d+$/.test(m.stationId)).length;
    for (let i = numbered; i < target; i += 1) {
      // El store asigna el número de estación y la etiqueta "Mesa NN".
      addMesa({ label: "", zone: "Salón", capacity: 4 });
    }
    toastSuccess("Local configurado");
    navigate("/login");
  };

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <header className="border-b bg-background/80 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-primary-foreground">
            <Store className="h-5 w-5" />
          </div>
          <div>
            <p className="font-semibold">Configuración inicial</p>
            <p className="text-xs text-muted-foreground">Paso {step + 1} de {steps.length}</p>
          </div>
        </div>
        <div className="mx-auto flex max-w-3xl gap-1 overflow-x-auto px-4 pb-3">
          {steps.map((s, i) => (
            <div key={s.label} className={cn("flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium", i === step ? "bg-primary text-primary-foreground" : i < step ? "bg-emerald-100 text-emerald-700" : "bg-muted text-muted-foreground")}>
              {i < step ? <Check className="h-3 w-3" /> : s.icon}
              <span className="hidden sm:inline">{s.label}</span>
            </div>
          ))}
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6">
        <Card>
          <CardHeader>
            <CardTitle>{steps[step].label}</CardTitle>
            <CardDescription>{descriptions[step]}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {step === 0 && (
              <div className="space-y-3">
                <label className="text-sm font-medium">Clave de licencia</label>
                <Input value={licenseKey} onChange={(e) => setLicenseKey(e.target.value)} placeholder="BARRA-XXXX-XXXX-XXXX" className="font-mono" />
                <Button onClick={activateLicense} disabled={licenseKey.trim().length < 8}>Activar licencia</Button>
                <p className="text-xs text-muted-foreground">Se valida offline con gracia. Una clave por sucursal.</p>
              </div>
            )}

            {step === 1 && (
              <div className="space-y-4">
                <div>
                  <label className="text-sm font-medium">Nombre comercial</label>
                  <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Tu Barra Favorita" />
                </div>
                <div>
                  <label className="text-sm font-medium">Color de acento</label>
                  <div className="flex gap-2">
                    {accentPresets.map((p) => (
                      <button key={p.hex} onClick={() => setAccent(p.hsl)} title={p.name} className={cn("h-10 w-10 rounded-full border-2 transition", accent === p.hsl ? "border-foreground" : "border-transparent")} style={{ backgroundColor: p.hex }} />
                    ))}
                  </div>
                </div>
                <div className="rounded-xl border p-3">
                  <p className="text-xs text-muted-foreground">Vista previa</p>
                  <p className="text-sm font-semibold" style={{ color: accentPresets.find((p) => p.hsl === accent)?.hex }}>
                    {name || "Tu Barra Favorita"}
                  </p>
                </div>
              </div>
            )}

            {step === 2 && (
              <div className="space-y-4">
                <div>
                  <label className="text-sm font-medium">Moneda base</label>
                  <div className="grid grid-cols-2 gap-2">
                    {[{ id: "USD", label: "$ USD" }, { id: "VES", label: "Bs. VES" }].map((c) => (
                      <button key={c.id} onClick={() => setBaseCurrency(c.id)} className={cn("rounded-xl border p-3 text-sm font-semibold", baseCurrency === c.id ? "border-primary bg-emerald-50" : "bg-card hover:bg-accent")}>{c.label}</button>
                    ))}
                  </div>
                </div>
                <Toggle label="IVA 16%" checked={iva} onChange={setIva} />
                <Toggle label="IGTF 3%" checked={igtf} onChange={setIgtf} />
              </div>
            )}

            {step === 3 && (
              <div className="space-y-3">
                <div className="rounded-xl border border-dashed p-6 text-center">
                  <UtensilsCrossed className="mx-auto h-8 w-8 text-muted-foreground" />
                  <p className="mt-2 text-sm font-medium">Importa tu catálogo</p>
                  <p className="text-xs text-muted-foreground">CSV o Excel con categorías, productos, precios y fotos.</p>
                  <Button variant="outline" size="sm" className="mt-3" onClick={() => toastSuccess("Importación disponible próximamente")}>Subir archivo</Button>
                </div>
                <p className="text-xs text-muted-foreground">Por ahora se usa el catálogo de ejemplo (12 productos, 4 categorías).</p>
              </div>
            )}

            {step === 4 && (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">Crea el dueño/admin, cajeros y meseros con su PIN.</p>
                {[
                  { role: "admin", label: "Dueño / Admin" },
                  { role: "cashier", label: "Cajero" },
                  { role: "waiter", label: "Mesero" },
                ].map((r) => (
                  <div key={r.role} className="flex items-center justify-between rounded-xl border p-3">
                    <span className="text-sm font-medium">{r.label}</span>
                    <Badge variant="secondary" className="capitalize">{r.role}</Badge>
                  </div>
                ))}
              </div>
            )}

            {step === 5 && (
              <div className="space-y-4">
                <div>
                  <label className="text-sm font-medium">Cantidad de mesas</label>
                  <Input type="number" min={1} max={50} value={tableCount} onChange={(e) => setTableCount(Number(e.target.value) || 1)} />
                </div>
                <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                  {Array.from({ length: tableCount }).map((_, i) => (
                    <div key={i} className="flex aspect-square items-center justify-center rounded-xl border bg-card text-xs font-semibold text-muted-foreground">M{i + 1}</div>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  Al finalizar se crean las mesas y puedes imprimir su hoja de QRs desde Mesas, con el botón QR.
                </p>
              </div>
            )}

            {step === 6 && (
              <div className="space-y-3">
                <div>
                  <label className="text-sm font-medium">Dominio público</label>
                  <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="m.tu-bar.tuapp.ve" />
                </div>
                <div>
                  <label className="text-sm font-medium">Token del túnel (Cloudflare)</label>
                  <Input value={tunnelToken} onChange={(e) => setTunnelToken(e.target.value)} type="password" placeholder="eyJ..." />
                </div>
                <p className="text-xs text-muted-foreground">Fase 1: datos móviles vía túnel. Fase 2: DNS local para operar sin internet.</p>
              </div>
            )}

            {step === 7 && (
              <div className="space-y-3">
                <Toggle label="Activar Facturación Fiscal SENIAT" checked={fiscal} onChange={setFiscal} />
                {fiscal && (
                  <div className="space-y-3">
                    <Input placeholder="RIF" />
                    <Input placeholder="Número de imprenta digital (Prov. SNAT/...)" />
                  </div>
                )}
                <p className="text-xs text-muted-foreground">Por defecto emites Nota de Consumo Interna (sin costo). El add-on fiscal es opcional.</p>
              </div>
            )}
          </CardContent>
        </Card>
      </main>

      <footer className="border-t bg-background/80">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-3">
          <Button variant="outline" onClick={back} disabled={step === 0}>
            <ArrowLeft className="h-4 w-4" /> Atrás
          </Button>
          {step < steps.length - 1 ? (
            <Button onClick={next}>Siguiente <ArrowRight className="h-4 w-4" /></Button>
          ) : (
            <Button onClick={finish}>Finalizar <Check className="h-4 w-4" /></Button>
          )}
        </div>
      </footer>
    </div>
  );
}
