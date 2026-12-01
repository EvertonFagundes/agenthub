import { readFileSync } from "node:fs";

/**
 * Fonte única da versão: o package.json. Funciona tanto em `src/` (tsx)
 * quanto em `dist/` (build), porque ambos ficam um nível abaixo da raiz.
 */
function readVersion(): string {
  try {
    const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === "string" && parsed.version.trim()
      ? parsed.version.trim()
      : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export const VERSION = readVersion();
