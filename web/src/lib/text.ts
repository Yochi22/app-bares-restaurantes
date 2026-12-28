/** Sin acentos ni mayúsculas: "Tequeños" se encuentra escribiendo "tequenos". */
export const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** ¿Todas las palabras buscadas aparecen en alguno de los textos? */
export function matches(query: string, ...texts: (string | undefined)[]): boolean {
  const hay = fold(texts.filter(Boolean).join(" "));
  return fold(query).split(/\s+/).filter(Boolean).every((word) => hay.includes(word));
}
