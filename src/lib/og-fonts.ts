import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/*
 * Brand fonts for server-drawn share cards (next/og). next/font serves WOFF2, which the image renderer cannot read,
 * so the static WOFF cuts of the same OFL families are kept in assets/fonts (copied from @fontsource/archivo and
 * @fontsource/martian-mono, licences beside them). Latin only, like the site.
 */
type OgFont = { name: string; data: Buffer; weight: 400 | 600 | 800; style: "normal" };

const FILES: Array<[name: string, file: string, weight: OgFont["weight"]]> = [
  ["Archivo", "archivo-latin-600-normal.woff", 600],
  ["Archivo", "archivo-latin-800-normal.woff", 800],
  ["Martian Mono", "martian-mono-latin-400-normal.woff", 400],
  ["Martian Mono", "martian-mono-latin-600-normal.woff", 600],
];

let fontsPromise: Promise<OgFont[]> | null = null;

/** The share-card fonts, read once per server instance. */
export function ogFonts(): Promise<OgFont[]> {
  fontsPromise ??= Promise.all(
    FILES.map(async ([name, file, weight]) => ({
      name,
      data: await readFile(join(process.cwd(), "assets/fonts", file)),
      weight,
      style: "normal" as const,
    })),
  ).catch((e) => {
    fontsPromise = null;
    throw e;
  });
  return fontsPromise;
}
