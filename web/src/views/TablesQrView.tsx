import { useEffect, useState } from "react";
import { toDataURL } from "qrcode";
import { Printer } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BrandMark } from "@/components/BrandMark";
import { useBusinessName } from "@/lib/branding";
import { getServerInfo, onSyncChange } from "@/lib/sync";
import { useStore } from "@/lib/store";

const STORAGE_KEY = "barralan-public-url";

function defaultBaseUrl() {
  try {
    return localStorage.getItem(STORAGE_KEY) || window.location.origin;
  } catch {
    return window.location.origin;
  }
}

export default function TablesQrView() {
  const mesas = useStore((s) => s.mesas);
  const brandName = useBusinessName();
  const logo = useStore((s) => s.settings?.business?.logoUrl);
  const [baseUrl, setBaseUrl] = useState(defaultBaseUrl);
  const [draftUrl, setDraftUrl] = useState(baseUrl);
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [serverUrl, setServerUrl] = useState(getServerInfo()?.urls[0] ?? "");

  useEffect(() => onSyncChange(() => setServerUrl(getServerInfo()?.urls[0] ?? "")), []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      const next: Record<string, string> = {};
      try {
        for (const mesa of mesas) {
          const url = `${baseUrl.replace(/\/+$/, "")}/m/${mesa.stationId}`;
          next[mesa.id] = await toDataURL(url, { margin: 1, width: 480, errorCorrectionLevel: "M" });
        }
        if (cancelled) return;
        setCodes(next);
        setError("");
      } catch {
        if (!cancelled) setError("No se pudieron generar los códigos QR.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mesas, baseUrl]);

  const applyUrl = () => {
    const clean = draftUrl.trim().replace(/\/+$/, "");
    if (!clean) return;
    setBaseUrl(clean);
    try {
      localStorage.setItem(STORAGE_KEY, clean);
    } catch {
      // Sin almacenamiento: la dirección dura solo esta sesión.
    }
  };

  const publicUrl = baseUrl.replace(/\/+$/, "");

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b print:hidden">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <BrandMark className="rounded-lg" />
            <div className="leading-tight">
              <p className="font-semibold">QR fijo por mesa</p>
              <p className="text-xs text-muted-foreground">{brandName}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Link to="/mesero" className="text-sm font-medium text-emerald-700 hover:text-emerald-800">
              Volver
            </Link>
            <Button onClick={() => window.print()} disabled={loading || !!error}>
              <Printer className="h-4 w-4" /> Imprimir hoja
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-5 print:hidden">
        <div className="rounded-2xl border bg-card p-4">
          <label className="text-sm font-medium" htmlFor="public-url">
            Dirección pública del menú
          </label>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            <Input
              id="public-url"
              value={draftUrl}
              onChange={(e) => setDraftUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") applyUrl();
              }}
              placeholder="http://192.168.1.50:5173"
              className="font-mono"
            />
            <Button onClick={applyUrl}>Aplicar</Button>
            {serverUrl && serverUrl !== baseUrl && (
              <Button variant="outline" onClick={() => {
                setDraftUrl(serverUrl);
                setBaseUrl(serverUrl);
                try {
                  localStorage.setItem(STORAGE_KEY, serverUrl);
                } catch {
                  // Sin almacenamiento: la dirección dura solo esta sesión.
                }
              }}>
                Usar la del servidor
              </Button>
            )}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Es la dirección que abrirá el celular al escanear. Con el servidor del local usa http://IP-DE-LA-PC:8080;
            en desarrollo con Vite, http://IP-DE-LA-PC:5173; en producción, tu dominio público.
          </p>
          {error && <p className="mt-2 text-sm font-medium text-destructive">{error}</p>}
        </div>
        <div className="mt-4 flex items-center justify-between text-sm text-muted-foreground">
          <p>{mesas.length} mesas</p>
          {loading && <p>Generando códigos...</p>}
        </div>
      </main>

      <main className="mx-auto grid max-w-5xl grid-cols-2 gap-4 px-4 pb-8 sm:grid-cols-3 print:max-w-none print:grid-cols-2 print:gap-6 print:p-0">
        {mesas.map((mesa) => (
          <article key={mesa.id} className="break-inside-avoid rounded-2xl border bg-white p-4 text-center">
            {logo && <img src={logo} alt="" className="mx-auto mb-1 h-12 w-auto max-w-[70%] object-contain" />}
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{brandName}</p>
            <p className="mt-1 text-lg font-bold">{mesa.label}</p>
            <p className="text-xs text-muted-foreground">
              {mesa.zone} · {mesa.capacity} pax
            </p>
            {codes[mesa.id] ? (
              <img
                src={codes[mesa.id]}
                alt={`Código QR de ${mesa.label}`}
                className="mx-auto mt-3 h-auto w-full max-w-[210px]"
              />
            ) : (
              <div className="mx-auto mt-3 aspect-square w-full max-w-[210px] animate-pulse rounded-lg bg-muted" />
            )}
            <p className="mt-3 text-sm font-semibold">Escanea para ver el menú</p>
            <p className="mt-0.5 break-all font-mono text-[11px] leading-tight text-muted-foreground">
              {publicUrl}/m/{mesa.stationId}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground">El mesero te da el PIN de la mesa.</p>
          </article>
        ))}
      </main>
    </div>
  );
}
