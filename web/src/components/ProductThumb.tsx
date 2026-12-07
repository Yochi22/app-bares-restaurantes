import { cn } from "@/lib/utils";

const palette = [
  "from-emerald-100 to-teal-100 text-emerald-700",
  "from-sky-100 to-cyan-100 text-sky-700",
  "from-amber-100 to-orange-100 text-amber-700",
  "from-violet-100 to-fuchsia-100 text-violet-700",
  "from-rose-100 to-pink-100 text-rose-700",
];

function hue(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % palette.length;
}

function initials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

interface Props {
  name: string;
  imageUrl?: string;
  className?: string;
  rounded?: string;
}

/**
 * Miniatura de producto sin emojis: usa la foto si existe; si no, un mosaico
 * con las iniciales y un degradado estable según el nombre.
 */
export function ProductThumb({ name, imageUrl, className, rounded = "rounded-xl" }: Props) {
  if (imageUrl) {
    return <img src={imageUrl} alt={name} className={cn("object-cover", rounded, className)} />;
  }
  return (
    <div
      className={cn(
        "flex items-center justify-center bg-gradient-to-br font-semibold uppercase tracking-tight",
        palette[hue(name)],
        rounded,
        className,
      )}
    >
      {initials(name)}
    </div>
  );
}
