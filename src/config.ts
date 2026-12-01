import { resolve } from "node:path";

export interface AppConfig {
  host: string;
  port: number;
  dataDir: string;
  provider: string;
  model: string;
  concurrency: number;
  openBrowser: boolean;
}

export const DEFAULT_PORT = 4317;
export const DEFAULT_MODEL = "gpt-4.1-mini";
export const DEFAULT_CONCURRENCY = 3;
export const MIN_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 6;

function toNumber(value: string | undefined): number | null {
  if (value === undefined || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Aceita 0 para porta efêmera (usada em testes) e rejeita valores fora da faixa. */
function toPort(value: string | number | undefined, fallback: number): number {
  const parsed = typeof value === "number" ? value : toNumber(value);
  if (parsed === null) return fallback;
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65_535) return fallback;
  return parsed;
}

function toConcurrency(value: string | number | undefined, fallback: number): number {
  const parsed = typeof value === "number" ? value : toNumber(value);
  if (parsed === null) return fallback;
  return Math.max(MIN_CONCURRENCY, Math.min(MAX_CONCURRENCY, Math.round(parsed)));
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const port = toPort(
    overrides.port ?? process.env.AGENTHUB_PORT,
    DEFAULT_PORT,
  );
  const concurrency = toConcurrency(
    overrides.concurrency ?? process.env.AGENTHUB_CONCURRENCY,
    DEFAULT_CONCURRENCY,
  );

  const host = (overrides.host ?? process.env.AGENTHUB_HOST ?? "127.0.0.1").trim();
  const provider = (overrides.provider ?? process.env.AGENTHUB_PROVIDER ?? "mock").trim();
  const model = (overrides.model ?? process.env.AGENTHUB_MODEL ?? DEFAULT_MODEL).trim();

  return {
    host: host || "127.0.0.1",
    port,
    dataDir: resolve(overrides.dataDir ?? process.env.AGENTHUB_DATA_DIR ?? ".agenthub"),
    provider: provider || "mock",
    model: model || DEFAULT_MODEL,
    concurrency,
    openBrowser: overrides.openBrowser ?? true,
  };
}
