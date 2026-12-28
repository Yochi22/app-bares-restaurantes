import { Store } from "lucide-react";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

/** Logo del local; mientras no suban uno, el icono de siempre. */
export function BrandMark({ className }: { className?: string }) {
  const logo = useStore((s) => s.settings?.business?.logoUrl);
  if (logo) {
    return (
      <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-white", className)}>
        <img src={logo} alt="" className="h-full w-full object-contain p-0.5" />
      </span>
    );
  }
  return (
    <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand text-brand-foreground", className)}>
      <Store className="h-1/2 w-1/2" />
    </span>
  );
}
