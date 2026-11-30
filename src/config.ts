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

function toNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const port = overrides.port ?? toNumber(process.env.AGENTHUB_PORT, DEFAULT_PORT);
  const concurrency = Math.max(
    1,
    Math.min(6, overrides.concurrency ?? toNumber(process.env.AGENTHUB_CONCURRENCY, 3)),
  );

  return {
    host: overrides.host ?? process.env.AGENTHUB_HOST ?? "127.0.0.1",
    port: Number.isFinite(port) ? port : DEFAULT_PORT,
    dataDir: resolve(overrides.dataDir ?? process.env.AGENTHUB_DATA_DIR ?? ".agenthub"),
    provider: overrides.provider ?? process.env.AGENTHUB_PROVIDER ?? "mock",
    model: overrides.model ?? process.env.AGENTHUB_MODEL ?? DEFAULT_MODEL,
    concurrency,
    openBrowser: overrides.openBrowser ?? true,
  };
}
