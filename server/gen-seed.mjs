// Genera server/seed.json a partir del catálogo real del frontend
// (web/src/lib/mock-data.ts) para que servidor y UI nunca se desincronicen.
// Uso: npm run seed:gen
import { build } from "esbuild";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

const result = await build({
  entryPoints: [join(root, "web/src/lib/mock-data.ts")],
  bundle: true,
  format: "esm",
  write: false,
  target: "node20",
  logLevel: "silent",
});

const code = result.outputFiles[0].text;
const tmp = join(here, ".seed.tmp.mjs");
writeFileSync(tmp, code, "utf8");

const mod = await import(`${pathToFileURL(tmp).href}?t=${Date.now()}`);
const { unlinkSync } = await import("node:fs");
unlinkSync(tmp);

const DAY = 24 * 3600 * 1000;
const now = Date.now();

const seed = {
  generatedAt: now,
  categories: mod.categories,
  products: mod.products,
  mesas: mod.mesas,
  // Ventas históricas: guardamos la antigüedad en días para que la demo
  // siempre muestre cifras recientes, sin importar cuándo se generó.
  sales: Object.values(mod.seedOrders).map((o) => ({
    ...o,
    openedDaysAgo: (now - o.openedAt) / DAY,
    closedDaysAgo: (now - (o.closedAt ?? o.openedAt)) / DAY,
  })),
};

writeFileSync(join(here, "seed.json"), JSON.stringify(seed, null, 2) + "\n", "utf8");
console.log(`seed.json generado: ${seed.products.length} productos, ${seed.mesas.length} mesas, ${seed.sales.length} ventas históricas`);
