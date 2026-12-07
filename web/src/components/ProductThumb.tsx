import { cn } from "@/lib/utils";

/**
 * Miniatura de producto. Con foto, la foto. Sin foto, un "rótulo de barra":
 * fondo de tinta, el dibujo de lo que es (botella, copa, plato…) y un tono
 * cálido estable por producto. Nada de iniciales sobre degradados pastel.
 */

type Kind = "beer" | "cocktail" | "food" | "coffee" | "soft" | "bottle";

const KEYWORDS: [Kind, RegExp][] = [
  ["coffee", /caf[eé]|espresso|marr[oó]n|guayoyo|t[eé]\b|capuch/i],
  ["beer", /cerve|polar|regional|solera|zulia|birra|lager|ipa|tercio|lata/i],
  ["cocktail", /c[oó]ctel|mojito|margarita|daiquir|pi[nñ]a colada|gin|trago|spritz|cuba/i],
  ["bottle", /ron|whisk|vodka|tequila|botella|vino|sangr/i],
  ["soft", /refresco|jugo|agua|malta|soda|limonada|batido|papel[oó]n|sin alcohol/i],
  ["food", /teque|empan|arepa|hambur|pizza|papas|pasapalo|cocina|tostón|tost[oó]n|parrill|pollo|carne|comida|plato|ensalad|cachapa|patac/i],
];

export function kindOf(...texts: (string | undefined)[]): Kind {
  const text = texts.filter(Boolean).join(" ");
  for (const [kind, re] of KEYWORDS) if (re.test(text)) return kind;
  return "food";
}

// Tonos cálidos sobre tinta: ámbar de cerveza, menta, ají, papelón, coral.
const TONES = ["#f5b544", "#6ee7b7", "#f2784b", "#e8c39e", "#f9a8a8", "#a5d8ff"];

function toneOf(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TONES[h % TONES.length];
}

const GLYPHS: Record<Kind, JSX.Element> = {
  beer: (
    <>
      <path d="M17 20h22v30a4 4 0 0 1-4 4H21a4 4 0 0 1-4-4z" />
      <path d="M39 26h5a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4h-5" />
      <path d="M17 20c0-5 4-8 8-6 2-4 9-4 11 0 4-1 5 3 3 6" />
      <path d="M24 30v16M32 30v16" opacity=".5" />
    </>
  ),
  cocktail: (
    <>
      <path d="M14 16h36L32 36z" />
      <path d="M32 36v16M24 54h16" />
      <path d="M40 10l6-4" />
      <circle cx="44" cy="18" r="4" opacity=".6" />
    </>
  ),
  food: (
    <>
      <path d="M10 38h44" />
      <path d="M14 38a18 18 0 0 1 36 0" />
      <path d="M32 20v-4M28 16h8" />
      <path d="M12 44h40" opacity=".5" />
    </>
  ),
  coffee: (
    <>
      <path d="M14 26h30v14a10 10 0 0 1-10 10h-10a10 10 0 0 1-10-10z" />
      <path d="M44 30h4a5 5 0 0 1 0 10h-4" />
      <path d="M22 18c0-3 3-3 3-6M30 18c0-3 3-3 3-6" opacity=".6" />
    </>
  ),
  soft: (
    <>
      <path d="M20 18h24l-3 36H23z" />
      <path d="M36 18l4-10h6" />
      <path d="M21 30h22" opacity=".5" />
    </>
  ),
  bottle: (
    <>
      <path d="M28 8h8v10c4 3 6 6 6 11v23a3 3 0 0 1-3 3H25a3 3 0 0 1-3-3V29c0-5 2-8 6-11z" />
      <path d="M22 34h20v10H22z" opacity=".55" />
    </>
  ),
};

interface Props {
  name: string;
  imageUrl?: string;
  /** Categoría o descripción: ayuda a elegir el dibujo correcto. */
  hint?: string;
  className?: string;
  rounded?: string;
}

export function ProductThumb({ name, imageUrl, hint, className, rounded = "rounded-lg" }: Props) {
  if (imageUrl) {
    return <img src={imageUrl} alt={name} loading="lazy" className={cn("object-cover", rounded, className)} />;
  }
  const tone = toneOf(name);
  return (
    <div
      role="img"
      aria-label={name}
      className={cn("relative flex items-center justify-center overflow-hidden bg-[#171a21]", rounded, className)}
      style={{ backgroundImage: `radial-gradient(circle at 70% 25%, ${tone}26, transparent 60%)` }}
    >
      <svg
        viewBox="0 0 64 64"
        className="h-[62%] max-h-16 w-auto"
        fill="none"
        stroke={tone}
        strokeWidth={2.4}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        {GLYPHS[kindOf(name, hint)]}
      </svg>
    </div>
  );
}
